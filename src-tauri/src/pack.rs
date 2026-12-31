//! Runtime reader for the standalone `webapp.pack` file.
//!
//! The pack is a plain file with the layout
//! `[entry data][index JSON][index length u64 LE][magic]`.
//! Entries are served through the custom `app://` Tauri protocol, so the
//! webview never needs an HTTP server.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Arc, Mutex};

use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde::Deserialize;
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{AssetResolver, Runtime};

const MAGIC: &[u8; 16] = b"APPLAUNCHER_PACK";
const TRAILER_LEN: u64 = 24;
const CACHE_LIMIT: usize = 64 * 1024 * 1024;

// Everything except `/` is percent-encoded. Over-encoding is harmless: the
// runtime decodes it again before looking the path up.
const PATH_ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC.remove(b'/');

#[derive(Clone, Copy, PartialEq, Eq)]
enum Method {
    Store,
    Zstd,
    Deflate,
}

struct Entry {
    mime: String,
    offset: u64,
    size: u64,
    stored: u64,
    method: Method,
}

#[derive(Default)]
struct Cache {
    items: HashMap<String, Arc<Vec<u8>>>,
    total: usize,
}

pub struct Pack {
    file: File,
    entries: HashMap<String, Entry>,
    pub entry: String,
    pub name: String,
    pub version: String,
    pub identifier: Option<String>,
    pub icon: Option<String>,
    cache: Mutex<Cache>,
}

#[derive(Deserialize)]
struct Index {
    #[serde(default = "default_name")]
    name: String,
    #[serde(default = "default_version", rename = "appVersion")]
    app_version: String,
    #[serde(default)]
    identifier: Option<String>,
    #[serde(default)]
    icon: Option<String>,
    entry: String,
    entries: HashMap<String, IndexEntry>,
}

#[derive(Deserialize)]
struct IndexEntry {
    mime: String,
    offset: u64,
    size: u64,
    stored: u64,
    method: String,
}

fn default_name() -> String {
    "AppLauncher".to_owned()
}

fn default_version() -> String {
    "0.1.0".to_owned()
}

impl Pack {
    pub fn open(path: &Path) -> Result<Self, String> {
        let mut file = File::open(path)
            .map_err(|error| format!("cannot open {}: {error}", path.display()))?;
        let length = file
            .metadata()
            .map_err(|error| format!("cannot stat {}: {error}", path.display()))?
            .len();

        if length < TRAILER_LEN {
            return Err("file is too small to be a web app pack".into());
        }

        file.seek(SeekFrom::End(-(MAGIC.len() as i64)))
            .map_err(|error| error.to_string())?;
        let mut magic = [0u8; 16];
        file.read_exact(&mut magic)
            .map_err(|error| error.to_string())?;
        if &magic != MAGIC {
            return Err("missing pack magic".into());
        }

        file.seek(SeekFrom::End(-(TRAILER_LEN as i64)))
            .map_err(|error| error.to_string())?;
        let mut length_bytes = [0u8; 8];
        file.read_exact(&mut length_bytes)
            .map_err(|error| error.to_string())?;
        let index_length = u64::from_le_bytes(length_bytes);
        if index_length == 0 || index_length > length - TRAILER_LEN {
            return Err("invalid index length".into());
        }
        let index_offset = length - TRAILER_LEN - index_length;

        file.seek(SeekFrom::Start(index_offset))
            .map_err(|error| error.to_string())?;
        let index_size = usize::try_from(index_length)
            .map_err(|_| "index is too large for this platform".to_string())?;
        let mut index_bytes = vec![0u8; index_size];
        file.read_exact(&mut index_bytes)
            .map_err(|error| error.to_string())?;

        let index: Index = serde_json::from_slice(&index_bytes)
            .map_err(|error| format!("invalid pack index: {error}"))?;

        if !is_safe_path(&index.entry) {
            return Err("entry page has an invalid path".into());
        }

        let mut entries = HashMap::with_capacity(index.entries.len());
        for (path, raw) in index.entries {
            if !is_safe_path(&path) {
                return Err(format!("invalid entry path: {path}"));
            }
            let method = match raw.method.as_str() {
                "store" => Method::Store,
                "zstd" => Method::Zstd,
                "deflate" => Method::Deflate,
                other => return Err(format!("unsupported compression method: {other}")),
            };
            let end = raw
                .offset
                .checked_add(raw.stored)
                .ok_or_else(|| format!("entry {path} is out of bounds"))?;
            if end > index_offset {
                return Err(format!("entry {path} is out of bounds"));
            }
            if raw.stored > usize::MAX as u64 || raw.size > usize::MAX as u64 {
                return Err(format!("entry {path} is too large for this platform"));
            }
            entries.insert(
                path,
                Entry {
                    mime: raw.mime,
                    offset: raw.offset,
                    size: raw.size,
                    stored: raw.stored,
                    method,
                },
            );
        }

        if !entries.contains_key(&index.entry) {
            return Err(format!("entry page {} is missing", index.entry));
        }

        Ok(Self {
            file,
            entries,
            entry: index.entry,
            name: index.name,
            version: index.app_version,
            identifier: index.identifier,
            icon: index.icon,
            cache: Mutex::new(Cache::default()),
        })
    }

    /// Reads a whole entry (decompressed). Used for small metadata assets
    /// such as the window icon.
    pub fn read_file(&self, path: &str) -> Option<Vec<u8>> {
        let entry = self.entries.get(path)?;
        let length = usize::try_from(entry.size).ok()?;
        self.read_entry(path, entry, 0, length).ok()
    }

    pub fn serve(&self, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
        let is_head = request.method() == tauri::http::Method::HEAD;
        if request.method() != tauri::http::Method::GET && !is_head {
            return error_response(StatusCode::METHOD_NOT_ALLOWED, "method not allowed");
        }

        let Some(decoded) = percent_decode(request.uri().path()) else {
            return error_response(StatusCode::BAD_REQUEST, "invalid path encoding");
        };
        let Some(mut path) = normalize_path(&decoded) else {
            return error_response(StatusCode::BAD_REQUEST, "invalid path");
        };
        if path.is_empty() {
            path = self.entry.clone();
        }

        // Like a static file server, a directory URL such as `/report/` serves
        // the `index.html` inside it.
        let (entry_path, entry) = match self.entries.get_key_value(&path) {
            Some((key, entry)) => (key.clone(), entry),
            None => {
                let candidate = format!("{path}/index.html");
                match self.entries.get_key_value(&candidate) {
                    Some((key, entry)) => (key.clone(), entry),
                    None => return error_response(StatusCode::NOT_FOUND, "asset not found"),
                }
            }
        };

        let range_header = request
            .headers()
            .get(header::RANGE)
            .and_then(|value| value.to_str().ok());
        let range = match parse_range(range_header, entry.size) {
            Ok(range) => range,
            Err(()) => return range_not_satisfiable(entry.size),
        };

        let (start, end) = range.unwrap_or((0, entry.size.saturating_sub(1)));
        let length = if entry.size == 0 { 0 } else { end - start + 1 };
        let Ok(length) = usize::try_from(length) else {
            return error_response(StatusCode::INTERNAL_SERVER_ERROR, "asset is too large");
        };

        let body = if is_head {
            Vec::new()
        } else {
            match self.read_entry(&entry_path, entry, start, length) {
                Ok(body) => body,
                Err(error) => {
                    eprintln!("[applauncher] failed to read {entry_path}: {error}");
                    return error_response(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "failed to read asset",
                    );
                }
            }
        };

        build_response(&entry_path, entry, range, body)
    }

    fn read_entry(
        &self,
        path: &str,
        entry: &Entry,
        start: u64,
        length: usize,
    ) -> std::io::Result<Vec<u8>> {
        match entry.method {
            Method::Store => read_at(&self.file, entry.offset + start, length),
            Method::Zstd | Method::Deflate => {
                let data = self.decoded(path, entry)?;
                let begin = (start as usize).min(data.len());
                let end = begin.saturating_add(length).min(data.len());
                Ok(data[begin..end].to_vec())
            }
        }
    }

    fn decoded(&self, path: &str, entry: &Entry) -> std::io::Result<Arc<Vec<u8>>> {
        if let Some(data) = self
            .cache
            .lock()
            .expect("pack cache poisoned")
            .items
            .get(path)
        {
            return Ok(data.clone());
        }

        let stored = read_at(&self.file, entry.offset, entry.stored as usize)?;
        let data = match entry.method {
            Method::Zstd => zstd::stream::decode_all(stored.as_slice())?,
            Method::Deflate => {
                let mut output = Vec::new();
                flate2::read::ZlibDecoder::new(stored.as_slice()).read_to_end(&mut output)?;
                output
            }
            Method::Store => unreachable!("store entries are not cached"),
        };

        let data = Arc::new(data);
        let mut cache = self.cache.lock().expect("pack cache poisoned");
        if cache.total + data.len() <= CACHE_LIMIT {
            cache.total += data.len();
            cache.items.insert(path.to_owned(), data.clone());
        }
        Ok(data)
    }
}

fn build_response(
    path: &str,
    entry: &Entry,
    range: Option<(u64, u64)>,
    body: Vec<u8>,
) -> Response<Vec<u8>> {
    let total = entry.size;
    let (status, start, end) = match range {
        Some((start, end)) => (StatusCode::PARTIAL_CONTENT, start, end),
        None => (StatusCode::OK, 0, total.saturating_sub(1)),
    };
    let length = if total == 0 { 0 } else { end - start + 1 };

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, entry.mime.as_str())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, length)
        .header(header::CACHE_CONTROL, cache_control(path));
    if status == StatusCode::PARTIAL_CONTENT {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total}"));
    }

    builder.body(body).unwrap_or_else(|_| {
        error_response(StatusCode::INTERNAL_SERVER_ERROR, "failed to build response")
    })
}

/// Mirrors the caching policy of a typical static server: versioned PMTiles
/// archives can be cached forever, entry points and app code must revalidate,
/// vendor files are stable, everything else gets a short cache.
fn cache_control(path: &str) -> &'static str {
    if path.starts_with("data/") && path.ends_with(".pmtiles") {
        "public, max-age=31536000, immutable"
    } else if path.ends_with(".html")
        || path.starts_with("assets/")
        || path.starts_with("_applauncher/")
        || path == "data/manifest.json"
        || path == "data/publish_status.json"
    {
        "no-cache"
    } else if path.starts_with("vendor/") {
        "public, max-age=86400"
    } else {
        "public, max-age=3600"
    }
}

fn error_response(status: StatusCode, message: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(message.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

fn range_not_satisfiable(size: u64) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::RANGE_NOT_SATISFIABLE)
        .header(header::CONTENT_RANGE, format!("bytes */{size}"))
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(b"range not satisfiable".to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

/// Used when no pack was found and the embedded assets cannot be resolved.
pub fn unavailable() -> Response<Vec<u8>> {
    error_response(StatusCode::NOT_FOUND, "asset not found")
}

/// Serves the web assets embedded at compile time through the same protocol as
/// the pack, so Range requests, directory indexes and cache headers behave the
/// same in embedded and pack modes.
pub fn serve_embedded<R: Runtime>(
    resolver: &AssetResolver<R>,
    request: &Request<Vec<u8>>,
    entry: &str,
) -> Response<Vec<u8>> {
    let is_head = request.method() == tauri::http::Method::HEAD;
    if request.method() != tauri::http::Method::GET && !is_head {
        return error_response(StatusCode::METHOD_NOT_ALLOWED, "method not allowed");
    }

    let Some(decoded) = percent_decode(request.uri().path()) else {
        return error_response(StatusCode::BAD_REQUEST, "invalid path encoding");
    };
    let Some(mut path) = normalize_path(&decoded) else {
        return error_response(StatusCode::BAD_REQUEST, "invalid path");
    };
    if path.is_empty() {
        path = entry.to_owned();
    }

    // `AssetResolver::get` already handles `name/index.html` and the
    // `index.html` fallback.
    let Some(asset) = resolver.get(path.clone()) else {
        return error_response(StatusCode::NOT_FOUND, "asset not found");
    };
    let size = asset.bytes.len() as u64;

    let range_header = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok());
    let range = match parse_range(range_header, size) {
        Ok(range) => range,
        Err(()) => return range_not_satisfiable(size),
    };

    let (start, end) = range.unwrap_or((0, size.saturating_sub(1)));
    let length = if size == 0 { 0 } else { end - start + 1 };
    let Ok(length_usize) = usize::try_from(length) else {
        return error_response(StatusCode::INTERNAL_SERVER_ERROR, "asset is too large");
    };
    let body = if is_head || size == 0 {
        Vec::new()
    } else {
        let start_usize = start as usize;
        asset.bytes[start_usize..start_usize + length_usize].to_vec()
    };

    let (status, content_range) = match range {
        Some((start, end)) => (
            StatusCode::PARTIAL_CONTENT,
            Some(format!("bytes {start}-{end}/{size}")),
        ),
        None => (StatusCode::OK, None),
    };
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, asset.mime_type.as_str())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, length)
        .header(header::CACHE_CONTROL, cache_control(&path));
    if let Some(value) = content_range {
        builder = builder.header(header::CONTENT_RANGE, value);
    }
    builder.body(body).unwrap_or_else(|_| {
        error_response(StatusCode::INTERNAL_SERVER_ERROR, "failed to build response")
    })
}

/// Builds the platform-specific URL that maps to the registered `app` scheme.
pub fn app_url(path: &str) -> Result<tauri::Url, String> {
    let encoded = utf8_percent_encode(path.trim_start_matches('/'), PATH_ENCODE_SET).to_string();
    #[cfg(windows)]
    let raw = format!("http://app.localhost/{encoded}");
    #[cfg(not(windows))]
    let raw = format!("app://localhost/{encoded}");
    tauri::Url::parse(&raw).map_err(|error| error.to_string())
}

fn read_at(file: &File, offset: u64, length: usize) -> std::io::Result<Vec<u8>> {
    let mut buffer = vec![0u8; length];
    let mut read = 0;
    while read < length {
        let count = platform_read_at(file, &mut buffer[read..], offset + read as u64)?;
        if count == 0 {
            break;
        }
        read += count;
    }
    buffer.truncate(read);
    Ok(buffer)
}

#[cfg(unix)]
fn platform_read_at(file: &File, buffer: &mut [u8], offset: u64) -> std::io::Result<usize> {
    use std::os::unix::fs::FileExt;
    file.read_at(buffer, offset)
}

#[cfg(windows)]
fn platform_read_at(file: &File, buffer: &mut [u8], offset: u64) -> std::io::Result<usize> {
    use std::os::windows::fs::FileExt;
    file.seek_read(buffer, offset)
}

fn is_safe_path(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains('\\')
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

fn normalize_path(input: &str) -> Option<String> {
    let mut parts = Vec::new();
    for part in input.split('/') {
        match part {
            "" | "." => {}
            ".." => return None,
            other => parts.push(other),
        }
    }
    Some(parts.join("/"))
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return None;
            }
            let high = (bytes[index + 1] as char).to_digit(16)?;
            let low = (bytes[index + 2] as char).to_digit(16)?;
            output.push((high * 16 + low) as u8);
            index += 3;
        } else {
            output.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(output).ok()
}

/// Parses a single HTTP byte range. `Ok(None)` means no range header,
/// `Err(())` means the range is invalid and a 416 should be returned.
fn parse_range(value: Option<&str>, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(value) = value else {
        return Ok(None);
    };
    let Some(spec) = value.trim().strip_prefix("bytes=") else {
        return Err(());
    };
    if spec.contains(',') {
        return Err(());
    }
    let (start_text, end_text) = spec.split_once('-').ok_or(())?;

    if start_text.trim().is_empty() {
        let suffix: u64 = end_text.trim().parse().map_err(|_| ())?;
        if suffix == 0 || size == 0 {
            return Err(());
        }
        return Ok(Some((size.saturating_sub(suffix), size - 1)));
    }

    let start: u64 = start_text.trim().parse().map_err(|_| ())?;
    if start >= size {
        return Err(());
    }
    let end = if end_text.trim().is_empty() {
        size - 1
    } else {
        end_text
            .trim()
            .parse::<u64>()
            .map_err(|_| ())?
            .min(size - 1)
    };
    if end < start {
        return Err(());
    }
    Ok(Some((start, end)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(uri: &str) -> Request<Vec<u8>> {
        Request::builder().uri(uri).body(Vec::new()).unwrap()
    }

    fn build_test_pack() -> std::path::PathBuf {
        use std::io::Write;
        use std::time::{SystemTime, UNIX_EPOCH};

        let html = b"<h1>hello</h1>";
        let json = br#"{"hello":"world"}"#;
        let json_zstd = zstd::encode_all(&json[..], 3).unwrap();
        let text = b"deflate text ".repeat(10);
        let text_deflate = {
            let mut encoder =
                flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
            encoder.write_all(&text).unwrap();
            encoder.finish().unwrap()
        };
        let icon = b"\x89PNG\r\n\x1a\nfake-icon";
        let report = b"<h1>report</h1>";

        let mut data = Vec::new();
        let html_offset = 0u64;
        data.extend_from_slice(html);
        let json_offset = data.len() as u64;
        data.extend_from_slice(&json_zstd);
        let text_offset = data.len() as u64;
        data.extend_from_slice(&text_deflate);
        let icon_offset = data.len() as u64;
        data.extend_from_slice(icon);
        let report_offset = data.len() as u64;
        data.extend_from_slice(report);

        let index = serde_json::json!({
            "format": "applauncher-pack",
            "version": 1,
            "name": "Test App",
            "appVersion": "9.9.9",
            "identifier": "com.example.test",
            "icon": "_applauncher/icon.png",
            "entry": "index.html",
            "entries": {
                "index.html": {
                    "mime": "text/html",
                    "offset": html_offset,
                    "size": html.len(),
                    "stored": html.len(),
                    "method": "store"
                },
                "data.json": {
                    "mime": "application/json",
                    "offset": json_offset,
                    "size": json.len(),
                    "stored": json_zstd.len(),
                    "method": "zstd"
                },
                "notes.txt": {
                    "mime": "text/plain",
                    "offset": text_offset,
                    "size": text.len(),
                    "stored": text_deflate.len(),
                    "method": "deflate"
                },
                "_applauncher/icon.png": {
                    "mime": "image/png",
                    "offset": icon_offset,
                    "size": icon.len(),
                    "stored": icon.len(),
                    "method": "store"
                },
                "report/index.html": {
                    "mime": "text/html",
                    "offset": report_offset,
                    "size": report.len(),
                    "stored": report.len(),
                    "method": "store"
                }
            }
        });
        let index_bytes = serde_json::to_vec(&index).unwrap();
        data.extend_from_slice(&index_bytes);
        data.extend_from_slice(&(index_bytes.len() as u64).to_le_bytes());
        data.extend_from_slice(MAGIC);

        let id = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "applauncher-pack-test-{}-{id}.pack",
            std::process::id()
        ));
        std::fs::write(&path, data).unwrap();
        path
    }

    #[test]
    fn reads_metadata_and_serves_entries() {
        let path = build_test_pack();
        let pack = Pack::open(&path).unwrap();
        assert_eq!(pack.name, "Test App");
        assert_eq!(pack.version, "9.9.9");
        assert_eq!(pack.entry, "index.html");
        assert_eq!(pack.identifier.as_deref(), Some("com.example.test"));
        assert_eq!(pack.icon.as_deref(), Some("_applauncher/icon.png"));
        assert_eq!(
            pack.read_file("_applauncher/icon.png").as_deref(),
            Some(&b"\x89PNG\r\n\x1a\nfake-icon"[..])
        );

        let response = pack.serve(&request("app://localhost/"));
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.body(), b"<h1>hello</h1>");
        assert_eq!(response.headers()[header::CONTENT_TYPE], "text/html");
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-cache");

        let response = pack.serve(&request("app://localhost/index.html"));
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.body(), b"<h1>hello</h1>");

        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn serves_ranges_and_head_requests() {
        let path = build_test_pack();
        let pack = Pack::open(&path).unwrap();

        let range_request = Request::builder()
            .uri("app://localhost/index.html")
            .header("range", "bytes=4-8")
            .body(Vec::new())
            .unwrap();
        let response = pack.serve(&range_request);
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.body(), b"hello");
        assert_eq!(response.headers()[header::CONTENT_RANGE], "bytes 4-8/14");
        assert_eq!(response.headers()[header::CONTENT_LENGTH], "5");

        let head_request = Request::builder()
            .method("HEAD")
            .uri("app://localhost/index.html")
            .body(Vec::new())
            .unwrap();
        let response = pack.serve(&head_request);
        assert_eq!(response.status(), StatusCode::OK);
        assert!(response.body().is_empty());
        assert_eq!(response.headers()[header::CONTENT_LENGTH], "14");

        let suffix_request = Request::builder()
            .uri("app://localhost/index.html")
            .header("range", "bytes=-5")
            .body(Vec::new())
            .unwrap();
        let response = pack.serve(&suffix_request);
        assert_eq!(response.body(), b"</h1>");

        let invalid_request = Request::builder()
            .uri("app://localhost/index.html")
            .header("range", "bytes=100-200")
            .body(Vec::new())
            .unwrap();
        let response = pack.serve(&invalid_request);
        assert_eq!(response.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(response.headers()[header::CONTENT_RANGE], "bytes */14");

        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn decompresses_zstd_and_deflate_entries() {
        let path = build_test_pack();
        let pack = Pack::open(&path).unwrap();

        let response = pack.serve(&request("app://localhost/data.json"));
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.body(), br#"{"hello":"world"}"#);

        let response = pack.serve(&request("app://localhost/notes.txt"));
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.body(), &b"deflate text ".repeat(10));

        let missing = pack.serve(&request("app://localhost/nope.txt"));
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);

        // Directory URLs serve the index.html inside them, like a static server.
        for uri in ["app://localhost/report/", "app://localhost/report"] {
            let response = pack.serve(&request(uri));
            assert_eq!(response.status(), StatusCode::OK, "{uri}");
            assert_eq!(response.body(), b"<h1>report</h1>", "{uri}");
        }

        let missing_dir = pack.serve(&request("app://localhost/missing/"));
        assert_eq!(missing_dir.status(), StatusCode::NOT_FOUND);

        let traversal = pack.serve(&request("app://localhost/../secret"));
        assert_eq!(traversal.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn parses_ranges() {
        assert_eq!(parse_range(None, 100), Ok(None));
        assert_eq!(parse_range(Some("bytes=0-9"), 100), Ok(Some((0, 9))));
        assert_eq!(parse_range(Some("bytes=90-"), 100), Ok(Some((90, 99))));
        assert_eq!(parse_range(Some("bytes=-10"), 100), Ok(Some((90, 99))));
        assert_eq!(parse_range(Some("bytes=90-200"), 100), Ok(Some((90, 99))));
        assert_eq!(parse_range(Some("bytes=100-"), 100), Err(()));
        assert_eq!(parse_range(Some("bytes=-0"), 100), Err(()));
        assert_eq!(parse_range(Some("bytes=5-1"), 100), Err(()));
        assert_eq!(parse_range(Some("items=0-1"), 100), Err(()));
    }

    #[test]
    fn sets_cache_control_by_path() {
        assert_eq!(cache_control("index.html"), "no-cache");
        assert_eq!(cache_control("help/page.html"), "no-cache");
        assert_eq!(cache_control("assets/app.js"), "no-cache");
        assert_eq!(cache_control("_applauncher/loader.js"), "no-cache");
        assert_eq!(cache_control("data/manifest.json"), "no-cache");
        assert_eq!(cache_control("data/publish_status.json"), "no-cache");
        assert_eq!(
            cache_control("data/x8_ortho.pmtiles"),
            "public, max-age=31536000, immutable"
        );
        assert_eq!(
            cache_control("vendor/maplibre/maplibre-gl.mjs"),
            "public, max-age=86400"
        );
        assert_eq!(cache_control("data/footprint.geojson"), "public, max-age=3600");
        assert_eq!(cache_control("favicon.png"), "public, max-age=3600");
    }
}

mod pack;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tauri::Manager;

/// Holds the pack loaded from an external file, if any. When it is `None` the
/// window keeps using the web assets embedded at compile time.
struct PackState(Mutex<Option<Arc<pack::Pack>>>);

/// WebKitGTK's DMABUF renderer can produce a blank window on some GPU/driver
/// combinations (notably NVIDIA and virtual machines). Disable it by default on
/// Linux; set `APPLAUNCHER_ENABLE_DMABUF_RENDERER=1` to keep the DMABUF path.
fn apply_linux_graphics_compat() {
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("APPLAUNCHER_ENABLE_DMABUF_RENDERER").is_some() {
            return;
        }
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }
}

/// Looks for an external pack before Tauri is initialized. Used to apply the
/// pack's identifier to the app config.
fn locate_pack_early() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(value) = std::env::var_os("APPLAUNCHER_DATA") {
        let path = PathBuf::from(value);
        candidates.push(if path.is_dir() {
            path.join("webapp.pack")
        } else {
            path
        });
    }

    #[cfg(target_os = "linux")]
    if let Some(value) = std::env::var_os("APPIMAGE") {
        if let Some(parent) = PathBuf::from(value).parent() {
            candidates.push(parent.join("webapp.pack"));
        }
    }

    if let Ok(executable) = std::env::current_exe() {
        if let Some(parent) = executable.parent() {
            candidates.push(parent.join("webapp.pack"));
            // macOS .app bundle: Contents/MacOS/app -> Contents/Resources/webapp.pack
            #[cfg(target_os = "macos")]
            candidates.push(parent.join("../Resources/webapp.pack"));
            // Linux installed bundle: /usr/bin/app -> /usr/lib/<name>/webapp.pack
            #[cfg(target_os = "linux")]
            candidates.push(parent.join("../lib/AppLauncher/webapp.pack"));
        }
    }

    #[cfg(debug_assertions)]
    if let Ok(current_dir) = std::env::current_dir() {
        candidates.push(current_dir.join("webapp.pack"));
    }

    candidates.into_iter().find(|path| path.is_file())
}

/// The page configured for the main window (used when no external pack exists).
fn configured_entry(app: &tauri::AppHandle) -> String {
    use tauri::WebviewUrl;

    app.config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .or_else(|| app.config().app.windows.first())
        .map(|window| match &window.url {
            WebviewUrl::App(path) => path.to_string_lossy().replace('\\', "/"),
            _ => "index.html".to_owned(),
        })
        .unwrap_or_else(|| "index.html".to_owned())
}

/// Looks for an external pack next to the executable (or the AppImage), at the
/// path given by `APPLAUNCHER_DATA`, or in the Tauri resource directory.
fn locate_pack(app: &tauri::AppHandle) -> Option<PathBuf> {
    locate_pack_early().or_else(|| {
        app.path()
            .resource_dir()
            .ok()
            .map(|dir| dir.join("webapp.pack"))
            .filter(|path| path.is_file())
    })
}

/// Same rules Tauri applies to bundle identifiers.
fn is_valid_identifier(value: &str) -> bool {
    value.split('.').count() >= 2
        && value.split('.').all(|part| !part.is_empty())
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

/// Opens an external URL in the user's default browser.
///
/// Only web and mail schemes are allowed so that a page bundled into the app
/// cannot ask the shell to launch arbitrary applications or files.
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let allowed = url.starts_with("https://")
        || url.starts_with("http://")
        || url.starts_with("mailto:");
    if !allowed {
        return Err(format!("unsupported URL scheme: {url}"));
    }

    open::that(url.as_str()).map_err(|error| error.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    apply_linux_graphics_compat();

    let mut context = tauri::generate_context!();
    if let Some(path) = locate_pack_early() {
        match pack::Pack::open(&path) {
            Ok(loaded) => {
                if let Some(identifier) = loaded.identifier.as_deref() {
                    if is_valid_identifier(identifier) {
                        // Runtime identity override: the launcher is compiled
                        // once with a placeholder identifier, the pack decides
                        // the actual app identity (data/cache dirs, window
                        // state, WebView profile, ...).
                        context.config_mut().identifier = identifier.to_owned();
                    } else {
                        eprintln!("[applauncher] ignoring invalid pack identifier: {identifier}");
                    }
                }
            }
            Err(error) => eprintln!("[applauncher] ignoring {}: {error}", path.display()),
        }
    }

    tauri::Builder::default()
        .manage(PackState(Mutex::new(None)))
        .register_uri_scheme_protocol("app", |context, request| {
            let state = context.app_handle().state::<PackState>();
            let pack = state.0.lock().ok().and_then(|guard| guard.clone());
            let response = match pack {
                Some(pack) => pack.serve(&request),
                None => {
                    let entry = configured_entry(context.app_handle());
                    pack::serve_embedded(
                        &context.app_handle().asset_resolver(),
                        &request,
                        &entry,
                    )
                }
            };
            if std::env::var_os("APPLAUNCHER_LOG_REQUESTS").is_some() {
                eprintln!(
                    "[applauncher] {} {} -> {}",
                    request.method(),
                    request.uri(),
                    response.status()
                );
            }
            response
        })
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .invoke_handler(tauri::generate_handler![open_external])
        .setup(|app| {
            let mut pack_loaded = false;
            if let Some(path) = locate_pack(app.handle()) {
                match pack::Pack::open(&path) {
                    Ok(loaded) => {
                        eprintln!(
                            "[applauncher] using external pack {} ({} {})",
                            path.display(),
                            loaded.name,
                            loaded.version
                        );
                        let loaded = Arc::new(loaded);
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.set_title(&loaded.name);
                            if let Some(icon_path) = &loaded.icon {
                                if let Some(bytes) = loaded.read_file(icon_path) {
                                    match tauri::image::Image::from_bytes(&bytes) {
                                        Ok(image) => {
                                            let _ = window.set_icon(image);
                                        }
                                        Err(error) => eprintln!(
                                            "[applauncher] invalid window icon: {error}"
                                        ),
                                    }
                                }
                            }
                            match pack::app_url(&loaded.entry) {
                                Ok(url) => {
                                    *app.state::<PackState>().0.lock().expect("pack state poisoned") =
                                        Some(loaded);
                                    pack_loaded = true;
                                    if let Err(error) = window.navigate(url) {
                                        eprintln!("[applauncher] navigation failed: {error}");
                                    }
                                }
                                Err(error) => {
                                    eprintln!("[applauncher] invalid entry URL: {error}");
                                }
                            }
                        }
                    }
                    Err(error) => {
                        eprintln!(
                            "[applauncher] ignoring {}: {error}",
                            path.display()
                        );
                    }
                }
            }

            // Without an external pack, serve the embedded assets through the
            // same `app://` protocol so Range requests and directory indexes
            // behave identically to pack mode.
            if !pack_loaded {
                if let Some(window) = app.get_webview_window("main") {
                    let entry = configured_entry(app.handle());
                    match pack::app_url(&entry) {
                        Ok(url) => {
                            if let Err(error) = window.navigate(url) {
                                eprintln!("[applauncher] navigation failed: {error}");
                            }
                        }
                        Err(error) => eprintln!("[applauncher] invalid entry URL: {error}"),
                    }
                }
            }

            // Make sure the main window is mapped even under minimal window
            // managers; this is a no-op when the window is already visible.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
            }
            Ok(())
        })
        .run(context)
        .expect("error while running the application");
}

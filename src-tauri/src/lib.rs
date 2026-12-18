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

/// Looks for an external pack next to the executable (or the AppImage), in the
/// Tauri resource directory, or at the path given by `APPLAUNCHER_DATA`.
fn locate_pack(app: &tauri::AppHandle) -> Option<PathBuf> {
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
        }
    }

    if let Ok(resource_dir) = app.path().resource_dir() {
        candidates.push(resource_dir.join("webapp.pack"));
    }

    #[cfg(debug_assertions)]
    if let Ok(current_dir) = std::env::current_dir() {
        candidates.push(current_dir.join("webapp.pack"));
    }

    candidates.into_iter().find(|path| path.is_file())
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

    tauri::Builder::default()
        .manage(PackState(Mutex::new(None)))
        .register_uri_scheme_protocol("app", |context, request| {
            let state = context.app_handle().state::<PackState>();
            let pack = state.0.lock().ok().and_then(|guard| guard.clone());
            let response = match pack {
                Some(pack) => pack.serve(&request),
                None => pack::unavailable(),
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
                            match pack::app_url(&loaded.entry) {
                                Ok(url) => {
                                    *app.state::<PackState>().0.lock().expect("pack state poisoned") =
                                        Some(loaded);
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

            // Make sure the main window is mapped even under minimal window
            // managers; this is a no-op when the window is already visible.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the application");
}

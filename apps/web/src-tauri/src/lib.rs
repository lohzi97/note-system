#[cfg(desktop)]
use tauri::Manager;

#[cfg(desktop)]
mod keychain {
    use keyring::{Entry, Error};

    const KEYCHAIN_SERVICE: &str = "com.lohzi.notes";
    const KEYCHAIN_ACCOUNT: &str = "NOTES_TOKEN";

    fn entry() -> Result<Entry, String> {
        Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT)
            .map_err(|error| format!("system keychain error: {error}"))
    }

    /// A read probe is the only dependable availability check: `Entry::new` is lazy and
    /// succeeds even when the Secret Service, Keychain or Credential Manager is unreachable.
    pub fn available() -> bool {
        match entry() {
            Ok(entry) => matches!(entry.get_password(), Ok(_) | Err(Error::NoEntry)),
            Err(_) => false,
        }
    }

    pub fn load() -> Result<Option<String>, String> {
        let entry = entry()?;
        match entry.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(Error::NoEntry) => Ok(None),
            Err(error) => Err(format!("system keychain error: {error}")),
        }
    }

    pub fn save(token: &str) -> Result<(), String> {
        entry()?
            .set_password(token)
            .map_err(|error| format!("system keychain error: {error}"))
    }

    pub fn clear() -> Result<(), String> {
        match entry()?.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(error) => Err(format!("system keychain error: {error}")),
        }
    }
}

#[cfg(not(desktop))]
mod keychain {
    const UNAVAILABLE: &str = "system keychain is not available on this platform";

    pub fn available() -> bool {
        false
    }

    pub fn load() -> Result<Option<String>, String> {
        Err(UNAVAILABLE.to_string())
    }

    pub fn save(_token: &str) -> Result<(), String> {
        Err(UNAVAILABLE.to_string())
    }

    pub fn clear() -> Result<(), String> {
        Err(UNAVAILABLE.to_string())
    }
}

#[tauri::command]
async fn keychain_available() -> bool {
    tauri::async_runtime::spawn_blocking(keychain::available)
        .await
        .unwrap_or(false)
}

#[tauri::command]
async fn keychain_load() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(keychain::load)
        .await
        .map_err(|error| format!("system keychain task failed: {error}"))?
}

#[tauri::command]
async fn keychain_save(token: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || keychain::save(&token))
        .await
        .map_err(|error| format!("system keychain task failed: {error}"))?
}

#[tauri::command]
async fn keychain_clear() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(keychain::clear)
        .await
        .map_err(|error| format!("system keychain task failed: {error}"))?
}

#[cfg(desktop)]
mod tray {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use tauri::image::Image;
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::{AppHandle, Manager, State};

    const TRAY_ID: &str = "main";
    const MENU_SHOW: &str = "show";
    const MENU_STATUS: &str = "sync-status";
    const MENU_QUIT: &str = "quit";
    const DEFAULT_STATUS: &str = "Sync: starting…";

    /// Tray state shared with the webview: the sync status menu item (updated from JS) and
    /// whether closing the window should hide it to the tray instead of quitting.
    pub struct TrayState {
        status_item: Mutex<Option<MenuItem<tauri::Wry>>>,
        close_to_tray: AtomicBool,
    }

    impl TrayState {
        pub fn close_to_tray(&self) -> bool {
            self.close_to_tray.load(Ordering::SeqCst)
        }
    }

    #[tauri::command]
    pub fn set_tray_status(state: State<'_, TrayState>, text: String) -> Result<(), String> {
        let item = state
            .status_item
            .lock()
            .map_err(|_| "tray status lock poisoned".to_string())?;
        if let Some(item) = item.as_ref() {
            item.set_text(text).map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    #[tauri::command]
    pub fn set_close_to_tray(state: State<'_, TrayState>, enabled: bool) {
        state.close_to_tray.store(enabled, Ordering::SeqCst);
    }

    fn show_main_window(app: &AppHandle) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }

    fn toggle_main_window(app: &AppHandle) {
        if let Some(window) = app.get_webview_window("main") {
            let visible = window.is_visible().unwrap_or(false);
            let minimized = window.is_minimized().unwrap_or(false);
            if visible && !minimized {
                let _ = window.hide();
            } else {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }
    }

    /// Creates the tray icon (Show NoteSy / Sync status / Quit) and registers the shared state.
    /// A failed tray build is logged but never prevents the app from starting.
    pub fn setup(app: &tauri::App) -> tauri::Result<()> {
        let show_item = MenuItem::with_id(app, MENU_SHOW, "Show NoteSy", true, None::<&str>)?;
        let status_item = MenuItem::with_id(app, MENU_STATUS, DEFAULT_STATUS, false, None::<&str>)?;
        let quit_item = MenuItem::with_id(app, MENU_QUIT, "Quit", true, None::<&str>)?;
        let separator = PredefinedMenuItem::separator(app)?;
        let menu = Menu::with_items(app, &[&show_item, &status_item, &separator, &quit_item])?;

        app.manage(TrayState {
            status_item: Mutex::new(Some(status_item)),
            close_to_tray: AtomicBool::new(false),
        });

        let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;
        let built = TrayIconBuilder::with_id(TRAY_ID)
            .icon(icon)
            .tooltip("NoteSy")
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| match event.id().as_ref() {
                MENU_SHOW => show_main_window(app),
                MENU_QUIT => app.exit(0),
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    toggle_main_window(tray.app_handle());
                }
            })
            .build(app);
        match built {
            Ok(_) => eprintln!("[tray] icon created"),
            Err(error) => eprintln!("[tray] failed to create tray icon: {error}"),
        }
        Ok(())
    }
}

/// Lets the web app tell the Android shell which theme is resolved so the window background
/// behind the system bars and the status/navigation bar icon colours match it. The activity
/// theme only follows the OS DayNight mode, which disagrees when the user picks Light or Dark
/// in-app. A no-op on desktop (and iOS, where no native theme plugin is registered).
mod theme {
    use tauri::plugin::{Builder, TauriPlugin};
    use tauri::Wry;

    #[cfg(target_os = "android")]
    use tauri::plugin::PluginHandle;
    #[cfg(target_os = "android")]
    use tauri::{Manager, State};

    #[cfg(target_os = "android")]
    struct ThemeHandle(PluginHandle<Wry>);

    #[cfg(target_os = "android")]
    #[tauri::command]
    fn set_dark(handle: State<'_, ThemeHandle>, dark: bool) -> Result<(), String> {
        handle
            .0
            .run_mobile_plugin::<serde_json::Value>("setDark", serde_json::json!({ "dark": dark }))
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    #[cfg(not(target_os = "android"))]
    #[tauri::command]
    fn set_dark(dark: bool) -> Result<(), String> {
        let _ = dark;
        Ok(())
    }

    pub fn plugin() -> TauriPlugin<Wry> {
        Builder::<Wry>::new("theme")
            .setup(|_app, _api| {
                #[cfg(target_os = "android")]
                {
                    let handle = _api.register_android_plugin("com.lohzi.notes", "ThemePlugin")?;
                    _app.manage(ThemeHandle(handle));
                }
                Ok(())
            })
            .invoke_handler(tauri::generate_handler![set_dark])
            .build()
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(theme::plugin())
        .setup(|app| {
            if let Err(error) = tray::setup(app) {
                eprintln!("[tray] setup failed: {error}");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<tray::TrayState>().close_to_tray() {
                    api.prevent_close();
                    if let Err(error) = window.hide() {
                        eprintln!("[tray] hide on close failed: {error}");
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            keychain_available,
            keychain_load,
            keychain_save,
            keychain_clear,
            tray::set_tray_status,
            tray::set_close_to_tray
        ]);

    #[cfg(not(desktop))]
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(theme::plugin())
        .invoke_handler(tauri::generate_handler![
            keychain_available,
            keychain_load,
            keychain_save,
            keychain_clear
        ]);

    builder
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

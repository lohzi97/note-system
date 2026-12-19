const KEYCHAIN_SERVICE: &str = "com.lohzi.notes";
const KEYCHAIN_ACCOUNT: &str = "NOTES_TOKEN";

#[cfg(desktop)]
mod keychain {
    use keyring::{Entry, Error};

    fn entry() -> Result<Entry, String> {
        Entry::new(super::KEYCHAIN_SERVICE, super::KEYCHAIN_ACCOUNT)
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            keychain_available,
            keychain_load,
            keychain_save,
            keychain_clear
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

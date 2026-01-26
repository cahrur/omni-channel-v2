use std::sync::{Arc, Mutex};

mod models;
mod commands;

use models::AppState;
use commands::{
    send_login_code,
    verify_login_code,
    init_session,
    check_session_status,
    get_chats,
    get_messages,
    send_message,
    send_media,
    download_media,
    get_contacts,
    spawn_go_backend
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Spawn Go backend
    let go_backend = spawn_go_backend();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(AppState {
            go_backend: Arc::new(Mutex::new(go_backend)),
        })
        .invoke_handler(tauri::generate_handler![
            send_login_code,
            verify_login_code,
            init_session,
            check_session_status,
            get_chats,
            get_messages,
            send_message,
            send_media,
            download_media,
            get_contacts
        ])
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

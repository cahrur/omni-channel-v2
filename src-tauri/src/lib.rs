// use tauri::Manager;
use std::sync::{Arc, Mutex};
use std::collections::HashMap;

// Declare modules
mod models;
mod persistence;
mod commands;

use models::WhatsappState;
// Import commands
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
    get_contacts
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_fs::init())
    .manage(WhatsappState {
        client: Arc::new(Mutex::new(None)),
        chats: Arc::new(Mutex::new(HashMap::new())),
        group_names: Arc::new(Mutex::new(HashMap::new())),
        contact_names: Arc::new(Mutex::new(HashMap::new())),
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

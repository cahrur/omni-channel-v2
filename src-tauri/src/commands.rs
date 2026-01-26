use tauri::{State, Emitter, Manager};
use crate::models::{ChatData, ChatMessage, Contact, MediaInfo, AppState};
use std::sync::Arc;
use std::process::{Command, Child};
use serde_json::json;

const GO_BACKEND_URL: &str = "http://localhost:8765";

// Spawn Go backend process
pub fn spawn_go_backend() -> Option<Child> {
    let exe_path = std::env::current_exe().ok()?;
    let exe_dir = exe_path.parent()?;
    
    #[cfg(target_os = "windows")]
    let backend_path = exe_dir.join("whatsmeow-bridge.exe");
    #[cfg(not(target_os = "windows"))]
    let backend_path = exe_dir.join("whatsmeow-bridge");

    if !backend_path.exists() {
        println!("Go backend not found at {:?}", backend_path);
        return None;
    }

    match Command::new(backend_path).spawn() {
        Ok(child) => {
            println!("Started Go backend with PID: {}", child.id());
            Some(child)
        }
        Err(e) => {
            println!("Failed to start Go backend: {}", e);
            None
        }
    }
}

#[tauri::command]
pub async fn send_login_code(phone: String) -> Result<String, String> {
    // Simple mock for now
    Ok("Code sent via WhatsApp".to_string())
}

#[tauri::command]
pub fn verify_login_code(phone: String, code: String) -> Result<bool, String> {
    Ok(code == "123456")
}

#[tauri::command]
pub async fn init_session(state: State<'_, AppState>, app_handle: tauri::AppHandle) -> Result<String, String> {
    let client = reqwest::Client::new();
    
    // Start WebSocket listener for events
    let app_clone = app_handle.clone();
    tokio::spawn(async move {
        if let Err(e) = start_ws_listener(app_clone).await {
            println!("WebSocket listener error: {}", e);
        }
    });

    // Initialize session via Go backend
    // Wait slightly to ensure WebSocket is connected
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    
    let resp = client.post(format!("{}/api/session/init", GO_BACKEND_URL))
        .send().await
        .map_err(|e| format!("Failed to connect to Go backend: {}", e))?;

    let data: serde_json::Value = resp.json().await
        .map_err(|e| format!("Invalid response: {}", e))?;

    let status = data["status"].as_str().unwrap_or("unknown");
    
    if status == "connected" {
        let _ = app_handle.emit("session_status", "connected");
    }

    Ok(status.to_string())
}

async fn start_ws_listener(app: tauri::AppHandle) -> Result<(), String> {
    use tokio_tungstenite::{connect_async, tungstenite::Message};
    use futures_util::StreamExt;

    let url = "ws://localhost:8765/ws";
    
    // Connect immediately
    // tokio::time::sleep(std::time::Duration::from_secs(1)).await;

    let (ws_stream, _) = connect_async(url).await
        .map_err(|e| format!("WebSocket connection failed: {}", e))?;

    let (_, mut read) = ws_stream.split();

    while let Some(msg) = read.next().await {
        match msg {
            Ok(Message::Text(text)) => {
                if let Ok(data) = serde_json::from_str::<serde_json::Value>(&text) {
                    let event = data["event"].as_str().unwrap_or("");
                    let event_data = &data["data"];
                    
                    match event {
                        "qr_code" => {
                            if let Some(code) = event_data["code"].as_str() {
                                let _ = app.emit("qr_code", code);
                            }
                        }
                        "session_status" => {
                            if let Some(status) = event_data["status"].as_str() {
                                let _ = app.emit("session_status", status);
                            }
                        }
                        "chats_update" => {
                            let _ = app.emit("chats_update", event_data.clone());
                        }
                        "new_message" => {
                            let _ = app.emit("new_message", event_data.clone());
                        }
                        _ => {}
                    }
                }
            }
            Err(e) => {
                println!("WebSocket error: {}", e);
                break;
            }
            _ => {}
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn check_session_status() -> Result<String, String> {
    let client = reqwest::Client::new();
    let resp = client.get(format!("{}/api/session/status", GO_BACKEND_URL))
        .send().await
        .map_err(|e| format!("Request failed: {}", e))?;

    let data: serde_json::Value = resp.json().await
        .map_err(|e| format!("Invalid response: {}", e))?;

    Ok(data["status"].as_str().unwrap_or("disconnected").to_string())
}

#[tauri::command]
pub async fn get_chats() -> Result<Vec<ChatData>, String> {
    let client = reqwest::Client::new();
    let resp = client.get(format!("{}/api/chats", GO_BACKEND_URL))
        .send().await
        .map_err(|e| format!("Request failed: {}", e))?;

    resp.json().await.map_err(|e| format!("Invalid response: {}", e))
}

#[tauri::command]
pub async fn get_messages(jid: String) -> Result<Vec<ChatMessage>, String> {
    let client = reqwest::Client::new();
    let resp = client.get(format!("{}/api/messages/{}", GO_BACKEND_URL, jid))
        .send().await
        .map_err(|e| format!("Request failed: {}", e))?;

    resp.json().await.map_err(|e| format!("Invalid response: {}", e))
}

#[tauri::command]
pub async fn get_contacts() -> Result<Vec<Contact>, String> {
    let client = reqwest::Client::new();
    let resp = client.get(format!("{}/api/contacts", GO_BACKEND_URL))
        .send().await
        .map_err(|e| format!("Request failed: {}", e))?;

    resp.json().await.map_err(|e| format!("Invalid response: {}", e))
}

#[tauri::command]
pub async fn send_message(jid: String, text: String) -> Result<String, String> {
    let client = reqwest::Client::new();
    let resp = client.post(format!("{}/api/messages/send", GO_BACKEND_URL))
        .json(&json!({"jid": jid, "text": text}))
        .send().await
        .map_err(|e| format!("Request failed: {}", e))?;

    if resp.status().is_success() {
        Ok("sent".to_string())
    } else {
        Err("Failed to send message".to_string())
    }
}

#[tauri::command]
pub async fn send_media(jid: String, file_path: String, caption: Option<String>) -> Result<String, String> {
    let client = reqwest::Client::new();
    let resp = client.post(format!("{}/api/media/send", GO_BACKEND_URL))
        .json(&json!({"jid": jid, "filePath": file_path, "caption": caption}))
        .send().await
        .map_err(|e| format!("Request failed: {}", e))?;

    if resp.status().is_success() {
        Ok("sent".to_string())
    } else {
        Err("Failed to send media".to_string())
    }
}

#[tauri::command]
pub async fn download_media(message_id: String, media_info: serde_json::Value) -> Result<String, String> {
    let client = reqwest::Client::new();
    let resp = client.post(format!("{}/api/media/download", GO_BACKEND_URL))
        .json(&json!({"messageId": message_id, "mediaInfo": media_info}))
        .send().await
        .map_err(|e| format!("Request failed: {}", e))?;

    if !resp.status().is_success() {
        let error_text = resp.text().await.unwrap_or_default();
        return Err(format!("Download failed: {}", error_text));
    }

    // Go backend returns the data URL directly as a JSON string
    let data_url: String = resp.json().await
        .map_err(|e| format!("Invalid response: {}", e))?;

    Ok(data_url)
}

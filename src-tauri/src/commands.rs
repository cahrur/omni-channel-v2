use tauri::{State, Emitter};
use crate::models::{ChatData, ChatMessage, Contact, MediaInfo, WhatsappState};
use crate::persistence::{load_chats_from_disk, save_chats_to_disk, get_chats_file_path};
// use std::collections::HashMap;
use std::sync::Arc;
use std::env;
use std::fs;
use std::path::PathBuf;
use std::io::Write;
use serde_json::json;
use dotenv::dotenv;
use whatsapp_rust::bot::Bot;
use whatsapp_rust::store::SqliteStore;
use whatsapp_rust_tokio_transport::TokioWebSocketTransportFactory;
use whatsapp_rust_ureq_http_client::UreqHttpClient;
use wacore::types::events::Event;
use wacore_binary::jid::Jid;
use waproto::whatsapp as wa;
use waproto::whatsapp::message::{ImageMessage, VideoMessage, AudioMessage, DocumentMessage};
use wacore::download::MediaType;

// Static flags for initialization and cleanup
static IS_INITIALIZING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static NEEDS_DB_CLEANUP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub async fn send_login_code(phone: String) -> Result<String, String> {
    println!("Sending login code to {}", phone);
    dotenv().ok();

    let code = "123456"; 
    let api_key = env::var("WAPISENDER_API_KEY").unwrap_or_else(|_| "72E37DA8-2301-424D-BC01-FDDE08F0C847".to_string());
    let device_key = env::var("WAPISENDER_DEVICE_KEY").unwrap_or_else(|_| "DMU4AO".to_string());
    let message = format!("Your Omni Channel login code is: {}", code);
    let url = "https://wapisender.id/api/v5/message/text";

    let client = reqwest::Client::new();
    let body = json!({
        "api_key": api_key,
        "device_key": device_key,
        "destination": phone,
        "message": message
    });

    let res = client.post(url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Request failed: {}", e))?;

    if res.status().is_success() {
        Ok("Code sent via WhatsApp".to_string())
    } else {
        Err(format!("Gateway error: {}", res.status()))
    }
}

#[tauri::command]
pub fn verify_login_code(phone: String, code: String) -> Result<bool, String> {
    println!("Verifying code {} for {}", code, phone);
    if code == "123456" {
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub async fn init_session(state: State<'_, WhatsappState>, app_handle: tauri::AppHandle) -> Result<String, String> {
    println!("Initializing Native Rust WhatsApp Session...");
    
    if state.client.lock().unwrap().is_some() {
        return Ok("Session already initialized".to_string());
    }

    // Check global initialization lock to prevent race conditions (Double Init)
    if IS_INITIALIZING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        println!(">>> init_session: Already initializing, skipping duplicate request.");
        return Ok("Initialization in progress".to_string());
    }

    // Load persisted chats from disk
    let loaded_chats = load_chats_from_disk();
    if !loaded_chats.is_empty() {
        let mut chats = state.chats.lock().unwrap();
        *chats = loaded_chats.clone();
        // Emit update immediately so UI populates
        let _ = app_handle.emit("chats_update", chats.clone());
    }

    let state_client = state.client.clone();
    let state_chats = state.chats.clone();
    let state_group_names = state.group_names.clone();
    let state_contact_names = state.contact_names.clone();
    let app_handle_clone = app_handle.clone();

    tokio::spawn(async move {
        // Ensure we unlock the initializer flag when this block exits (success or fail)
        struct InitializationGuard;
        impl Drop for InitializationGuard {
            fn drop(&mut self) {
                IS_INITIALIZING.store(false, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let _guard = InitializationGuard;
        // Use absolute path in user's app data directory
        let db_path = dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("omni-channel")
            .join("whatsapp.db");

        // Create directory if it doesn't exist
        if let Some(parent) = db_path.parent() {
            let _ = std::fs::create_dir_all(parent);
            
            // Check for logout marker - if previous run logged out, clean up synchronously
            // This only runs on FRESH app start (after app was closed and restarted)
            let marker_path = parent.join("logout.marker");
            if marker_path.exists() {
                println!(">>> init_session: Found logout.marker. Cleaning up old database...");
                let db_file = parent.join("whatsapp.db");
                let db_shm = parent.join("whatsapp.db-shm");
                let db_wal = parent.join("whatsapp.db-wal");
                
                // On fresh start, files should not be locked. Simple delete.
                let _ = fs::remove_file(&db_file);
                let _ = fs::remove_file(&db_shm);
                let _ = fs::remove_file(&db_wal);
                let _ = fs::remove_file(&marker_path);
                println!(">>> Cleanup complete.");
            }
        }

        let db_path_str = db_path.to_string_lossy().to_string();
        println!("Opening database at {}", db_path_str);

        let backend = match SqliteStore::new(&db_path_str).await {
            Ok(b) => Arc::new(b),
            Err(e) => {
                println!("CRITICAL: Failed to initialize database: {}", e);
                let _ = app_handle_clone.emit("session_status", format!("error: {}", e));
                return;
            }
        };

        println!("Database opened successfully. Building bot...");

        // Clone untuk digunakan di dalam closure on_event
        let app_handle_for_event = app_handle_clone.clone();

        let bot_builder = Bot::builder()
            .with_backend(backend)
            .with_transport_factory(TokioWebSocketTransportFactory::new())
            .with_http_client(UreqHttpClient::new())
            .on_event(move |event, client| {
                let app = app_handle_for_event.clone();
                let state_client_inner = state_client.clone();
                let state_chats_inner = state_chats.clone();
                let state_group_names_inner = state_group_names.clone();
                let state_contact_names_inner = state_contact_names.clone();

                async move {
                    println!(">>> [ON_EVENT LOG] Received event: {:?}", std::mem::discriminant(&event));
                    match event {
                        Event::PairingQrCode { code, .. } => {
                            println!("QR Code received");
                            let _ = app.emit("qr_code", code);
                        }
                        Event::Connected(_) => {
                            println!("WhatsApp Connected!");
                            // Simpan client saat connected
                            {
                                let mut lock = state_client_inner.lock().unwrap();
                                *lock = Some(client.clone());
                                println!(">>> Client saved to state");
                            }
                            let _ = app.emit("session_status", "connected");
                        }
                        Event::Disconnected(reason) => {
                            println!("WhatsApp Disconnected: {:?}", reason);
                            
                            // Check if we were ever connected (client was set)
                            let was_connected = {
                                let lock = state_client_inner.lock().unwrap();
                                lock.is_some()
                            };
                            
                            // Clear client
                            {
                                let mut lock = state_client_inner.lock().unwrap();
                                *lock = None;
                                println!(">>> Client cleared from state");
                            }
                            
                            if !was_connected {
                                // Disconnected before ever connecting = invalid session
                                // Treat like logout - need to clean up database
                                println!(">>> Disconnected without ever connecting - session likely invalid");
                                println!(">>> Setting NEEDS_DB_CLEANUP to force re-login");
                                
                                // Clear persisted chats since session is invalid
                                if let Some(path) = get_chats_file_path() {
                                    let _ = fs::remove_file(path);
                                    println!(">>> Deleted persisted chats.json");
                                }
                                
                                NEEDS_DB_CLEANUP.store(true, std::sync::atomic::Ordering::SeqCst);
                                let _ = app.emit("session_status", "session_invalid");
                            } else {
                                // Normal disconnect after being connected - just emit disconnected
                                let _ = app.emit("session_status", "disconnected");
                            }
                        }
                        Event::JoinedGroup(lazy_conv) => {
                            // Extract group name when joining a group
                            if let Some(conv) = lazy_conv.get() {
                                let group_jid = conv.id.clone();
                                if let Some(ref name) = conv.name {
                                    if !name.is_empty() {
                                        // Cache group name
                                        {
                                            let mut group_names = state_group_names_inner.lock().unwrap();
                                            group_names.insert(group_jid.clone(), name.clone());
                                            println!(">>> JoinedGroup - Cached group name: {} -> {}", group_jid, name);
                                        }

                                        // Update or Create chat entry
                                        {
                                            let mut chats = state_chats_inner.lock().unwrap();
                                            let entry = chats.entry(group_jid.clone()).or_insert(ChatData {
                                                id: group_jid.clone(),
                                                name: name.clone(),
                                                last_message: "".to_string(),
                                                time: "".to_string(),
                                                unread_count: 0,
                                                messages: Vec::new(),
                                                timestamp: 0,
                                                is_group: true,
                                            });
                                            if entry.name != *name {
                                                entry.name = name.clone();
                                            }
                                            // Emit update to frontend immediately for this single group
                                            let _ = app.emit("chats_update", chats.clone());
                                            save_chats_to_disk(&chats);
                                        }
                                    }
                                }
                            }
                        }
                        Event::HistorySync(history) => {
                            // Prominent logging
                            println!("\n\n!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
                            println!(">>> HISTORY_SYNC: {} conversations", history.conversations.len());
                            
                            // Log first few conversations with their messages count
                            for (i, conv) in history.conversations.iter().take(3).enumerate() {
                                println!(">>> Conv[{}]: {} - name={:?} - MESSAGES: {}", 
                                    i, conv.id, conv.name, conv.messages.len());
                            }
                            println!("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!\n\n");
                            println!("===============================================");
                            // Extract group names and messages from history sync conversations
                            let mut updates_made = false;
                            
                            // Acquire locks *once* for the entire history batch if possible, 
                            // but since we also need other locks inside, let's keep it granular or careful order.
                            // Better: process everything into a local structure then update state once? 
                            // Or just lock once and do all updates.
                            
                            {
                                let mut chats = state_chats_inner.lock().unwrap();
                                
                                for conv in &history.conversations {
                                    let jid = conv.id.clone();
                                    let mut chat_name_to_use = None;

                                    if jid.contains("@g.us") {
                                        if let Some(ref name) = conv.name {
                                            if !name.is_empty() {
                                                let mut group_names = state_group_names_inner.lock().unwrap();
                                                group_names.insert(jid.clone(), name.clone());
                                                println!(">>> HistorySync - Cached group name: {} -> {}", jid, name);
                                                chat_name_to_use = Some(name.clone());
                                            }
                                        }
                                    } else if jid.contains("@s.whatsapp.net") {
                                        // Cache contact names from personal chats
                                        if let Some(ref name) = conv.name {
                                            if !name.is_empty() {
                                                let mut contact_names = state_contact_names_inner.lock().unwrap();
                                                contact_names.insert(jid.clone(), name.clone());
                                                println!(">>> HistorySync - Cached contact name: {} -> {}", jid, name);
                                                chat_name_to_use = Some(name.clone());
                                            }
                                        }
                                    }

                                    // Process historical messages
                                    let mut new_messages: Vec<ChatMessage> = Vec::new();
                                    println!(">>> HistorySync Debug: Processing convo {} with {} messages", jid, conv.messages.len());
                                    
                                    for msg_info in &conv.messages {
                                        if let Some(ref web_msg_info) = msg_info.message {
                                            // println!(">>> HistorySync Debug: Processing msg in {}", jid);

                                            // Attempt to update chat name from push_name if missing (Personal chats only)
                                            if chat_name_to_use.is_none() && jid.contains("@s.whatsapp.net") {
                                                let is_me = web_msg_info.key.from_me.unwrap_or(false);
                                                if !is_me {
                                                    if let Some(ref push_name) = web_msg_info.push_name {
                                                        if !push_name.is_empty() {
                                                            chat_name_to_use = Some(push_name.clone());
                                                            // Update cache
                                                            state_contact_names_inner.lock().unwrap().insert(jid.clone(), push_name.clone());
                                                            // println!(">>> HistorySync - Found fallback name from push_name: {} -> {}", jid, push_name);
                                                        }
                                                    }
                                                }
                                            }

                                            // Attempt to update group name from context_info if missing (Group chats only)
                                            if chat_name_to_use.is_none() && jid.contains("@g.us") {
                                                 if let Some(ref original_msg) = web_msg_info.message {
                                                     let msg = original_msg; // Reuse original msg for this check
                                                     
                                                     let group_name_from_ctx = msg.extended_text_message.as_ref()
                                                        .and_then(|m| m.context_info.as_ref())
                                                        .and_then(|ctx| ctx.group_subject.clone())
                                                        .or_else(|| {
                                                            msg.image_message.as_ref()
                                                                .and_then(|m| m.context_info.as_ref())
                                                                .and_then(|ctx| ctx.group_subject.clone())
                                                        })
                                                        .or_else(|| {
                                                            msg.video_message.as_ref()
                                                                .and_then(|m| m.context_info.as_ref())
                                                                .and_then(|ctx| ctx.group_subject.clone())
                                                        });
                                                    
                                                    if let Some(name) = group_name_from_ctx {
                                                        if !name.is_empty() {
                                                            chat_name_to_use = Some(name.clone());
                                                            // Update cache
                                                            state_group_names_inner.lock().unwrap().insert(jid.clone(), name.clone());
                                                            // println!(">>> HistorySync - Found fallback group name from context_info: {} -> {}", jid, name);
                                                        }
                                                    }
                                                 }
                                            }

                                            if let Some(ref original_msg) = web_msg_info.message {
                                                // Unwrap message (handle ephemeral, viewOnce, etc.)
                                                let mut msg = original_msg;
                                                
                                                // Simple unwrapping loop (limited depth)
                                                for _ in 0..3 {
                                                    if let Some(ref ephemeral) = msg.ephemeral_message {
                                                        if let Some(ref inner) = ephemeral.message {
                                                            msg = inner;
                                                            continue;
                                                        }
                                                    }
                                                    if let Some(ref view_once) = msg.view_once_message {
                                                        if let Some(ref inner) = view_once.message {
                                                            msg = inner;
                                                            continue;
                                                        }
                                                    }
                                                    if let Some(ref view_once_v2) = msg.view_once_message_v2 {
                                                        if let Some(ref inner) = view_once_v2.message {
                                                            msg = inner;
                                                            continue;
                                                        }
                                                    }
                                                    if let Some(ref doc_caption) = msg.document_with_caption_message {
                                                        if let Some(ref inner) = doc_caption.message {
                                                            msg = inner;
                                                            continue;
                                                        }
                                                    }
                                                    if let Some(ref edit) = msg.edited_message {
                                                         if let Some(ref inner) = edit.message {
                                                             // For edited messages, we usually want the new content
                                                             if let Some(ref protocol) = inner.protocol_message {
                                                                 if let Some(ref edited_content) = protocol.edited_message {
                                                                     msg = edited_content;
                                                                     continue;
                                                                 }
                                                             }
                                                         }
                                                    }
                                                    break;
                                                }

                                                let (text, media_type, media_url, media_info, link_preview) = if let Some(ref conversation) = msg.conversation {
                                                    (conversation.clone(), None, None, None, None)
                                                } else if let Some(ref ext) = msg.extended_text_message {
                                                    (ext.text.clone().unwrap_or_default(), Some("link".to_string()), None, None, None)
                                                } else if let Some(ref img) = msg.image_message {
                                                    let caption = img.caption.clone().unwrap_or_default();
                                                    let text = if caption.is_empty() { "📷 Foto".to_string() } else { format!("📷 {}", caption) };
                                                    (text, Some("image".to_string()), None, None, None) 
                                                } else if let Some(ref vid) = msg.video_message {
                                                    let caption = vid.caption.clone().unwrap_or_default();
                                                    let text = if caption.is_empty() { "🎥 Video".to_string() } else { format!("🎥 {}", caption) };
                                                    (text, Some("video".to_string()), None, None, None)
                                                } else if let Some(ref _audio) = msg.audio_message {
                                                    ("🎵 Audio".to_string(), Some("audio".to_string()), None, None, None)
                                                } else if let Some(ref doc) = msg.document_message {
                                                    let filename = doc.file_name.clone().unwrap_or_else(|| "Dokumen".to_string());
                                                    (format!("📄 {}", filename), Some("document".to_string()), None, None, None)
                                                } else if let Some(ref _sticker) = msg.sticker_message {
                                                    ("🎭 Sticker".to_string(), Some("sticker".to_string()), None, None, None)
                                                } else {
                                                    println!(">>> HistorySync Warning: Unhandled message type for {}", jid);
                                                    continue; 
                                                };

                                               let is_me = web_msg_info.key.from_me.unwrap_or(false);
                                               let timestamp = web_msg_info.message_timestamp.unwrap_or(0); // This is u64
                                               // Convert timestamp (seconds) to formatted time
                                               let time_str = chrono::DateTime::from_timestamp(timestamp as i64, 0)
                                                    .map(|dt| dt.with_timezone(&chrono::Local).format("%H:%M").to_string())
                                                    .unwrap_or_else(|| "".to_string());
                                                
                                                new_messages.push(ChatMessage {
                                                    id: web_msg_info.key.id.clone().unwrap_or_default(),
                                                    text,
                                                    is_me,
                                                    time: time_str,
                                                    timestamp,
                                                    is_read: !is_me, // Assume history is read
                                                    media_type,
                                                    media_url,
                                                    media_path: None,
                                                    media_info,
                                                    link_preview,
                                                    sender_name: None, // Simplified for history
                                                    sender_jid: None,
                                                });
                                            } else {
                                                println!(">>> HistorySync Warning: msg_info.message.message is None for {}", jid);
                                            }
                                        } else {
                                            println!(">>> HistorySync Warning: msg_info.message is None for {}", jid);
                                        }
                                    }
                                    println!(">>> HistorySync Debug: Finished convo {} with {} new messages", jid, new_messages.len());

                                    // Determine name to use (cached or default)
                                    let display_name = if let Some(name) = chat_name_to_use {
                                        name
                                    } else {
                                        // Try to lookup in cache (Already have lock on group/contact names if needed, but since we are iterating many, 
                                        // we should likely clone the map or just peek? Warning: Locking groups inside chats lock is fine if consistent order, 
                                        // but we want to avoid deadlock. Since we only read here, it's safer to have cloned or just careful.)
                                        // Actually simpler: we updated cache above.
                                        if jid.contains("@g.us") {
                                            state_group_names_inner.lock().unwrap().get(&jid).cloned().unwrap_or_else(|| {
                                                 format!("Grup: {}", jid.split('@').next().unwrap_or("Unknown"))
                                            })
                                        } else {
                                             state_contact_names_inner.lock().unwrap().get(&jid).cloned().unwrap_or_else(|| {
                                                 jid.split('@').next().unwrap_or(&jid).to_string()
                                             })
                                        }
                                    };

                                    // Ensure chat entry exists regardless of messages
                                    let entry = chats.entry(jid.clone()).or_insert(ChatData {
                                        id: jid.clone(),
                                        name: display_name.clone(),
                                        last_message: "".to_string(),
                                        time: "".to_string(),
                                        unread_count: 0,
                                        messages: Vec::new(),
                                        timestamp: 0,
                                        is_group: jid.contains("@g.us"),
                                    });
                                    
                                    // Update name if we found a better one
                                    if entry.name == jid || (entry.name.starts_with("Grup:") && !display_name.starts_with("Grup:")) {
                                        entry.name = display_name;
                                        updates_made = true; // Mark as updated if name changed
                                    }

                                    // Merge messages if any
                                    if !new_messages.is_empty() {
                                        for msg in new_messages {
                                            if !entry.messages.iter().any(|m| m.id == msg.id) {
                                                entry.messages.push(msg);
                                            }
                                        }
                                        
                                        // Sort by timestamp
                                        entry.messages.sort_by(|a, b| a.timestamp.cmp(&b.timestamp));

                                        // Update last message info
                                        if let Some(last) = entry.messages.last() {
                                            entry.last_message = last.text.clone();
                                            entry.time = last.time.clone();
                                            entry.timestamp = last.timestamp;
                                        }
                                        
                                        updates_made = true;
                                    }
                                }
                                
                                // Batch emit and save
                                if updates_made {
                                    // Emit update to frontend ONCE
                                    let _ = app.emit("chats_update", chats.clone());
                                    // Persist to disk ONCE
                                    save_chats_to_disk(&chats);
                                    println!(">>> HistorySync processed batch. UI updated.");
                                }
                            }
                        }
                        Event::ContactUpdate(contact_update) => {
                            // Cache contact names from contact updates
                            let jid = contact_update.jid.to_string();
                            if let Some(ref first_name) = contact_update.action.first_name {
                                let full_name = if let Some(ref last_name) = contact_update.action.full_name {
                                    last_name.clone()
                                } else {
                                    first_name.clone()
                                };
                                if !full_name.is_empty() {
                                    {
                                        let mut contact_names = state_contact_names_inner.lock().unwrap();
                                        contact_names.insert(jid.clone(), full_name.clone());
                                        println!(">>> ContactUpdate - Cached contact name: {} -> {}", jid, full_name);
                                    }

                                    // Only update existing chat entry if exists
                                    {
                                        let mut chats = state_chats_inner.lock().unwrap();
                                        if let Some(chat) = chats.get_mut(&jid) {
                                            if chat.name != full_name {
                                                chat.name = full_name;
                                                // Emit update to refresh UI
                                                let _ = app.emit("chats_update", chats.clone());
                                                save_chats_to_disk(&chats);
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        Event::LoggedOut(reason) => {
                            println!(">>> WhatsApp Logged Out: {:?}", reason);
                            
                            {
                                let mut lock = state_client_inner.lock().unwrap();
                                *lock = None;
                            }
                            
                            // Clear all in-memory state
                            {
                                let mut chats = state_chats_inner.lock().unwrap();
                                chats.clear();
                                let mut groups = state_group_names_inner.lock().unwrap();
                                groups.clear();
                                let mut contacts = state_contact_names_inner.lock().unwrap();
                                contacts.clear();
                                
                                // Emit empty chats update to clear UI immediately
                                let _ = app.emit("chats_update", chats.clone());
                            }

                            // Delete persistence file
                            if let Some(path) = get_chats_file_path() {
                                let _ = fs::remove_file(path);
                                println!(">>> Deleted persisted chats.json");
                            }
                            
                            // Set flag for cleanup AFTER bot.run() returns (when SQLite is closed)
                            NEEDS_DB_CLEANUP.store(true, std::sync::atomic::Ordering::SeqCst);
                            println!(">>> Set NEEDS_DB_CLEANUP flag. Will clean up after bot exits.");
                            
                            // Immediately emit a "logging_out" status so UI knows we're in transition
                            let _ = app.emit("session_status", "logging_out");
                        }
                        Event::StreamReplaced(_) => {
                            println!(">>> Session Replaced (Conflict)");
                             let _ = app.emit("session_status", "conflict");
                        }

                        Event::Message(msg, info) => {
                            // Filter: Skip status/broadcast messages
                            let chat_jid_raw = info.source.chat.to_string();
                            if chat_jid_raw.contains("status@broadcast") || chat_jid_raw.contains("@broadcast") {
                                println!(">>> Skipping status/broadcast message");
                                return;
                            }

                            // Debug: print full message structure
                            println!("=== MESSAGE DEBUG ===");
                            println!("From: {}", info.source.sender);
                            println!("Chat: {}", chat_jid_raw);
                            println!("conversation: {:?}", msg.conversation);
                            println!("=== END DEBUG ===");

                            // Determine media type, text, and media info
                            let (text, media_type, media_url, media_info, link_preview) = if let Some(ref conversation) = msg.conversation {
                                (conversation.clone(), None, None, None, None)
                            } else if let Some(ref ext) = msg.extended_text_message {
                                let text_content = ext.text.clone().unwrap_or_else(|| "[Link]".to_string());

                                // Extract link preview data
                                let preview = if ext.matched_text.is_some() || ext.title.is_some() {
                                    let thumbnail_base64 = ext.jpeg_thumbnail.as_ref().map(|bytes| {
                                        format!("data:image/jpeg;base64,{}", base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes))
                                    });
                                    Some(serde_json::json!({
                                        "url": ext.matched_text.clone(),
                                        "title": ext.title.clone(),
                                        "description": ext.description.clone(),
                                        "thumbnail": thumbnail_base64,
                                        "matchedText": ext.matched_text.clone()
                                    }))
                                } else {
                                    None
                                };

                                (text_content, Some("link".to_string()), None, None, preview)
                            } else if let Some(ref img) = msg.image_message {
                                let caption = img.caption.clone().unwrap_or_default();
                                let text = if caption.is_empty() { "📷 Foto".to_string() } else { format!("📷 {}", caption) };
                                let thumbnail_base64 = img.jpeg_thumbnail.as_ref().map(|bytes| {
                                    format!("data:image/jpeg;base64,{}", base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes))
                                });
                                let info = MediaInfo {
                                    url: img.url.clone(),
                                    direct_path: img.direct_path.clone(),
                                    media_key: img.media_key.clone(),
                                    file_sha256: img.file_sha256.clone(),
                                    file_enc_sha256: img.file_enc_sha256.clone(),
                                    file_length: img.file_length,
                                    mimetype: img.mimetype.clone(),
                                };
                                (text, Some("image".to_string()), thumbnail_base64, Some(info), None)
                            } else if let Some(ref vid) = msg.video_message {
                                let caption = vid.caption.clone().unwrap_or_default();
                                let text = if caption.is_empty() { "🎥 Video".to_string() } else { format!("🎥 {}", caption) };
                                let thumbnail_base64 = vid.jpeg_thumbnail.as_ref().map(|bytes| {
                                    format!("data:image/jpeg;base64,{}", base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes))
                                });
                                let info = MediaInfo {
                                    url: vid.url.clone(),
                                    direct_path: vid.direct_path.clone(),
                                    media_key: vid.media_key.clone(),
                                    file_sha256: vid.file_sha256.clone(),
                                    file_enc_sha256: vid.file_enc_sha256.clone(),
                                    file_length: vid.file_length,
                                    mimetype: vid.mimetype.clone(),
                                };
                                (text, Some("video".to_string()), thumbnail_base64, Some(info), None)
                            } else if let Some(ref audio) = msg.audio_message {
                                let info = MediaInfo {
                                    url: audio.url.clone(),
                                    direct_path: audio.direct_path.clone(),
                                    media_key: audio.media_key.clone(),
                                    file_sha256: audio.file_sha256.clone(),
                                    file_enc_sha256: audio.file_enc_sha256.clone(),
                                    file_length: audio.file_length,
                                    mimetype: audio.mimetype.clone(),
                                };
                                ("🎵 Audio".to_string(), Some("audio".to_string()), None, Some(info), None)
                            } else if let Some(ref doc) = msg.document_message {
                                let filename = doc.file_name.clone().unwrap_or_else(|| "Dokumen".to_string());
                                let info = MediaInfo {
                                    url: doc.url.clone(),
                                    direct_path: doc.direct_path.clone(),
                                    media_key: doc.media_key.clone(),
                                    file_sha256: doc.file_sha256.clone(),
                                    file_enc_sha256: doc.file_enc_sha256.clone(),
                                    file_length: doc.file_length,
                                    mimetype: doc.mimetype.clone(),
                                };
                                (format!("📄 {}", filename), Some("document".to_string()), None, Some(info), None)
                            } else if let Some(ref sticker) = msg.sticker_message {
                                let thumbnail_base64 = sticker.png_thumbnail.as_ref().map(|bytes| {
                                    format!("data:image/png;base64,{}", base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes))
                                });
                                let info = MediaInfo {
                                    url: sticker.url.clone(),
                                    direct_path: sticker.direct_path.clone(),
                                    media_key: sticker.media_key.clone(),
                                    file_sha256: sticker.file_sha256.clone(),
                                    file_enc_sha256: sticker.file_enc_sha256.clone(),
                                    file_length: sticker.file_length,
                                    mimetype: sticker.mimetype.clone(),
                                };
                                ("🎭 Sticker".to_string(), Some("sticker".to_string()), thumbnail_base64, Some(info), None)
                            } else if msg.contact_message.is_some() {
                                ("👤 Kontak".to_string(), Some("contact".to_string()), None, None, None)
                            } else if msg.location_message.is_some() {
                                ("📍 Lokasi".to_string(), Some("location".to_string()), None, None, None)
                            } else if msg.poll_creation_message.is_some() {
                                ("📊 Poll".to_string(), Some("poll".to_string()), None, None, None)
                            } else {
                                ("[Pesan tidak didukung]".to_string(), None, None, None, None)
                            };

                            // Determine chat JID and sender info
                            let raw_sender_jid = info.source.sender.to_string();
                            let chat_jid_raw = info.source.chat.to_string();

                            // Check if this is a group message
                            let is_group = chat_jid_raw.contains("@g.us");

                            // Normalize JID - hapus device ID
                            let normalize_jid = |jid: &str| -> String {
                                if jid.contains(':') && jid.contains('@') {
                                    let parts: Vec<&str> = jid.split('@').collect();
                                    if parts.len() == 2 {
                                        let phone = parts[0].split(':').next().unwrap_or(parts[0]);
                                        format!("{}@{}", phone, parts[1])
                                    } else {
                                        jid.to_string()
                                    }
                                } else {
                                    jid.to_string()
                                }
                            };

                            let chat_jid = normalize_jid(&chat_jid_raw);
                            let sender_jid_normalized = normalize_jid(&raw_sender_jid);

                            // Try to get group name from context_info in various message types
                            let group_name_from_msg = if is_group {
                                // Check all message types that might have context_info with group_subject
                                msg.extended_text_message.as_ref()
                                    .and_then(|m| m.context_info.as_ref())
                                    .and_then(|ctx| ctx.group_subject.clone())
                                    .or_else(|| {
                                        msg.image_message.as_ref()
                                            .and_then(|m| m.context_info.as_ref())
                                            .and_then(|ctx| ctx.group_subject.clone())
                                    })
                                    .or_else(|| {
                                        msg.video_message.as_ref()
                                            .and_then(|m| m.context_info.as_ref())
                                            .and_then(|ctx| ctx.group_subject.clone())
                                    })
                                    .or_else(|| {
                                        msg.audio_message.as_ref()
                                            .and_then(|m| m.context_info.as_ref())
                                            .and_then(|ctx| ctx.group_subject.clone())
                                    })
                                    .or_else(|| {
                                        msg.document_message.as_ref()
                                            .and_then(|m| m.context_info.as_ref())
                                            .and_then(|ctx| ctx.group_subject.clone())
                                    })
                                    .or_else(|| {
                                        msg.sticker_message.as_ref()
                                            .and_then(|m| m.context_info.as_ref())
                                            .and_then(|ctx| ctx.group_subject.clone())
                                    })
                                    .or_else(|| {
                                        msg.contact_message.as_ref()
                                            .and_then(|m| m.context_info.as_ref())
                                            .and_then(|ctx| ctx.group_subject.clone())
                                    })
                            } else {
                                None
                            };

                            // Update group name cache if found
                            if let Some(ref name) = group_name_from_msg {
                                let mut group_names = state_group_names_inner.lock().unwrap();
                                group_names.insert(chat_jid.clone(), name.clone());
                                println!(">>> Cached group name: {} -> {}", chat_jid, name);
                            }

                            // Get group name from cache or use default
                            let cached_group_name = {
                                let group_names = state_group_names_inner.lock().unwrap();
                                group_names.get(&chat_jid).cloned()
                            };

                            let final_group_name: Option<String> = cached_group_name.clone();

                            let is_me = info.source.is_from_me;
                            let timestamp = chrono::Utc::now().timestamp() as u64;
                            let time_str = chrono::Local::now().format("%H:%M").to_string();

                            let sender_name = if is_group && !is_me {
                                let contact_name = {
                                    let contact_names = state_contact_names_inner.lock().unwrap();
                                    contact_names.get(&sender_jid_normalized).cloned()
                                };

                                Some(if let Some(name) = contact_name {
                                    name
                                } else if !info.push_name.is_empty() {
                                    {
                                        let mut contact_names = state_contact_names_inner.lock().unwrap();
                                        if !contact_names.contains_key(&sender_jid_normalized) {
                                            contact_names.insert(sender_jid_normalized.clone(), info.push_name.clone());
                                            println!(">>> Message - Cached new contact name from push_name: {} -> {}", sender_jid_normalized, info.push_name);
                                        }
                                    }
                                    info.push_name.clone()
                                } else {
                                    sender_jid_normalized.split('@').next().unwrap_or("Unknown").to_string()
                                })
                            } else {
                                None
                            };

                            let chat_msg = ChatMessage {
                                id: info.id.clone(),
                                text: text.clone(),
                                is_me: is_me,
                                time: time_str.clone(),
                                timestamp,
                                is_read: is_me,
                                media_type: media_type,
                                media_url: media_url,
                                media_path: None,
                                media_info: media_info,
                                link_preview: link_preview,
                                sender_name: sender_name.clone(),
                                sender_jid: if is_group { Some(sender_jid_normalized.clone()) } else { None },
                            };

                            {
                                let mut chats = state_chats_inner.lock().unwrap();

                                let contact_display_name = if !is_group {
                                    let contact_names = state_contact_names_inner.lock().unwrap();
                                    contact_names.get(&chat_jid).cloned()
                                } else {
                                    None
                                };

                                let entry = chats.entry(chat_jid.clone()).or_insert(ChatData {
                                    id: chat_jid.clone(),
                                    name: if is_group {
                                        final_group_name.clone().unwrap_or_else(|| {
                                            format!("Grup: {}", chat_jid.split('@').next().unwrap_or("Unknown"))
                                        })
                                    } else {
                                        contact_display_name.clone().unwrap_or_else(|| {
                                            if !info.push_name.is_empty() {
                                                info.push_name.clone()
                                            } else {
                                                chat_jid.split('@').next().unwrap_or(&chat_jid).to_string()
                                            }
                                        })
                                    },
                                    last_message: "".to_string(),
                                    time: "".to_string(),
                                    unread_count: 0,
                                    messages: Vec::new(),
                                    timestamp: 0,
                                    is_group: is_group,
                                });

                                if is_group {
                                    if let Some(ref name) = final_group_name {
                                        if entry.name.starts_with("Grup:") || entry.name != *name {
                                            entry.name = name.clone();
                                        }
                                    }
                                } else {
                                    if let Some(ref name) = contact_display_name {
                                        if entry.name != *name {
                                            entry.name = name.clone();
                                        }
                                    }
                                }

                                entry.last_message = if is_group && sender_name.is_some() {
                                    format!("{}: {}", sender_name.as_ref().unwrap(), text)
                                } else {
                                    text
                                };
                                entry.time = time_str;
                                entry.timestamp = timestamp;
                                if !is_me {
                                    entry.unread_count += 1;
                                }
                                entry.messages.push(chat_msg);

                                let _ = app.emit("chats_update", chats.clone());
                                save_chats_to_disk(&chats);
                            }
                        }
                        _ => {
                            println!(">>> Unhandled Event: {:?}", event);
                        }
                    }
                }
            });



        match bot_builder.build().await {
            Ok(mut bot) => {
                println!("Bot built successfully, running...");
                let run_result = bot.run().await;
                
                // Bot has stopped - explicitly drop it to release SQLite connection
                println!(">>> Bot run finished. Dropping bot to release database...");
                drop(bot);
                
                // Give Windows time to release file handles
                println!(">>> Waiting for file handles to be released...");
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                
                // Check if we need to clean up the database (logout happened)
                if NEEDS_DB_CLEANUP.swap(false, std::sync::atomic::Ordering::SeqCst) {
                    println!(">>> Performing database cleanup after logout...");
                    
                    if let Some(app_dir) = dirs::data_local_dir() {
                        let db_path = app_dir.join("omni-channel");
                        let db_file = db_path.join("whatsapp.db");
                        let db_shm = db_path.join("whatsapp.db-shm");
                        let db_wal = db_path.join("whatsapp.db-wal");
                        let marker_path = db_path.join("logout.marker");
                        
                        // Now files should be unlocked - delete them
                        match fs::remove_file(&db_file) {
                            Ok(_) => println!(">>> Deleted whatsapp.db"),
                            Err(e) => println!(">>> Failed to delete whatsapp.db: {}", e),
                        }
                        let _ = fs::remove_file(&db_shm);
                        let _ = fs::remove_file(&db_wal);
                        
                        // Create marker for next startup (in case above deletions failed)
                        let _ = fs::File::create(&marker_path);
                        
                        println!(">>> Database cleanup complete.");
                    }
                    
                    // Now emit disconnected to trigger re-login flow
                    let _ = app_handle_clone.emit("session_status", "disconnected");
                    println!(">>> Emitted 'disconnected' event");
                } else if let Err(e) = run_result {
                    println!("Bot run error: {}", e);
                    let _ = app_handle_clone.emit("session_status", format!("error: {}", e));
                }
            },
            Err(e) => {
                println!("Failed to build bot: {}", e);
                let _ = app_handle_clone.emit("session_status", format!("error: {}", e));
            }
        }
    });
    
    Ok("Session initialization started".to_string())
}

#[tauri::command]
pub async fn check_session_status(state: State<'_, WhatsappState>) -> Result<String, String> {
    let client = state.client.lock().unwrap();
    if client.is_some() {
        Ok("connected".to_string())
    } else {
        Ok("disconnected".to_string())
    }
}

#[tauri::command]
pub async fn get_contacts(state: State<'_, WhatsappState>) -> Result<Vec<Contact>, String> {
    let contacts_map = state.contact_names.lock().unwrap();
    let mut contacts: Vec<Contact> = contacts_map.iter()
        .map(|(id, name)| Contact {
            id: id.clone(),
            name: name.clone(),
        })
        .collect();
    
    // Sort by name
    contacts.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    
    Ok(contacts)
}

#[tauri::command]
pub async fn get_chats(state: State<'_, WhatsappState>) -> Result<Vec<ChatData>, String> {
    let mut chats_map = state.chats.lock().unwrap();
    let contact_names = state.contact_names.lock().unwrap();
    let group_names = state.group_names.lock().unwrap();

    for (jid, chat) in chats_map.iter_mut() {
        let needs_update = chat.name.is_empty() 
            || chat.name.contains("@s.whatsapp.net") 
            || chat.name.contains("@g.us")
            || chat.name.chars().all(|c| c.is_numeric() || c == '+' || c == ' ' || c == '-');

        if needs_update {
            if jid.contains("@g.us") {
                if let Some(name) = group_names.get(jid) {
                     if !name.is_empty() {
                         chat.name = name.clone();
                     }
                }
            } else {
                 if let Some(name) = contact_names.get(jid) {
                     if !name.is_empty() {
                         chat.name = name.clone();
                     }
                 }
            }
        }
    }

    let mut chats: Vec<ChatData> = chats_map.values().cloned().collect();
    chats.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    
    if chats.is_empty() {
         return Ok(vec![
            ChatData {
                id: "mock@s.whatsapp.net".to_string(),
                name: "Welcome Bot".to_string(),
                last_message: "Scan QR to sync real chats!".to_string(),
                time: "Now".to_string(),
                unread_count: 1,
                messages: vec![],
                timestamp: 0,
                is_group: false,
            }
        ]);
    }

    Ok(chats)
}

#[tauri::command]
pub async fn get_messages(state: State<'_, WhatsappState>, jid: String) -> Result<Vec<ChatMessage>, String> {
    let chats_map = state.chats.lock().unwrap();
    if let Some(chat) = chats_map.get(&jid) {
        Ok(chat.messages.clone())
    } else {
        Ok(vec![])
    }
}

#[tauri::command]
pub async fn send_message(state: State<'_, WhatsappState>, jid: String, text: String) -> Result<String, String> {
    println!("Sending message to {}: {}", jid, text);
    
    let client_opt = {
        state.client.lock().unwrap().clone()
    };

    if let Some(client) = client_opt {
        let jid_parsed = jid.parse::<Jid>().map_err(|e| format!("Invalid JID: {}", e))?;
        
        let message = wa::Message {
            conversation: Some(text.clone()),
            ..Default::default()
        };

        match client.send_message(jid_parsed, message).await {
            Ok(_) => {
                let timestamp = chrono::Utc::now().timestamp() as u64;
                let time_str = chrono::Local::now().format("%H:%M").to_string();

                let mut chats_map = state.chats.lock().unwrap();
                let entry = chats_map.entry(jid.clone()).or_insert(ChatData {
                    id: jid.clone(),
                    name: jid.clone(),
                    last_message: "".to_string(),
                    time: "".to_string(),
                    unread_count: 0,
                    messages: Vec::new(),
                    timestamp: 0,
                    is_group: false,
                });

                entry.last_message = text.clone();
                entry.time = time_str.clone();
                entry.timestamp = timestamp;
                entry.messages.push(ChatMessage {
                    id: format!("sent-{}", timestamp),
                    text: text,
                    is_me: true,
                    time: time_str,
                    timestamp,
                    is_read: true,
                    media_type: None,
                    media_url: None,
                    media_path: None,
                    media_info: None,
                    link_preview: None,
                    sender_name: None,
                    sender_jid: None,
                });

                // Save to disk
                save_chats_to_disk(&chats_map);

                Ok("sent".to_string())
            },
            Err(e) => Err(format!("Failed to send: {}", e))
        }
    } else {
        Err("Client not connected".to_string())
    }
}

// Helper functions for media decryption
fn expand_media_key(media_key: &[u8], media_type: &str) -> Result<Vec<u8>, String> {
    use hkdf::Hkdf;
    use sha2::Sha256;

    let info: &[u8] = match media_type {
        "image" => b"WhatsApp Image Keys",
        "video" => b"WhatsApp Video Keys",
        "audio" => b"WhatsApp Audio Keys",
        "document" => b"WhatsApp Document Keys",
        "sticker" => b"WhatsApp Image Keys",
        _ => b"WhatsApp Image Keys",
    };

    let hk = Hkdf::<Sha256>::new(None, media_key);
    let mut okm = vec![0u8; 112];
    hk.expand(info, &mut okm)
        .map_err(|e| format!("HKDF expand failed: {}", e))?;

    Ok(okm)
}

fn decrypt_media(encrypted: &[u8], media_key: &[u8], media_type: &str) -> Result<Vec<u8>, String> {
    use aes::Aes256;
    use cbc::{Decryptor, cipher::{BlockDecryptMut, KeyIvInit, block_padding::Pkcs7}};

    // WhatsApp media key derivation
    let media_key_expanded = expand_media_key(media_key, media_type)?;

    let iv = &media_key_expanded[0..16];
    let cipher_key = &media_key_expanded[16..48];
    // let _mac_key = &media_key_expanded[48..80];

    // Encrypted data format: [encrypted_data (N-10 bytes)][mac (10 bytes)]
    if encrypted.len() < 10 {
        return Err("Encrypted data too short".to_string());
    }

    let encrypted_data = &encrypted[..encrypted.len() - 10];
    // let _mac = &encrypted[encrypted.len() - 10..];

    // Decrypt using AES-256-CBC
    type Aes256CbcDec = Decryptor<Aes256>;

    let mut buf = encrypted_data.to_vec();
    let decryptor = Aes256CbcDec::new_from_slices(cipher_key, iv)
        .map_err(|e| format!("Failed to create decryptor: {}", e))?;

    let decrypted = decryptor.decrypt_padded_mut::<Pkcs7>(&mut buf)
        .map_err(|e| format!("Decryption failed: {}", e))?;

    Ok(decrypted.to_vec())
}

#[tauri::command]
pub async fn send_media(state: State<'_, WhatsappState>, jid: String, file_path: String, caption: Option<String>) -> Result<String, String> {
    println!("Sending media to {}: {}", jid, file_path);

    // 1. Validate file
    let path = std::path::Path::new(&file_path);
    if !path.exists() {
        return Err("File not found".to_string());
    }

    // 2. Read file bytes
    let file_bytes = fs::read(&path).map_err(|e| format!("Failed to read file: {}", e))?;
    let filename = path.file_name().unwrap_or_default().to_string_lossy().to_string();

    // 3. Determine MIME type and media type
    let extension = path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    let (mimetype, media_type) = match extension.as_str() {
        // Images
        "jpg" | "jpeg" => ("image/jpeg", MediaType::Image),
        "png" => ("image/png", MediaType::Image),
        "gif" => ("image/gif", MediaType::Image),
        "webp" => ("image/webp", MediaType::Image),
        // Videos
        "mp4" => ("video/mp4", MediaType::Video),
        "mkv" => ("video/x-matroska", MediaType::Video),
        "avi" => ("video/x-msvideo", MediaType::Video),
        "mov" => ("video/quicktime", MediaType::Video),
        // Audio
        "mp3" => ("audio/mpeg", MediaType::Audio),
        "ogg" => ("audio/ogg", MediaType::Audio),
        "wav" => ("audio/wav", MediaType::Audio),
        "m4a" => ("audio/mp4", MediaType::Audio),
        // Documents (default)
        "pdf" => ("application/pdf", MediaType::Document),
        "doc" => ("application/msword", MediaType::Document),
        "docx" => ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", MediaType::Document),
        "xls" => ("application/vnd.ms-excel", MediaType::Document),
        "xlsx" => ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", MediaType::Document),
        "ppt" => ("application/vnd.ms-powerpoint", MediaType::Document),
        "pptx" => ("application/vnd.openxmlformats-officedocument.presentationml.presentation", MediaType::Document),
        "zip" => ("application/zip", MediaType::Document),
        "rar" => ("application/x-rar-compressed", MediaType::Document),
        "txt" => ("text/plain", MediaType::Document),
        _ => ("application/octet-stream", MediaType::Document),
    };

    // 4. Get client
    let client_opt = {
        state.client.lock().unwrap().clone()
    };

    if let Some(client) = client_opt {
        // 5. Upload media to WhatsApp servers
        println!("Uploading {} bytes to WhatsApp servers...", file_bytes.len());

        let upload_result = client.upload(file_bytes, media_type.clone())
            .await
            .map_err(|e| format!("Failed to upload media: {}", e))?;

        println!("Upload success! URL: {:?}", upload_result.url);

        // 6. Build message based on media type
        let jid_parsed = jid.parse::<Jid>().map_err(|e| format!("Invalid JID: {}", e))?;
        let mimetype_str: String = mimetype.to_string();

        let message: wa::Message = match media_type {
            MediaType::Image => {
                wa::Message {
                    image_message: Some(Box::new(ImageMessage {
                        url: Some(upload_result.url.clone()),
                        direct_path: Some(upload_result.direct_path.clone()),
                        media_key: Some(upload_result.media_key.clone()),
                        file_sha256: Some(upload_result.file_sha256.clone()),
                        file_enc_sha256: Some(upload_result.file_enc_sha256.clone()),
                        file_length: Some(upload_result.file_length as u64),
                        mimetype: Some(mimetype_str.clone()),
                        caption: caption.clone(),
                        ..Default::default()
                    })),
                    ..Default::default()
                }
            },
            MediaType::Video => {
                wa::Message {
                    video_message: Some(Box::new(VideoMessage {
                        url: Some(upload_result.url.clone()),
                        direct_path: Some(upload_result.direct_path.clone()),
                        media_key: Some(upload_result.media_key.clone()),
                        file_sha256: Some(upload_result.file_sha256.clone()),
                        file_enc_sha256: Some(upload_result.file_enc_sha256.clone()),
                        file_length: Some(upload_result.file_length as u64),
                        mimetype: Some(mimetype_str.clone()),
                        caption: caption.clone(),
                        ..Default::default()
                    })),
                    ..Default::default()
                }
            },
            MediaType::Audio => {
                wa::Message {
                    audio_message: Some(Box::new(AudioMessage {
                        url: Some(upload_result.url.clone()),
                        direct_path: Some(upload_result.direct_path.clone()),
                        media_key: Some(upload_result.media_key.clone()),
                        file_sha256: Some(upload_result.file_sha256.clone()),
                        file_enc_sha256: Some(upload_result.file_enc_sha256.clone()),
                        file_length: Some(upload_result.file_length as u64),
                        mimetype: Some(mimetype_str.clone()),
                        ..Default::default()
                    })),
                    ..Default::default()
                }
            },
            MediaType::Document | _ => {
                wa::Message {
                    document_message: Some(Box::new(DocumentMessage {
                        url: Some(upload_result.url.clone()),
                        direct_path: Some(upload_result.direct_path.clone()),
                        media_key: Some(upload_result.media_key.clone()),
                        file_sha256: Some(upload_result.file_sha256.clone()),
                        file_enc_sha256: Some(upload_result.file_enc_sha256.clone()),
                        file_length: Some(upload_result.file_length as u64),
                        mimetype: Some(mimetype_str.clone()),
                        file_name: Some(filename.clone()),
                        caption: caption.clone(),
                        ..Default::default()
                    })),
                    ..Default::default()
                }
            },
        };

        // 7. Send the message
        match client.send_message(jid_parsed, message).await {
            Ok(_) => {
                let timestamp = chrono::Utc::now().timestamp() as u64;
                let time_str = chrono::Local::now().format("%H:%M").to_string();

                // Update local chat state
                let mut chats_map = state.chats.lock().unwrap();
                let entry = chats_map.entry(jid.clone()).or_insert(ChatData {
                    id: jid.clone(),
                    name: jid.clone(),
                    last_message: "".to_string(),
                    time: "".to_string(),
                    unread_count: 0,
                    messages: Vec::new(),
                    timestamp: 0,
                    is_group: jid.contains("@g.us"),
                });

                let display_text = match media_type {
                    MediaType::Image => format!("📷 {}", caption.as_deref().unwrap_or("Foto")),
                    MediaType::Video => format!("🎥 {}", caption.as_deref().unwrap_or("Video")),
                    MediaType::Audio => "🎵 Audio".to_string(),
                    _ => format!("📄 {}", filename),
                };

                // Generate thumbnail/preview untuk media yang dikirim
                let media_url_preview = match media_type {
                    MediaType::Image | MediaType::Video => {
                        // Baca file lagi untuk generate base64 preview
                        if let Ok(bytes) = fs::read(&path) {
                            Some(format!(
                                "data:{};base64,{}",
                                mimetype_str,
                                base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes)
                            ))
                        } else {
                            None
                        }
                    },
                    _ => None,
                };

                entry.last_message = display_text.clone();
                entry.time = time_str.clone();
                entry.timestamp = timestamp;
                entry.messages.push(ChatMessage {
                    id: format!("sent-{}", timestamp),
                    text: display_text,
                    is_me: true,
                    time: time_str,
                    timestamp,
                    is_read: true,
                    media_type: Some(match media_type {
                        MediaType::Image => "image",
                        MediaType::Video => "video",
                        MediaType::Audio => "audio",
                        _ => "document",
                    }.to_string()),
                    media_url: media_url_preview,
                    media_path: Some(file_path),
                    media_info: None,
                    link_preview: None,
                    sender_name: None,
                    sender_jid: None,
                });

                println!("Media sent successfully!");
                Ok("sent".to_string())
            },
            Err(e) => Err(format!("Failed to send media: {}", e))
        }
    } else {
        Err("Client not connected".to_string())
    }
}

#[tauri::command]
pub async fn download_media(
    state: State<'_, WhatsappState>,
    message_id: String,
    media_info: MediaInfo
) -> Result<String, String> {
    println!("Downloading media for message: {}", message_id);

    let client_opt = {
        state.client.lock().unwrap().clone()
    };

    if let Some(_client) = client_opt {
        // Buat folder untuk menyimpan media
        let media_dir = dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("omni-channel")
            .join("media");

        if let Err(e) = fs::create_dir_all(&media_dir) {
            return Err(format!("Failed to create media directory: {}", e));
        }

        // Tentukan ekstensi file berdasarkan mimetype
        let extension = match media_info.mimetype.as_deref() {
            Some("image/jpeg") => "jpg",
            Some("image/png") => "png",
            Some("image/webp") => "webp",
            Some("video/mp4") => "mp4",
            Some("audio/ogg") => "ogg",
            Some("audio/mpeg") => "mp3",
            _ => "bin",
        };

        let filename = format!("{}.{}", message_id, extension);
        let file_path = media_dir.join(&filename);

        // Jika file sudah ada, langsung return path-nya
        if file_path.exists() {
            let base64_data = match fs::read(&file_path) {
                Ok(bytes) => {
                    let mime = media_info.mimetype.as_deref().unwrap_or("image/jpeg");
                    format!("data:{};base64,{}", mime, base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes))
                },
                Err(e) => return Err(format!("Failed to read cached file: {}", e))
            };
            return Ok(base64_data);
        }

        // Download media dari WhatsApp
        if let (Some(url), Some(media_key), Some(_file_enc_sha256)) =
            (media_info.url.as_ref(), media_info.media_key.as_ref(), media_info.file_enc_sha256.as_ref())
        {
            println!("Downloading from URL: {}", url);

            // Download encrypted media
            match reqwest::get(url).await {
                Ok(response) => {
                    match response.bytes().await {
                        Ok(encrypted_bytes) => {
                            println!("Downloaded {} bytes, decrypting...", encrypted_bytes.len());

                            // Decrypt media menggunakan media_key
                            match decrypt_media(&encrypted_bytes, media_key, "image") {
                                Ok(decrypted_bytes) => {
                                    // Simpan ke file
                                    match fs::File::create(&file_path) {
                                        Ok(mut file) => {
                                            if let Err(e) = file.write_all(&decrypted_bytes) {
                                                return Err(format!("Failed to write file: {}", e));
                                            }
                                            println!("Saved to: {:?}", file_path);

                                            // Return as base64 data URL
                                            let mime = media_info.mimetype.as_deref().unwrap_or("image/jpeg");
                                            let base64_data = format!(
                                                "data:{};base64,{}",
                                                mime,
                                                base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &decrypted_bytes)
                                            );
                                            Ok(base64_data)
                                        },
                                        Err(e) => Err(format!("Failed to create file: {}", e))
                                    }
                                },
                                Err(e) => Err(format!("Failed to decrypt: {}", e))
                            }
                        },
                        Err(e) => Err(format!("Failed to read response: {}", e))
                    }
                },
                Err(e) => Err(format!("Failed to download: {}", e))
            }
        } else {
            Err("Missing media info (url, media_key, or file_enc_sha256)".to_string())
        }
    } else {
        Err("Client not connected".to_string())
    }
}

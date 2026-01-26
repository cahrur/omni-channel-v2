use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::process::Child;
use std::sync::Mutex;

// MediaInfo is now a base64-encoded protobuf string from Go
// Kept for backwards compatibility but not used for new messages
#[allow(dead_code)]
#[derive(Clone, Serialize, Deserialize)]
pub struct MediaInfo {
    pub url: Option<String>,
    pub direct_path: Option<String>,
    pub media_key: Option<Vec<u8>>,
    pub file_sha256: Option<Vec<u8>>,
    pub file_enc_sha256: Option<Vec<u8>>,
    pub file_length: Option<u64>,
    pub mimetype: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub id: String,
    pub text: String,
    #[serde(rename = "isMe")]
    pub is_me: bool,
    pub time: String,
    pub timestamp: u64,
    #[serde(rename = "isRead")]
    pub is_read: bool,
    #[serde(rename = "mediaType")]
    pub media_type: Option<String>,
    #[serde(rename = "mediaUrl")]
    pub media_url: Option<String>,
    #[serde(rename = "mediaPath")]
    pub media_path: Option<String>,
    #[serde(rename = "mediaInfo")]
    pub media_info: Option<String>, // Now base64-encoded protobuf string from Go
    #[serde(rename = "linkPreview")]
    pub link_preview: Option<serde_json::Value>, 
    #[serde(rename = "senderName")]
    pub sender_name: Option<String>,  
    #[serde(rename = "senderJid")]
    pub sender_jid: Option<String>,   
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Contact {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ChatData {
    pub id: String,
    pub name: String,
    #[serde(rename = "lastMessage")]
    pub last_message: String,
    pub time: String,
    #[serde(rename = "unreadCount")]
    pub unread_count: u32,
    #[serde(default)]
    pub messages: Vec<ChatMessage>,
    pub timestamp: u64,
    #[serde(rename = "isGroup")]
    pub is_group: bool,
}

pub struct AppState {
    #[allow(dead_code)]
    pub go_backend: Arc<Mutex<Option<Child>>>,
}

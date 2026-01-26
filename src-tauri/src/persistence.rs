use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use crate::models::ChatData;

pub fn get_chats_file_path() -> Option<PathBuf> {
    dirs::data_local_dir().map(|d| d.join("omni-channel").join("chats.json"))
}

pub fn save_chats_to_disk(chats: &HashMap<String, ChatData>) {
    // Spawn a thread to save to disk to avoid blocking the async runtime
    let chats_clone = chats.clone();
    std::thread::spawn(move || {
        if let Some(path) = get_chats_file_path() {
             if let Some(parent) = path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Ok(file) = fs::File::create(&path) {
                let _ = serde_json::to_writer(file, &chats_clone);
                 // println!(">>> Saved {} chats to disk at {:?}", chats_clone.len(), path);
            }
        }
    });
}

pub fn load_chats_from_disk() -> HashMap<String, ChatData> {
    if let Some(path) = get_chats_file_path() {
        if path.exists() {
            if let Ok(file) = fs::File::open(&path) {
                if let Ok(chats) = serde_json::from_reader::<_, HashMap<String, ChatData>>(file) {
                    println!(">>> Loaded {} chats from disk at {:?}", chats.len(), path);
                    return chats;
                }
            }
        }
    }
    HashMap::new()
}

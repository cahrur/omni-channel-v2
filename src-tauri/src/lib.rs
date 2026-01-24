use serde_json::json;

#[tauri::command]
async fn send_login_code(phone: String) -> Result<String, String> {
    println!("Sending login code to {}", phone);
    
    // In a real app, generate a random code and store it in a DB/Redis with expiration.
    // Here we use a fixed code "123456" for demonstration.
    let code = "123456"; 

    let client = reqwest::Client::new();
    let res = client.post("http://localhost:3001/send-otp")
        .json(&json!({
            "phone": phone,
            "code": code
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if res.status().is_success() {
        Ok("Code sent via WhatsApp".to_string())
    } else {
        Err(format!("Sidecar error: {}", res.status()))
    }
}

#[tauri::command]
fn verify_login_code(phone: String, code: String) -> Result<bool, String> {
    println!("Verifying code {} for {}", code, phone);
    // Mock verification
    if code == "123456" {
        Ok(true)
    } else {
        Ok(false)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .invoke_handler(tauri::generate_handler![send_login_code, verify_login_code])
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

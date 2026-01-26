package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gorilla/mux"
	"github.com/gorilla/websocket"
	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	"go.mau.fi/whatsmeow/types/events"
	waLog "go.mau.fi/whatsmeow/util/log"
	_ "modernc.org/sqlite"
)

// Global state
var (
	client      *whatsmeow.Client
	dbContainer *sqlstore.Container
	wsClients   = make(map[*websocket.Conn]bool)
	wsMutex     sync.RWMutex
	chatStore   = NewChatStore()
	upgrader    = websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}
	lastQRCode  string // Cache last QR code for late-connecting clients
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8765"
	}

	// Setup router
	r := mux.NewRouter()
	r.HandleFunc("/ws", handleWebSocket)
	r.HandleFunc("/api/session/init", handleInitSession).Methods("POST")
	r.HandleFunc("/api/session/status", handleSessionStatus).Methods("GET")
	r.HandleFunc("/api/session/logout", handleLogout).Methods("POST")
	r.HandleFunc("/api/chats", handleGetChats).Methods("GET")
	r.HandleFunc("/api/messages/{jid}", handleGetMessages).Methods("GET")
	r.HandleFunc("/api/messages/send", handleSendMessage).Methods("POST")
	r.HandleFunc("/api/media/send", handleSendMedia).Methods("POST")
	r.HandleFunc("/api/media/download", handleDownloadMedia).Methods("POST")
	r.HandleFunc("/api/contacts", handleGetContacts).Methods("GET")

	// CORS middleware
	r.Use(corsMiddleware)

	// Graceful shutdown
	go func() {
		c := make(chan os.Signal, 1)
		signal.Notify(c, os.Interrupt, syscall.SIGTERM)
		<-c
		log.Println("Shutting down...")
		if client != nil {
			client.Disconnect()
		}
		os.Exit(0)
	}()

	log.Printf("WhatsMeow Bridge running on http://localhost:%s", port)
	log.Fatal(http.ListenAndServe(":"+port, r))
}

func corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// ==================== WebSocket ====================

func handleWebSocket(w http.ResponseWriter, r *http.Request) {
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("WebSocket upgrade error: %v", err)
		return
	}
	wsMutex.Lock()
	wsClients[conn] = true
	// Send cached QR code to newly connected client if available
	if lastQRCode != "" {
		msg := map[string]interface{}{"event": "qr_code", "data": map[string]string{"code": lastQRCode}}
		msgBytes, _ := json.Marshal(msg)
		conn.WriteMessage(websocket.TextMessage, msgBytes)
		log.Println("Sent cached QR code to new WebSocket client")
	}
	wsMutex.Unlock()

	defer func() {
		wsMutex.Lock()
		delete(wsClients, conn)
		wsMutex.Unlock()
		conn.Close()
	}()

	// Keep connection alive
	for {
		_, _, err := conn.ReadMessage()
		if err != nil {
			break
		}
	}
}

func broadcast(event string, data interface{}) {
	msg := map[string]interface{}{"event": event, "data": data}
	msgBytes, _ := json.Marshal(msg)

	wsMutex.Lock()
	defer wsMutex.Unlock()
	for conn := range wsClients {
		if err := conn.WriteMessage(websocket.TextMessage, msgBytes); err != nil {
			log.Printf("Error broadcasting to client: %v", err)
		}
	}
}

// ==================== Session Handlers ====================

func handleInitSession(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	// Only return connected if we have a valid, connected session
	if client != nil && client.IsConnected() && client.Store.ID != nil {
		json.NewEncoder(w).Encode(map[string]string{"status": "connected"})
		return
	}

	// Initialize database with WAL mode and busy timeout for better concurrency
	dbPath := getDataPath("whatsmeow.db")
	dsn := fmt.Sprintf("file:%s?_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=busy_timeout(30000)&_pragma=synchronous(NORMAL)", dbPath)
	if dbContainer == nil {
		container, err := sqlstore.New(context.Background(), "sqlite", dsn,
			waLog.Stdout("DB", "WARN", true))
		if err != nil {
			w.WriteHeader(500)
			json.NewEncoder(w).Encode(map[string]string{"status": "error", "error": err.Error()})
			return
		}
		dbContainer = container
	}

	device, err := dbContainer.GetFirstDevice(context.Background())
	if err != nil {
		w.WriteHeader(500)
		json.NewEncoder(w).Encode(map[string]string{"status": "error", "error": err.Error()})
		return
	}

	// Create new client if needed
	if client == nil {
		client = whatsmeow.NewClient(device, waLog.Stdout("Client", "INFO", true))
		client.AddEventHandler(eventHandler)
	}

	if client.Store.ID == nil {
		// Need QR login - no stored session
		qrChan, _ := client.GetQRChannel(context.Background())
		go func() {
			for evt := range qrChan {
				if evt.Event == "code" {
					log.Printf("QR Code generated")
					lastQRCode = evt.Code // Cache for late-connecting clients
					broadcast("qr_code", map[string]string{"code": evt.Code})
				} else if evt.Event == "success" {
					log.Println("QR scan successful!")
					lastQRCode = "" // Clear cache after successful login
				}
			}
		}()
		if err := client.Connect(); err != nil {
			w.WriteHeader(500)
			json.NewEncoder(w).Encode(map[string]string{"status": "error", "error": err.Error()})
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"status": "qr_pending"})
	} else {
		// Have stored session - try to connect and verify
		log.Println("Found stored session, attempting to connect...")
		if err := client.Connect(); err != nil {
			// Connection failed - session might be invalid
			log.Printf("Connect failed: %v - cleaning up session", err)
			client.Store.Delete(context.Background())
			client = nil
			// Re-init to get new QR
			json.NewEncoder(w).Encode(map[string]string{"status": "qr_pending"})
			return
		}

		// Wait briefly to see if we get logged out event
		// WhatsApp will send 401 quickly if session is invalid
		time.Sleep(2 * time.Second)

		// Check if still connected and authenticated
		if client != nil && client.IsConnected() && client.Store.ID != nil {
			json.NewEncoder(w).Encode(map[string]string{"status": "connected"})
		} else {
			// Session was invalidated during connect
			log.Println("Session invalidated - needs new QR")
			json.NewEncoder(w).Encode(map[string]string{"status": "qr_pending"})
		}
	}
}

func handleSessionStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	status := "disconnected"
	if client != nil && client.IsConnected() && client.Store.ID != nil {
		// Fully connected and authenticated
		status = "connected"
	} else if client != nil && client.Store.ID == nil {
		// Client exists but needs QR login
		status = "qr_pending"
	}
	json.NewEncoder(w).Encode(map[string]string{"status": status})
}

func handleLogout(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if client != nil {
		client.Logout(context.Background())
		client.Disconnect()
		client = nil
	}
	chatStore.Clear()
	broadcast("session_status", map[string]string{"status": "disconnected"})
	json.NewEncoder(w).Encode(map[string]bool{"success": true})
}

// syncContactNames fetches contact names from WhatsApp store and updates chat names
func syncContactNames() {
	if client == nil || client.Store == nil {
		return
	}

	contacts, err := client.Store.Contacts.GetAllContacts(context.Background())
	if err != nil {
		log.Printf("Failed to get contacts: %v", err)
		return
	}

	if len(contacts) == 0 {
		return
	}

	contactMap := make(map[string]string)
	for jid, info := range contacts {
		name := ""
		if info.PushName != "" {
			name = info.PushName
		} else if info.FullName != "" {
			name = info.FullName
		} else if info.FirstName != "" {
			name = info.FirstName
		}
		if name != "" {
			contactMap[jid.String()] = name
		}
	}

	if len(contactMap) > 0 {
		chatStore.UpdateContactNames(contactMap)
		log.Printf("Synced %d contact names", len(contactMap))
		broadcast("chats_update", chatStore.GetAllChats())
	}
}

// ==================== Event Handler ====================

func eventHandler(evt interface{}) {
	switch v := evt.(type) {
	case *events.Connected:
		log.Println("Connected to WhatsApp")
		broadcast("session_status", map[string]string{"status": "connected"})

		// Fetch contacts from client store and update chat names
		go syncContactNames()

	case *events.Disconnected:
		log.Println("Disconnected from WhatsApp")
		broadcast("session_status", map[string]string{"status": "disconnected"})

	case *events.LoggedOut:
		log.Println("Logged out from WhatsApp - cleaning up session")
		// Delete device from database to force fresh QR on next login
		if client != nil && client.Store.ID != nil {
			err := client.Store.Delete(context.Background())
			if err != nil {
				log.Printf("Error deleting device: %v", err)
			}
		}
		client = nil
		chatStore.Clear()
		broadcast("session_status", map[string]string{"status": "logged_out"})

	case *events.Message:
		handleIncomingMessage(v)

	case *events.HistorySync:
		handleHistorySync(v)
	}
}

func handleIncomingMessage(msg *events.Message) {
	jid := msg.Info.Chat.String()
	text := extractMessageText(msg.Message)
	mediaType := getMediaType(msg.Message)
	mediaUrl := getThumbnailBase64(msg.Message)

	chatMsg := ChatMessage{
		ID:        msg.Info.ID,
		Text:      text,
		IsMe:      msg.Info.IsFromMe,
		Time:      msg.Info.Timestamp.Format("15:04"),
		Timestamp: uint64(msg.Info.Timestamp.Unix()),
		IsRead:    msg.Info.IsFromMe,
		MediaType: mediaType,
		MediaURL:  mediaUrl,
		MediaInfo: EncodeMediaInfo(msg.Message),
	}

	chatStore.AddMessage(jid, chatMsg, msg.Info)
	scheduleChatsUpdate() // Debounce chat list updates
	broadcast("new_message", map[string]interface{}{"jid": jid, "message": chatMsg})
}

// Rate limiting for chat updates
var (
	updateMutex sync.Mutex
	updateTimer *time.Timer
)

func scheduleChatsUpdate() {
	updateMutex.Lock()
	defer updateMutex.Unlock()

	if updateTimer != nil {
		return // Update already scheduled
	}

	updateTimer = time.AfterFunc(2*time.Second, func() {
		updateMutex.Lock()
		updateTimer = nil
		updateMutex.Unlock()

		log.Println("Running scheduled updates...")
		syncContactNames()
		broadcast("chats_update", chatStore.GetAllChats())
	})
}

func handleHistorySync(evt *events.HistorySync) {
	log.Printf("History sync: %d conversations", len(evt.Data.Conversations))

	for _, conv := range evt.Data.Conversations {
		jidStr := conv.GetID()
		jid, _ := types.ParseJID(jidStr)

		// If it's a LID, try to resolve via Contacts
		if jid.Server == "lid" {
			// Try to find contact info which might link to Phone JID
			if info, err := client.Store.Contacts.GetContact(context.Background(), jid); err == nil && info.Found {
				// If contact found, prefer using its name instead of empty name
				if conv.GetName() == "" {
					if info.FullName != "" {
						conv.Name = &info.FullName
					} else if info.PushName != "" {
						conv.Name = &info.PushName
					}
				}
			}
		}

		name := conv.GetName()

		// LID Resolution Strategy: Try to find ANY name (PushName) from messages
		// LID Resolution: Sniff PushName/PhoneJID
		if (jid.Server == "lid" || jid.Server == "lid.whatsapp.net") && name == "" {
			for _, historyMsg := range conv.GetMessages() {
				webMsg := historyMsg.GetMessage()
				if webMsg != nil {
					// 1. Try to get PushName
					if pn := webMsg.GetPushName(); pn != "" && name == "" {
						name = pn
					}
					// 2. Try to get Phone Number from Participant
					// (Code to check participant if available)
					if webMsg.GetKey() != nil {
						if p := webMsg.GetKey().GetParticipant(); p != "" {
							if pj, err := types.ParseJID(p); err == nil && pj.Server == "s.whatsapp.net" {
								name = pj.User
								break
							}
						}
					}
				}
			}
			// 3. Last check: Try Store again (maybe library populated PushName in the meantime)
			if name == "" {
				if info, err := client.Store.Contacts.GetContact(context.Background(), jid); err == nil && info.Found {
					if info.PushName != "" {
						name = info.PushName
					} else if info.FullName != "" {
						name = info.FullName
					}
				}
			}

			// Fallback if sniffing and store failed
			if name == "" {
				// Use last 4 digits of LID to make it unique at least
				suffix := jid.User
				if len(suffix) > 4 {
					suffix = suffix[len(suffix)-4:]
				}
				name = "WA User (" + suffix + ")"
			}
		}

		for _, historyMsg := range conv.GetMessages() {
			webMsg := historyMsg.GetMessage()
			if webMsg == nil || webMsg.GetMessage() == nil {
				continue
			}

			text := extractMessageText(webMsg.GetMessage())
			isMe := webMsg.GetKey().GetFromMe()
			ts := webMsg.GetMessageTimestamp()
			mediaType := getMediaType(webMsg.GetMessage())
			mediaUrl := getThumbnailBase64(webMsg.GetMessage())

			chatMsg := ChatMessage{
				ID:        webMsg.GetKey().GetID(),
				Text:      text,
				IsMe:      isMe,
				Timestamp: ts,
				IsRead:    true,
				MediaType: mediaType,
				MediaURL:  mediaUrl,
				MediaInfo: EncodeMediaInfo(webMsg.GetMessage()),
			}
			chatStore.AddHistoryMessage(jid.String(), name, chatMsg)
		}
	}

	// Schedule update instead of broadcasting immediately
	scheduleChatsUpdate()
}

// ==================== Chat/Message Handlers ====================

func handleGetChats(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(chatStore.GetAllChats())
}

func handleGetMessages(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	jid := mux.Vars(r)["jid"]
	json.NewEncoder(w).Encode(chatStore.GetMessages(jid))
}

func handleGetContacts(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(chatStore.GetContacts())
}

func handleSendMessage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	var req struct {
		JID  string `json:"jid"`
		Text string `json:"text"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		w.WriteHeader(400)
		json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
		return
	}

	if client == nil || !client.IsConnected() {
		w.WriteHeader(503)
		json.NewEncoder(w).Encode(map[string]string{"error": "Not connected"})
		return
	}

	jid, err := parseJID(req.JID)
	if err != nil {
		w.WriteHeader(400)
		json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
		return
	}

	// Retry up to 3 times for signal session errors
	var resp whatsmeow.SendResponse
	var lastErr error
	for i := 0; i < 3; i++ {
		resp, lastErr = client.SendMessage(context.Background(), jid, buildTextMessage(req.Text))
		if lastErr == nil {
			break
		}
		// If it's a signal session error, wait and retry
		if strings.Contains(lastErr.Error(), "no signal session") {
			log.Printf("Signal session not ready, retrying in 1s... (attempt %d/3)", i+1)
			time.Sleep(time.Second)
			continue
		}
		break
	}

	if lastErr != nil {
		log.Printf("Failed to send message: %v", lastErr)
		w.WriteHeader(500)
		json.NewEncoder(w).Encode(map[string]string{"error": lastErr.Error()})
		return
	}

	// Add sent message to local store so it appears in chat
	now := time.Now()
	sentMsg := ChatMessage{
		ID:        resp.ID,
		Text:      req.Text,
		IsMe:      true,
		Time:      now.Format("15:04"),
		Timestamp: uint64(now.Unix()),
		IsRead:    true,
	}
	chatStore.AddHistoryMessage(req.JID, "", sentMsg)
	log.Printf("Message sent successfully: %s", resp.ID)

	json.NewEncoder(w).Encode(map[string]interface{}{
		"success":   true,
		"messageId": resp.ID,
	})
}

func handleSendMedia(w http.ResponseWriter, r *http.Request) {
	// TODO: Implement media upload
	http.Error(w, "Not implemented yet", 501)
}

func handleDownloadMedia(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	var req struct {
		MessageID string `json:"messageId"`
		MediaInfo string `json:"mediaInfo"` // Base64-encoded protobuf
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		w.WriteHeader(400)
		json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
		return
	}

	if client == nil || !client.IsConnected() {
		w.WriteHeader(503)
		json.NewEncoder(w).Encode(map[string]string{"error": "Not connected"})
		return
	}

	if req.MediaInfo == "" {
		w.WriteHeader(400)
		json.NewEncoder(w).Encode(map[string]string{"error": "No media info provided"})
		return
	}

	// Decode the base64-encoded protobuf
	msg, err := DecodeMediaInfo(req.MediaInfo)
	if err != nil {
		w.WriteHeader(400)
		json.NewEncoder(w).Encode(map[string]string{"error": "Invalid media info: " + err.Error()})
		return
	}
	if msg == nil {
		w.WriteHeader(400)
		json.NewEncoder(w).Encode(map[string]string{"error": "Empty media info"})
		return
	}

	// Identify media type and downloadable content
	var downloadable whatsmeow.DownloadableMessage
	var mimeType string

	if msg.ImageMessage != nil {
		downloadable = msg.ImageMessage
		mimeType = "image/jpeg"
		if msg.ImageMessage.Mimetype != nil {
			mimeType = *msg.ImageMessage.Mimetype
		}
	} else if msg.VideoMessage != nil {
		downloadable = msg.VideoMessage
		mimeType = "video/mp4"
		if msg.VideoMessage.Mimetype != nil {
			mimeType = *msg.VideoMessage.Mimetype
		}
	} else if msg.AudioMessage != nil {
		downloadable = msg.AudioMessage
		mimeType = "audio/ogg"
		if msg.AudioMessage.Mimetype != nil {
			mimeType = *msg.AudioMessage.Mimetype
		}
	} else if msg.DocumentMessage != nil {
		downloadable = msg.DocumentMessage
		mimeType = "application/octet-stream"
		if msg.DocumentMessage.Mimetype != nil {
			mimeType = *msg.DocumentMessage.Mimetype
		}
	} else if msg.StickerMessage != nil {
		downloadable = msg.StickerMessage
		mimeType = "image/webp"
		if msg.StickerMessage.Mimetype != nil {
			mimeType = *msg.StickerMessage.Mimetype
		}
	} else {
		w.WriteHeader(400)
		json.NewEncoder(w).Encode(map[string]string{"error": "Unsupported media type"})
		return
	}

	// Retry download up to 3 times
	var data []byte
	var downloadErr error
	for i := 0; i < 3; i++ {
		data, downloadErr = client.Download(context.Background(), downloadable)
		if downloadErr == nil {
			break
		}
		log.Printf("Download failed (attempt %d/3): %v", i+1, downloadErr)
		time.Sleep(time.Second)
	}

	if downloadErr != nil {
		log.Printf("Failed to download media after retries: %v", downloadErr)
		w.WriteHeader(500)
		json.NewEncoder(w).Encode(map[string]string{"error": downloadErr.Error()})
		return
	}

	// Return as base64 data URL
	base64Data := base64.StdEncoding.EncodeToString(data)
	dataURL := fmt.Sprintf("data:%s;base64,%s", mimeType, base64Data)

	json.NewEncoder(w).Encode(dataURL)
}

// ==================== Utility Functions ====================

func getDataPath(filename string) string {
	dir := os.Getenv("APPDATA")
	if dir == "" {
		dir = "."
	}
	path := fmt.Sprintf("%s/omni-channel/%s", dir, filename)
	os.MkdirAll(fmt.Sprintf("%s/omni-channel", dir), 0755)
	return path
}

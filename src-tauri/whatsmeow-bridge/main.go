package main

import (
	"context"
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

	wsMutex.RLock()
	defer wsMutex.RUnlock()
	for conn := range wsClients {
		conn.WriteMessage(websocket.TextMessage, msgBytes)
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

	client = whatsmeow.NewClient(device, waLog.Stdout("Client", "INFO", true))
	client.AddEventHandler(eventHandler)

	if client.Store.ID == nil {
		// Need QR login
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
		// Already logged in
		if err := client.Connect(); err != nil {
			w.WriteHeader(500)
			json.NewEncoder(w).Encode(map[string]string{"status": "error", "error": err.Error()})
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"status": "connected"})
	}
}

func handleSessionStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	status := "disconnected"
	if client != nil && client.IsConnected() {
		status = "connected"
	} else if client != nil && client.Store.ID == nil {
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

// ==================== Event Handler ====================

func eventHandler(evt interface{}) {
	switch v := evt.(type) {
	case *events.Connected:
		log.Println("Connected to WhatsApp")
		broadcast("session_status", map[string]string{"status": "connected"})

		// Fetch contacts from client store and update chat names
		go func() {
			if client != nil && client.Store != nil {
				contacts, err := client.Store.Contacts.GetAllContacts(context.Background())
				if err == nil && len(contacts) > 0 {
					contactMap := make(map[string]string)
					for jid, info := range contacts {
						if info.PushName != "" {
							contactMap[jid.String()] = info.PushName
						} else if info.FullName != "" {
							contactMap[jid.String()] = info.FullName
						} else if info.FirstName != "" {
							contactMap[jid.String()] = info.FirstName
						}
					}
					chatStore.UpdateContactNames(contactMap)
					log.Printf("Updated %d contact names", len(contactMap))
					broadcast("chats_update", chatStore.GetAllChats())
				}
			}
		}()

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

	chatMsg := ChatMessage{
		ID:        msg.Info.ID,
		Text:      text,
		IsMe:      msg.Info.IsFromMe,
		Time:      msg.Info.Timestamp.Format("15:04"),
		Timestamp: uint64(msg.Info.Timestamp.Unix()),
		IsRead:    msg.Info.IsFromMe,
	}

	chatStore.AddMessage(jid, chatMsg, msg.Info)
	broadcast("chats_update", chatStore.GetAllChats())
	broadcast("new_message", map[string]interface{}{"jid": jid, "message": chatMsg})
}

func handleHistorySync(evt *events.HistorySync) {
	log.Printf("History sync: %d conversations", len(evt.Data.Conversations))

	for _, conv := range evt.Data.Conversations {
		jid := conv.GetID()
		name := conv.GetName()

		for _, historyMsg := range conv.GetMessages() {
			webMsg := historyMsg.GetMessage()
			if webMsg == nil || webMsg.GetMessage() == nil {
				continue
			}

			text := extractMessageText(webMsg.GetMessage())
			isMe := webMsg.GetKey().GetFromMe()
			ts := webMsg.GetMessageTimestamp()

			chatMsg := ChatMessage{
				ID:        webMsg.GetKey().GetID(),
				Text:      text,
				IsMe:      isMe,
				Timestamp: ts,
				IsRead:    true,
			}
			chatStore.AddHistoryMessage(jid, name, chatMsg)
		}
	}
	broadcast("chats_update", chatStore.GetAllChats())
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
	// TODO: Implement media download
	http.Error(w, "Not implemented yet", 501)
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

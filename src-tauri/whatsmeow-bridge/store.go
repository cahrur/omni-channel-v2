package main

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"google.golang.org/protobuf/proto"
)

// Data structures matching frontend expectations
type ChatMessage struct {
	ID         string `json:"id"`
	Text       string `json:"text"`
	IsMe       bool   `json:"isMe"`
	Time       string `json:"time"`
	Timestamp  uint64 `json:"timestamp"`
	IsRead     bool   `json:"isRead"`
	MediaType  string `json:"mediaType,omitempty"`
	MediaURL   string `json:"mediaUrl,omitempty"`
	MediaPath  string `json:"mediaPath,omitempty"`
	SenderName string `json:"senderName,omitempty"`
	SenderJID  string `json:"senderJid,omitempty"`
	MediaInfo  string `json:"mediaInfo,omitempty"` // Base64-encoded protobuf for download
}

// EncodeMediaInfo converts a protobuf Message to base64 string for JSON transport
func EncodeMediaInfo(msg *waE2E.Message) string {
	if msg == nil {
		return ""
	}
	data, err := proto.Marshal(msg)
	if err != nil {
		return ""
	}
	return base64.StdEncoding.EncodeToString(data)
}

// DecodeMediaInfo converts base64 string back to protobuf Message
func DecodeMediaInfo(encoded string) (*waE2E.Message, error) {
	if encoded == "" {
		return nil, nil
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, err
	}
	msg := &waE2E.Message{}
	err = proto.Unmarshal(data, msg)
	if err != nil {
		return nil, err
	}
	return msg, nil
}

type ChatData struct {
	ID          string        `json:"id"`
	Name        string        `json:"name"`
	LastMessage string        `json:"lastMessage"`
	Time        string        `json:"time"`
	UnreadCount int           `json:"unreadCount"`
	Messages    []ChatMessage `json:"messages"`
	Timestamp   uint64        `json:"timestamp"`
	IsGroup     bool          `json:"isGroup"`
}

type Contact struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ChatStore manages chat data with thread-safe access
type ChatStore struct {
	mu           sync.RWMutex
	chats        map[string]*ChatData
	groupNames   map[string]string
	contactNames map[string]string
}

func NewChatStore() *ChatStore {
	cs := &ChatStore{
		chats:        make(map[string]*ChatData),
		groupNames:   make(map[string]string),
		contactNames: make(map[string]string),
	}
	cs.loadFromDisk()
	return cs
}

func (cs *ChatStore) GetAllChats() []ChatData {
	cs.mu.RLock()
	defer cs.mu.RUnlock()

	result := make([]ChatData, 0, len(cs.chats))
	for _, chat := range cs.chats {
		// Filter out status broadcast
		if strings.Contains(chat.ID, "status@broadcast") || strings.Contains(chat.ID, "status@") {
			continue
		}

		// Create summary (shallow copy) and clear messages to reduce payload size
		summary := *chat
		summary.Messages = nil
		result = append(result, summary)
	}
	// Sort by timestamp descending
	sort.Slice(result, func(i, j int) bool {
		return result[i].Timestamp > result[j].Timestamp
	})
	return result
}

func (cs *ChatStore) GetMessages(jid string) []ChatMessage {
	cs.mu.RLock()
	defer cs.mu.RUnlock()

	if chat, ok := cs.chats[jid]; ok {
		return chat.Messages
	}
	return []ChatMessage{}
}

func (cs *ChatStore) GetContacts() []Contact {
	cs.mu.RLock()
	defer cs.mu.RUnlock()

	contacts := make([]Contact, 0, len(cs.contactNames))
	for id, name := range cs.contactNames {
		contacts = append(contacts, Contact{ID: id, Name: name})
	}
	sort.Slice(contacts, func(i, j int) bool {
		return contacts[i].Name < contacts[j].Name
	})
	return contacts
}

func (cs *ChatStore) AddMessage(jid string, msg ChatMessage, info types.MessageInfo) {
	cs.mu.Lock()
	defer cs.mu.Unlock()

	isGroup := info.Chat.Server == "g.us"

	chat, exists := cs.chats[jid]
	if !exists {
		name := cs.resolveName(jid, isGroup)
		chat = &ChatData{
			ID:       jid,
			Name:     name,
			IsGroup:  isGroup,
			Messages: []ChatMessage{},
		}
		cs.chats[jid] = chat
	}

	// Add sender info for group messages
	if isGroup && !msg.IsMe {
		senderJID := info.Sender.String()
		msg.SenderJID = senderJID
		msg.SenderName = cs.contactNames[senderJID]
		if msg.SenderName == "" && info.PushName != "" {
			msg.SenderName = info.PushName
			// Don't save PushName to contactNames to preserve "Number only" rule for non-contacts
		}
	}

	// Check for duplicate
	for _, existing := range chat.Messages {
		if existing.ID == msg.ID {
			return
		}
	}

	chat.Messages = append(chat.Messages, msg)
	chat.LastMessage = msg.Text
	chat.Time = msg.Time
	chat.Timestamp = msg.Timestamp
	if !msg.IsMe {
		chat.UnreadCount++
	}

	cs.saveToDisk()
}

func (cs *ChatStore) AddHistoryMessage(jid, name string, msg ChatMessage) {
	cs.mu.Lock()
	defer cs.mu.Unlock()

	isGroup := len(jid) > 0 && jid[len(jid)-4:] == "g.us" ||
		(len(jid) > 5 && jid[len(jid)-5:] == "@g.us")

	chat, exists := cs.chats[jid]
	if !exists {
		displayName := name
		if displayName == "" {
			displayName = cs.resolveName(jid, isGroup)
		} else if isGroup {
			cs.groupNames[jid] = displayName
		}
		// Don't save displayName to contactNames here - rely on syncContactNames

		chat = &ChatData{
			ID:       jid,
			Name:     displayName,
			IsGroup:  isGroup,
			Messages: []ChatMessage{},
		}
		cs.chats[jid] = chat
	}

	// Check for duplicate
	for _, existing := range chat.Messages {
		if existing.ID == msg.ID {
			return
		}
	}

	// Format time if missing
	if msg.Time == "" && msg.Timestamp > 0 {
		msg.Time = time.Unix(int64(msg.Timestamp), 0).Format("15:04")
	}

	chat.Messages = append(chat.Messages, msg)

	// Sort messages by timestamp
	sort.Slice(chat.Messages, func(i, j int) bool {
		return chat.Messages[i].Timestamp < chat.Messages[j].Timestamp
	})

	// Update last message
	if len(chat.Messages) > 0 {
		last := chat.Messages[len(chat.Messages)-1]
		chat.LastMessage = last.Text
		chat.Time = last.Time
		chat.Timestamp = last.Timestamp
	}
}

func (cs *ChatStore) Clear() {
	cs.mu.Lock()
	defer cs.mu.Unlock()

	cs.chats = make(map[string]*ChatData)
	cs.groupNames = make(map[string]string)
	cs.contactNames = make(map[string]string)

	// Delete persistence file
	os.Remove(getDataPath("chats.json"))
}

// UpdateContactNames updates contact names and refreshes chat display names
func (cs *ChatStore) UpdateContactNames(contacts map[string]string) {
	cs.mu.Lock()
	defer cs.mu.Unlock()

	// Update contact names map
	for jid, name := range contacts {
		if name != "" {
			cs.contactNames[jid] = name
		}
	}

	// Update existing chat names
	for jid, chat := range cs.chats {
		if !chat.IsGroup {
			if name, ok := cs.contactNames[jid]; ok && name != "" {
				chat.Name = name
			}
		}
	}

	cs.saveToDisk()
}

func (cs *ChatStore) resolveName(jid string, isGroup bool) string {
	if isGroup {
		if name, ok := cs.groupNames[jid]; ok && name != "" {
			return name
		}
		// Extract number from JID
		return "Grup: " + extractNumber(jid)
	}
	if name, ok := cs.contactNames[jid]; ok && name != "" {
		return name
	}
	return extractNumber(jid)
}

func (cs *ChatStore) saveToDisk() {
	data, err := json.MarshalIndent(cs.chats, "", "  ")
	if err != nil {
		return
	}
	os.WriteFile(getDataPath("chats.json"), data, 0644)
}

func (cs *ChatStore) loadFromDisk() {
	data, err := os.ReadFile(getDataPath("chats.json"))
	if err != nil {
		return
	}

	var chats map[string]*ChatData
	if err := json.Unmarshal(data, &chats); err != nil {
		return
	}
	cs.chats = chats
}

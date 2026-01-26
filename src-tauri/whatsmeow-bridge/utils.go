package main

import (
	"encoding/base64"
	"strings"

	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"google.golang.org/protobuf/proto"
)

// parseJID converts a JID string to types.JID
func parseJID(jidStr string) (types.JID, error) {
	if !strings.Contains(jidStr, "@") {
		return types.NewJID(jidStr, types.DefaultUserServer), nil
	}
	jid, err := types.ParseJID(jidStr)
	if err != nil {
		return types.JID{}, err
	}
	return jid, nil
}

// buildTextMessage creates a simple text message
func buildTextMessage(text string) *waE2E.Message {
	return &waE2E.Message{
		Conversation: proto.String(text),
	}
}

// extractMessageText extracts readable text from any message type
func extractMessageText(msg *waE2E.Message) string {
	if msg == nil {
		return ""
	}

	// Simple text
	if msg.Conversation != nil {
		return *msg.Conversation
	}

	// Extended text (with links, etc)
	if msg.ExtendedTextMessage != nil && msg.ExtendedTextMessage.Text != nil {
		return *msg.ExtendedTextMessage.Text
	}

	// Image
	if msg.ImageMessage != nil {
		caption := ""
		if msg.ImageMessage.Caption != nil {
			caption = *msg.ImageMessage.Caption
		}
		if caption != "" {
			return "📷 " + caption
		}
		return "📷 Foto"
	}

	// Video
	if msg.VideoMessage != nil {
		caption := ""
		if msg.VideoMessage.Caption != nil {
			caption = *msg.VideoMessage.Caption
		}
		if caption != "" {
			return "🎥 " + caption
		}
		return "🎥 Video"
	}

	// Audio
	if msg.AudioMessage != nil {
		return "🎵 Audio"
	}

	// Document
	if msg.DocumentMessage != nil {
		filename := "Dokumen"
		if msg.DocumentMessage.FileName != nil {
			filename = *msg.DocumentMessage.FileName
		}
		return "📄 " + filename
	}

	// Sticker
	if msg.StickerMessage != nil {
		return "🎭 Sticker"
	}

	// Contact
	if msg.ContactMessage != nil {
		return "👤 Kontak"
	}

	// Location
	if msg.LocationMessage != nil {
		return "📍 Lokasi"
	}

	// Poll
	if msg.PollCreationMessage != nil {
		return "📊 Poll"
	}

	// Handle wrapped messages (view once, ephemeral)
	if msg.ViewOnceMessage != nil && msg.ViewOnceMessage.Message != nil {
		return "👁️ " + extractMessageText(msg.ViewOnceMessage.Message)
	}

	if msg.ViewOnceMessageV2 != nil && msg.ViewOnceMessageV2.Message != nil {
		return "👁️ " + extractMessageText(msg.ViewOnceMessageV2.Message)
	}

	if msg.EphemeralMessage != nil && msg.EphemeralMessage.Message != nil {
		return extractMessageText(msg.EphemeralMessage.Message)
	}

	return "[Pesan tidak didukung]"
}

// extractNumber extracts phone number from JID
func extractNumber(jid string) string {
	// Remove device suffix (e.g., "62812345678:5@s.whatsapp.net" -> "62812345678")
	if idx := strings.Index(jid, ":"); idx != -1 {
		jid = jid[:idx]
	}
	// Remove server suffix
	if idx := strings.Index(jid, "@"); idx != -1 {
		jid = jid[:idx]
	}
	// Also handle group JIDs that end with -timestamp
	if idx := strings.LastIndex(jid, "-"); idx != -1 && len(jid)-idx < 15 {
		// Might be a group, keep as is
	}
	return jid
}

// getMediaType determines media type from message
func getMediaType(msg *waE2E.Message) string {
	if msg == nil {
		return ""
	}
	if msg.ImageMessage != nil {
		return "image"
	}
	if msg.VideoMessage != nil {
		return "video"
	}
	if msg.AudioMessage != nil {
		return "audio"
	}
	if msg.DocumentMessage != nil {
		return "document"
	}
	if msg.StickerMessage != nil {
		return "sticker"
	}
	// Handle wrapped messages
	if msg.ViewOnceMessage != nil && msg.ViewOnceMessage.Message != nil {
		return getMediaType(msg.ViewOnceMessage.Message)
	}
	if msg.ViewOnceMessageV2 != nil && msg.ViewOnceMessageV2.Message != nil {
		return getMediaType(msg.ViewOnceMessageV2.Message)
	}
	if msg.EphemeralMessage != nil && msg.EphemeralMessage.Message != nil {
		return getMediaType(msg.EphemeralMessage.Message)
	}
	return ""
}

// getThumbnailBase64 extracts JPEG thumbnail and returns as base64 data URL
func getThumbnailBase64(msg *waE2E.Message) string {
	if msg == nil {
		return ""
	}

	var thumbnail []byte

	if msg.ImageMessage != nil && msg.ImageMessage.JPEGThumbnail != nil {
		thumbnail = msg.ImageMessage.JPEGThumbnail
	} else if msg.VideoMessage != nil && msg.VideoMessage.JPEGThumbnail != nil {
		thumbnail = msg.VideoMessage.JPEGThumbnail
	} else if msg.StickerMessage != nil && len(msg.StickerMessage.PngThumbnail) > 0 {
		// Stickers usually have PNG thumbnail
		return "data:image/png;base64," + base64.StdEncoding.EncodeToString(msg.StickerMessage.PngThumbnail)
	} else if msg.ViewOnceMessage != nil && msg.ViewOnceMessage.Message != nil {
		return getThumbnailBase64(msg.ViewOnceMessage.Message)
	} else if msg.ViewOnceMessageV2 != nil && msg.ViewOnceMessageV2.Message != nil {
		return getThumbnailBase64(msg.ViewOnceMessageV2.Message)
	} else if msg.EphemeralMessage != nil && msg.EphemeralMessage.Message != nil {
		return getThumbnailBase64(msg.EphemeralMessage.Message)
	}

	if len(thumbnail) > 0 {
		return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(thumbnail)
	}
	return ""
}

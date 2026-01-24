import { useState, useEffect } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Send, Phone, Video, MoreVertical, X, Download, Loader2 } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";

interface Message {
  id: string;
  text: string;
  isMe: boolean;
  time: string;
  mediaType?: string;
  mediaUrl?: string;
  mediaPath?: string;
  mediaInfo?: any;
}

interface ChatWindowProps {
  sessionId?: string;
  chatId: string;
  chatName?: string;
}

export function ChatWindow({ chatId, chatName }: ChatWindowProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputText, setInputText] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [currentPreviewMsg, setCurrentPreviewMsg] = useState<Message | null>(null);

  useEffect(() => {
      let interval: ReturnType<typeof setInterval>;

      const fetchMessages = async () => {
          try {
              const rawMsgs = await invoke<any[]>("get_messages", { jid: chatId });

              const backendMsgs: Message[] = rawMsgs.map((msg: any) => ({
                  id: msg.id || `msg-${Date.now()}-${Math.random()}`,
                  text: msg.text || "[Pesan kosong]",
                  isMe: msg.isMe || false,
                  time: msg.time || "",
                  mediaType: msg.mediaType || null,
                  mediaUrl: msg.mediaUrl || null,
              }));

              setMessages(backendMsgs);
              setIsLoading(false);
          } catch (err) {
              console.error("Failed to fetch messages", err);
          }
      };

      setIsLoading(true);
      fetchMessages();
      interval = setInterval(fetchMessages, 2000);

      return () => clearInterval(interval);
  }, [chatId]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim()) return;

    const textToSend = inputText;
    setInputText("");

    try {
        await invoke("send_message", { jid: chatId, text: textToSend });
        const rawMsgs = await invoke<any[]>("get_messages", { jid: chatId });
        const backendMsgs: Message[] = rawMsgs.map((msg: any) => ({
            id: msg.id || `msg-${Date.now()}-${Math.random()}`,
            text: msg.text || "[Pesan kosong]",
            isMe: msg.isMe || false,
            time: msg.time || "",
            mediaType: msg.mediaType || null,
            mediaUrl: msg.mediaUrl || null,
        }));
        setMessages(backendMsgs);
    } catch (err) {
        console.error("Failed to send message:", err);
    }
  };

  const handleDownload = (dataUrl: string, filename: string) => {
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleImageClick = async (msg: Message) => {
    // Set thumbnail dulu sebagai preview
    setPreviewImage(msg.mediaUrl || null);
    setCurrentPreviewMsg(msg);

    // Jika ada mediaInfo, coba download full resolution
    if (msg.mediaInfo && msg.mediaInfo.url) {
      setIsDownloading(true);
      try {
        const fullImageUrl = await invoke<string>("download_media", {
          messageId: msg.id,
          mediaInfo: msg.mediaInfo
        });
        if (fullImageUrl) {
          setPreviewImage(fullImageUrl);
        }
      } catch (err) {
        console.log("Using thumbnail (full download not available):", err);
        // Tetap gunakan thumbnail jika download gagal
      } finally {
        setIsDownloading(false);
      }
    }
  };

  const closePreview = () => {
    setPreviewImage(null);
    setCurrentPreviewMsg(null);
    setIsDownloading(false);
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-50 dark:bg-slate-900/50">
      {/* Image Preview Modal */}
      {previewImage && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center"
          onClick={closePreview}
        >
          <div className="relative max-w-[95vw] max-h-[95vh] flex flex-col items-center">
            {/* Loading indicator */}
            {isDownloading && (
              <div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 z-10">
                <Loader2 className="h-10 w-10 animate-spin text-white" />
              </div>
            )}
            <img
              src={previewImage}
              alt="Preview"
              className={`max-w-full max-h-[90vh] object-contain rounded-lg ${isDownloading ? 'opacity-50' : ''}`}
            />
            {/* Tombol close dan download */}
            <div className="absolute top-4 right-4 flex gap-2">
              <Button
                size="icon"
                variant="secondary"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDownload(previewImage, `image-${Date.now()}.jpg`);
                }}
              >
                <Download className="h-5 w-5" />
              </Button>
              <Button
                size="icon"
                variant="secondary"
                onClick={closePreview}
              >
                <X className="h-5 w-5" />
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="p-4 border-b bg-background flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Avatar>
            <AvatarFallback>{(chatName || chatId).substring(0, 2).toUpperCase()}</AvatarFallback>
          </Avatar>
          <div>
            <h3 className="font-semibold">{chatName || chatId.split('@')[0]}</h3>
            <p className="text-xs text-muted-foreground">WhatsApp</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon"><Phone className="h-5 w-5" /></Button>
          <Button variant="ghost" size="icon"><Video className="h-5 w-5" /></Button>
          <Button variant="ghost" size="icon"><MoreVertical className="h-5 w-5" /></Button>
        </div>
      </div>

      {/* Messages */}
      <ScrollArea className="flex-1 p-4">
        {isLoading ? (
             <div className="flex items-center justify-center h-full text-muted-foreground">Loading messages...</div>
        ) : (
            <div className="flex flex-col gap-4">
            {messages.map((msg) => (
                <div
                key={msg.id}
                className={`flex ${msg.isMe ? "justify-end" : "justify-start"}`}
                >
                <div
                    className={`max-w-[70%] rounded-lg p-3 ${
                    msg.isMe
                        ? "bg-primary text-primary-foreground rounded-tr-none"
                        : "bg-background border rounded-tl-none"
                    }`}
                >
                    {/* Tampilkan gambar jika ada - klik untuk preview */}
                    {msg.mediaUrl && (msg.mediaType === "image" || msg.mediaType === "video" || msg.mediaType === "sticker") && (
                      <img
                        src={msg.mediaUrl}
                        alt={msg.mediaType}
                        className="max-w-full rounded-lg cursor-pointer hover:opacity-80 transition-opacity mb-2"
                        style={{ maxHeight: "250px", minWidth: "150px" }}
                        onClick={() => handleImageClick(msg)}
                      />
                    )}
                    <p className="text-sm">{msg.text}</p>
                    <p className={`text-[10px] mt-1 text-right ${msg.isMe ? "text-primary-foreground/70" : "text-muted-foreground"}`}>
                    {msg.time}
                    </p>
                </div>
                </div>
            ))}
            </div>
        )}
      </ScrollArea>

      {/* Input */}
      <div className="p-4 bg-background border-t">
        <form onSubmit={handleSend} className="flex gap-2">
          <Input
            placeholder="Type a message..."
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            className="flex-1"
          />
          <Button type="submit" size="icon">
            <Send className="h-5 w-5" />
          </Button>
        </form>
      </div>
    </div>
  );
}

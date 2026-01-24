import { useState, useEffect } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Send, Phone, Video, MoreVertical, X, Download, Loader2, MapPin, Paperclip } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { save, open } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";

interface LinkPreview {
  url?: string;
  title?: string;
  description?: string;
  thumbnail?: string;
  matchedText?: string;
}

interface Message {
  id: string;
  text: string;
  isMe: boolean;
  time: string;
  mediaType?: string;
  mediaUrl?: string;
  mediaPath?: string;
  mediaInfo?: any;
  linkPreview?: LinkPreview;
  senderName?: string;  // Nama pengirim untuk grup
  senderJid?: string;   // JID pengirim untuk grup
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
                  mediaInfo: msg.mediaInfo || null,
                  linkPreview: msg.linkPreview || null,
                  senderName: msg.senderName || null,
                  senderJid: msg.senderJid || null,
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

  const handleAttach = async () => {
    console.log("Attach button clicked");
    try {
        const file = await open({
            multiple: false,
            directory: false,
            filters: [
                { name: "Images", extensions: ["jpg", "jpeg", "png", "gif", "webp"] },
                { name: "Videos", extensions: ["mp4", "mkv", "avi", "mov"] },
                { name: "Audio", extensions: ["mp3", "ogg", "wav", "m4a"] },
                { name: "Documents", extensions: ["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "zip", "rar"] },
                { name: "All Files", extensions: ["*"] }
            ]
        });

        console.log("File selected:", file);

        if (file && typeof file === "string") {
             // Send media dengan upload ke WhatsApp server
             console.log("Sending media to:", chatId);
             await invoke("send_media", { jid: chatId, filePath: file, caption: null });
             
             // Refresh messages
             const rawMsgs = await invoke<any[]>("get_messages", { jid: chatId });
             const backendMsgs: Message[] = rawMsgs.map((msg: any) => ({
                 id: msg.id || `msg-${Date.now()}-${Math.random()}`,
                 text: msg.text || "[Pesan kosong]",
                 isMe: msg.isMe || false,
                 time: msg.time || "",
                 mediaType: msg.mediaType || null,
                 mediaUrl: msg.mediaUrl || null,
                 mediaInfo: msg.mediaInfo || null,
                 linkPreview: msg.linkPreview || null,
                 senderName: msg.senderName || null,
                 senderJid: msg.senderJid || null,
             }));
             setMessages(backendMsgs);
        }
    } catch (e) {
        console.error("Failed to attach:", e);
    }
  };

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
            mediaInfo: msg.mediaInfo || null,
            linkPreview: msg.linkPreview || null,
            senderName: msg.senderName || null,
            senderJid: msg.senderJid || null,
        }));
        setMessages(backendMsgs);
    } catch (err) {
        console.error("Failed to send message:", err);
    }
  };

  const handleDownload = async (dataUrl: string, filename: string) => {
    try {
      // Buka dialog "Save As"
      const filePath = await save({
        defaultPath: filename,
        filters: [
          { name: "Images", extensions: ["jpg", "jpeg", "png", "webp", "gif"] },
          { name: "All Files", extensions: ["*"] }
        ]
      });

      if (filePath) {
        // Convert base64 data URL ke bytes
        const base64Data = dataUrl.split(",")[1];
        const binaryString = atob(base64Data);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }

        // Simpan file
        await writeFile(filePath, bytes);
        console.log("File saved to:", filePath);
      }
    } catch (err) {
      console.error("Failed to save file:", err);
    }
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
                    className={`max-w-[50%] rounded-lg p-3 ${
                    msg.isMe
                        ? "bg-primary text-primary-foreground rounded-tr-none"
                        : "bg-background border rounded-tl-none"
                    }`}
                >
                    {/* Nama pengirim untuk grup (hanya tampil jika bukan pesan sendiri) */}
                    {msg.senderName && !msg.isMe && (
                      <p className="text-xs font-semibold text-primary mb-1">
                        {msg.senderName}
                      </p>
                    )}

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

                    {/* Link Preview - WhatsApp Web Style */}
                    {msg.linkPreview && (msg.linkPreview.title || msg.linkPreview.description || msg.linkPreview.thumbnail) && (() => {
                      const url = msg.linkPreview.url || msg.linkPreview.matchedText || "";
                      const isGoogleMaps = url.includes("maps.google") || url.includes("goo.gl/maps") || url.includes("google.com/maps");
                      const hasThumbnail = !!msg.linkPreview.thumbnail;

                      // Determine layout: Google Maps or small/no thumbnail = horizontal, otherwise vertical
                      const isHorizontal = isGoogleMaps || !hasThumbnail;

                      const getDomain = () => {
                        try {
                          return new URL(url).hostname.replace("www.", "");
                        } catch {
                          return url;
                        }
                      };

                      return (
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="block mb-2 no-underline"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div
                            className={`overflow-hidden w-full ${
                              msg.isMe ? "bg-black/5" : "bg-white/5 dark:bg-black/10"
                            } ${isHorizontal ? "flex rounded-lg" : "rounded-lg"}`}
                          >
                            {/* Horizontal Layout (Google Maps atau tanpa thumbnail besar) */}
                            {isHorizontal ? (
                              <>
                                {/* Left: Thumbnail atau Map Icon */}
                                <div className="w-[90px] h-[90px] flex-shrink-0 bg-muted/30 flex items-center justify-center">
                                  {isGoogleMaps ? (
                                    <div className="w-full h-full flex items-center justify-center bg-green-600/20">
                                      <MapPin className={`h-8 w-8 ${msg.isMe ? "text-white/70" : "text-green-600"}`} />
                                    </div>
                                  ) : hasThumbnail ? (
                                    <img
                                      src={msg.linkPreview.thumbnail}
                                      alt=""
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <div className={`text-2xl ${msg.isMe ? "text-white/40" : "text-muted-foreground"}`}>🔗</div>
                                  )}
                                </div>
                                {/* Right: Content */}
                                <div className="flex-1 p-2 min-w-0 flex flex-col justify-center">
                                  {msg.linkPreview.title && (
                                    <p className={`text-[13px] font-bold leading-[17px] line-clamp-2 ${
                                      msg.isMe ? "text-white" : "text-foreground"
                                    }`}>
                                      {msg.linkPreview.title}
                                    </p>
                                  )}
                                  {msg.linkPreview.description && (
                                    <p className={`text-[12px] leading-[15px] line-clamp-2 mt-0.5 ${
                                      msg.isMe ? "text-white/60" : "text-muted-foreground"
                                    }`}>
                                      {msg.linkPreview.description}
                                    </p>
                                  )}
                                  <p className={`text-[11px] leading-[14px] mt-1 uppercase tracking-wide truncate ${
                                    msg.isMe ? "text-white/50" : "text-muted-foreground/70"
                                  }`}>
                                    {getDomain()}
                                  </p>
                                </div>
                              </>
                            ) : (
                              <>
                                {/* Vertical Layout - Thumbnail di atas full-width */}
                                {hasThumbnail && (
                                  <div className="w-full">
                                    <img
                                      src={msg.linkPreview.thumbnail}
                                      alt=""
                                      className="w-full h-[140px] object-cover rounded-t-lg"
                                    />
                                  </div>
                                )}
                                {/* Content di bawah */}
                                <div className="px-3 py-2">
                                  {msg.linkPreview.title && (
                                    <p className={`text-[13px] font-bold leading-[17px] line-clamp-2 ${
                                      msg.isMe ? "text-white" : "text-foreground"
                                    }`}>
                                      {msg.linkPreview.title}
                                    </p>
                                  )}
                                  {msg.linkPreview.description && (
                                    <p className={`text-[12px] leading-[15px] line-clamp-3 mt-1 ${
                                      msg.isMe ? "text-white/60" : "text-muted-foreground"
                                    }`}>
                                      {msg.linkPreview.description}
                                    </p>
                                  )}
                                  <p className={`text-[11px] leading-[14px] mt-1.5 uppercase tracking-wide truncate ${
                                    msg.isMe ? "text-white/50" : "text-muted-foreground/70"
                                  }`}>
                                    {getDomain()}
                                  </p>
                                </div>
                              </>
                            )}
                          </div>
                        </a>
                      );
                    })()}

                    <p className="text-sm whitespace-pre-wrap break-words">{msg.text}</p>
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
          <Button type="button" size="icon" variant="ghost" onClick={handleAttach}>
            <Paperclip className="h-5 w-5" />
          </Button>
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

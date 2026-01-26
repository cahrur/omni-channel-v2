import { useState, useEffect, useRef } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Send, Phone, Video, MoreVertical, X, Download, Loader2, MapPin, Paperclip, ZoomIn, ZoomOut, RotateCw } from "lucide-react";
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
  const [zoomLevel, setZoomLevel] = useState(1);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to bottom when messages change or chat opens
  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: "auto" });
    }
  }, [messages, isLoading]);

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
    console.log("Image clicked:", msg.id, "Has mediaInfo:", !!msg.mediaInfo);
    // Set thumbnail dulu sebagai preview
    setPreviewImage(msg.mediaUrl || null);
    setCurrentPreviewMsg(msg);

    // Jika ada mediaInfo, coba download full resolution
    if (msg.mediaInfo) {
      console.log("Attempting to download full media...");
      setIsDownloading(true);
      try {
        const fullImageUrl = await invoke<string>("download_media", {
          messageId: msg.id,
          mediaInfo: msg.mediaInfo
        });
        console.log("Download result:", fullImageUrl ? "Success (len " + fullImageUrl.length + ")" : "Empty");
        if (fullImageUrl) {
          setPreviewImage(fullImageUrl);
        }
      } catch (err) {
        console.log("Using thumbnail (full download not available):", err);
        // Tetap gunakan thumbnail jika download gagal
      } finally {
        setIsDownloading(false);
      }
    } else {
      console.log("No mediaInfo available for this message");
    }
  };

  const closePreview = () => {
    setPreviewImage(null);
    setCurrentPreviewMsg(null);
    setIsDownloading(false);
    setZoomLevel(1);
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-50 dark:bg-slate-900/50 min-w-0 relative">
      {/* Image Preview Modal (WhatsApp Web Style) */}
      {previewImage && (
        <div
          className="fixed inset-0 z-50 bg-[#0b141a] flex flex-col animate-in fade-in duration-200"
          onClick={closePreview}
        >
          {/* Header Bar - WhatsApp style */}
          <div className="flex items-center justify-between px-4 py-3 bg-[#1f2c34] border-b border-white/5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3">
              <Button
                size="icon"
                variant="ghost"
                className="text-[#8696a0] hover:text-white hover:bg-white/10 rounded-full h-10 w-10"
                onClick={closePreview}
                title="Close"
              >
                <X className="h-6 w-6" />
              </Button>
              <Avatar className="h-10 w-10 border border-white/10">
                <AvatarFallback className="bg-[#00a884] text-white text-sm font-medium">
                  {currentPreviewMsg?.senderName?.substring(0, 1) || chatName?.substring(0, 1) || "?"}
                </AvatarFallback>
              </Avatar>
              <div className="flex flex-col">
                <span className="font-medium text-[15px] text-white">
                  {currentPreviewMsg?.senderName || chatName || "Unknown"}
                </span>
                <span className="text-[13px] text-[#8696a0]">
                  {currentPreviewMsg?.time}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1">
              {/* Zoom controls */}
              <Button
                size="icon"
                variant="ghost"
                className="text-[#8696a0] hover:text-white hover:bg-white/10 rounded-full h-10 w-10"
                onClick={(e) => {
                  e.stopPropagation();
                  setZoomLevel(Math.max(0.5, zoomLevel - 0.25));
                }}
                title="Zoom Out"
              >
                <ZoomOut className="h-5 w-5" />
              </Button>
              <span className="text-[#8696a0] text-sm min-w-[50px] text-center">{Math.round(zoomLevel * 100)}%</span>
              <Button
                size="icon"
                variant="ghost"
                className="text-[#8696a0] hover:text-white hover:bg-white/10 rounded-full h-10 w-10"
                onClick={(e) => {
                  e.stopPropagation();
                  setZoomLevel(Math.min(3, zoomLevel + 0.25));
                }}
                title="Zoom In"
              >
                <ZoomIn className="h-5 w-5" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="text-[#8696a0] hover:text-white hover:bg-white/10 rounded-full h-10 w-10 ml-2"
                onClick={(e) => {
                  e.stopPropagation();
                  setZoomLevel(1);
                }}
                title="Reset Zoom"
              >
                <RotateCw className="h-5 w-5" />
              </Button>
              <div className="w-px h-6 bg-white/10 mx-2" />
              <Button
                size="icon"
                variant="ghost"
                className="text-[#8696a0] hover:text-white hover:bg-white/10 rounded-full h-10 w-10"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDownload(previewImage, `image-${Date.now()}.jpg`);
                }}
                title="Download"
              >
                <Download className="h-5 w-5" />
              </Button>
            </div>
          </div>

          {/* Main Content Area with proper scrolling for zoom */}
          <div className="flex-1 flex items-center justify-center overflow-auto relative p-8" onClick={(e) => e.stopPropagation()}>
            {isDownloading && (
              <div className="absolute inset-0 flex items-center justify-center z-20 bg-black/40">
                <div className="bg-[#1f2c34] px-6 py-3 rounded-lg flex items-center gap-3 shadow-xl">
                  <Loader2 className="h-5 w-5 animate-spin text-[#00a884]" />
                  <span className="text-sm font-medium text-white">Loading full resolution...</span>
                </div>
              </div>
            )}

            <img
              src={previewImage}
              alt="Preview"
              style={{
                transform: `scale(${zoomLevel})`,
                transformOrigin: 'center center',
                maxWidth: zoomLevel <= 1 ? '90vw' : 'none',
                maxHeight: zoomLevel <= 1 ? '80vh' : 'none',
              }}
              className={`object-contain rounded-lg shadow-2xl transition-transform duration-200 ease-out ${isDownloading ? 'opacity-50' : 'opacity-100'}`}
              onClick={(e) => e.stopPropagation()}
            />
          </div>

          {/* Footer / Caption Area */}
          {currentPreviewMsg?.text && currentPreviewMsg.text !== "📷 Foto" && !currentPreviewMsg.text.startsWith("📷") && (
            <div className="bg-[#1f2c34] border-t border-white/5 py-4 px-6" onClick={(e) => e.stopPropagation()}>
              <p className="max-w-4xl mx-auto text-center text-[15px] text-white/90">{currentPreviewMsg.text}</p>
            </div>
          )}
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
                  className={`max-w-[50%] rounded-lg p-3 ${msg.isMe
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

                  {/* Tampilkan gambar/video (thumbnail atau placeholder) */}
                  {(msg.mediaType === "image" || msg.mediaType === "video" || msg.mediaType === "sticker") && (
                    <div className="relative mb-2 group cursor-pointer" onClick={() => handleImageClick(msg)}>
                      {msg.mediaUrl ? (
                        <img
                          src={msg.mediaUrl}
                          alt={msg.mediaType}
                          className="w-full max-w-[320px] rounded-lg hover:opacity-90 transition-all duration-200 shadow-sm"
                          style={{
                            maxHeight: "400px",
                            minWidth: "200px",
                            objectFit: "cover"
                          }}
                        />
                      ) : (
                        <div className="w-[200px] h-[150px] bg-secondary/30 flex flex-col items-center justify-center rounded-lg border border-border/10 p-4 text-center">
                          {msg.mediaType === "image" ? <Download className="h-8 w-8 text-muted-foreground/70 mb-2" /> :
                            msg.mediaType === "video" ? <Video className="h-8 w-8 text-muted-foreground/70 mb-2" /> :
                              <Paperclip className="h-8 w-8 text-muted-foreground/70 mb-2" />}
                          <span className="text-xs text-muted-foreground">Click to view {msg.mediaType}</span>
                        </div>
                      )}

                      {/* Click to view full resolution indicator */}
                      <div className="absolute bottom-2 right-2 bg-black/60 rounded-full px-2 py-1 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        <ZoomIn className="h-3 w-3 text-white" />
                        <span className="text-[10px] text-white font-medium">HD</span>
                      </div>
                    </div>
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
                          className={`overflow-hidden w-full ${msg.isMe ? "bg-black/5" : "bg-white/5 dark:bg-black/10"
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
                                  <p className={`text-[13px] font-bold leading-[17px] line-clamp-2 ${msg.isMe ? "text-white" : "text-foreground"
                                    }`}>
                                    {msg.linkPreview.title}
                                  </p>
                                )}
                                {msg.linkPreview.description && (
                                  <p className={`text-[12px] leading-[15px] line-clamp-2 mt-0.5 ${msg.isMe ? "text-white/60" : "text-muted-foreground"
                                    }`}>
                                    {msg.linkPreview.description}
                                  </p>
                                )}
                                <p className={`text-[11px] leading-[14px] mt-1 uppercase tracking-wide truncate ${msg.isMe ? "text-white/50" : "text-muted-foreground/70"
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
                                  <p className={`text-[13px] font-bold leading-[17px] line-clamp-2 ${msg.isMe ? "text-white" : "text-foreground"
                                    }`}>
                                    {msg.linkPreview.title}
                                  </p>
                                )}
                                {msg.linkPreview.description && (
                                  <p className={`text-[12px] leading-[15px] line-clamp-3 mt-1 ${msg.isMe ? "text-white/60" : "text-muted-foreground"
                                    }`}>
                                    {msg.linkPreview.description}
                                  </p>
                                )}
                                <p className={`text-[11px] leading-[14px] mt-1.5 uppercase tracking-wide truncate ${msg.isMe ? "text-white/50" : "text-muted-foreground/70"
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

                  {/* Text Message (Hide default placeholders if media is present) */}
                  {(() => {
                    let text = msg.text;
                    const isMedia = !!msg.mediaType && (msg.mediaType !== "");

                    if (isMedia) {
                      // Filter default placeholders from utils.go
                      if (text === "📷 Foto" || text === "🎥 Video" || text === "🎵 Audio" ||
                        text === "📄 Dokumen" || text === "🎭 Sticker") {
                        return null;
                      }
                      // Clean up prefixes if it's a caption
                      if (text.startsWith("📷 ")) text = text.substring(3);
                      else if (text.startsWith("🎥 ")) text = text.substring(3);
                      else if (text.startsWith("📄 ")) text = text.substring(3);
                    }

                    if (!text) return null;

                    return <p className="text-sm whitespace-pre-wrap break-words">{text}</p>;
                  })()}
                  <p className={`text-[10px] mt-1 text-right ${msg.isMe ? "text-primary-foreground/70" : "text-muted-foreground"}`}>
                    {msg.time}
                  </p>
                </div>
              </div >
            ))
            }
            {/* Scroll target for auto-scroll to bottom */}
            <div ref={messagesEndRef} />
          </div >
        )}
      </ScrollArea >

      {/* Input */}
      < div className="p-4 bg-background border-t" >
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
      </div >
    </div >
  );
}

import { useEffect, useState } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import { invoke } from "@tauri-apps/api/core";

interface Contact {
  id: string; // JID
  name: string;
  lastMessage: string;
  time: string;
  avatar?: string;
  unread?: number;
}

interface ChatSidebarProps {
  sessionId?: string; // Not used in native version (state is global in backend)
  selectedId?: string;
  onSelect: (id: string, name: string) => void;
}

export function ChatSidebar({ selectedId, onSelect }: ChatSidebarProps) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval>;

    const fetchChats = async () => {
      try {
        const rawChats = await invoke<any[]>("get_chats");
        
        const formattedChats: Contact[] = rawChats.map((chat: any) => ({
           id: chat.id,
           name: chat.name,
           lastMessage: chat.lastMessage,
           time: chat.time,
           unread: chat.unreadCount || 0
        }));

        setContacts(formattedChats);
        setIsLoading(false);
      } catch (err) {
        console.error("Failed to fetch chats:", err);
      }
    };

    fetchChats();
    interval = setInterval(fetchChats, 5000);

    return () => clearInterval(interval);
  }, []);

  return (
    <div className="w-80 border-r bg-background flex flex-col h-full">
      <div className="p-4 border-b">
        <h2 className="font-semibold text-lg">Chats</h2>
      </div>
      <ScrollArea className="flex-1">
        {isLoading ? (
             <div className="p-4 text-center text-sm text-muted-foreground">Loading chats...</div>
        ) : contacts.length === 0 ? (
             <div className="p-4 text-center text-sm text-muted-foreground">No chats found</div>
        ) : (
            <div className="flex flex-col gap-1 p-2">
            {contacts.map((contact) => (
                <button
                key={contact.id}
                onClick={() => onSelect(contact.id, contact.name)}
                className={cn(
                    "flex items-start gap-3 p-3 rounded-lg text-left transition-colors hover:bg-accent",
                    selectedId === contact.id && "bg-accent"
                )}
                >
                <Avatar>
                    <AvatarImage src={contact.avatar} />
                    <AvatarFallback>{contact.name ? contact.name.substring(0, 2).toUpperCase() : "??"}</AvatarFallback>
                </Avatar>
                <div className="flex-1 overflow-hidden">
                    <div className="flex items-center justify-between">
                    <span className="font-medium truncate">{contact.name}</span>
                    <span className="text-xs text-muted-foreground whitespace-nowrap ml-2">
                        {contact.time}
                    </span>
                    </div>
                    <p className="text-sm text-muted-foreground truncate">
                    {contact.lastMessage}
                    </p>
                </div>
                {contact.unread !== undefined && contact.unread > 0 && (
                    <div className="h-5 w-5 rounded-full bg-primary text-primary-foreground text-[10px] flex items-center justify-center font-bold">
                    {contact.unread}
                    </div>
                )}
                </button>
            ))}
            </div>
        )}
      </ScrollArea>
    </div>
  );
}

import { useEffect, useState } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Users, Search, MessageSquarePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

interface Contact {
  id: string; // JID
  name: string;
  lastMessage: string;
  time: string;
  timestamp?: number;
  avatar?: string;
  unread?: number;
}

interface AddressBookContact {
  id: string;
  name: string;
}

interface ChatSidebarProps {
  sessionId?: string; // Not used in native version (state is global in backend)
  selectedId?: string;
  onSelect: (id: string, name: string) => void;
}

export function ChatSidebar({ selectedId, onSelect }: ChatSidebarProps) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // New Chat Dialog State
  const [isNewChatOpen, setIsNewChatOpen] = useState(false);
  const [newChatNumber, setNewChatNumber] = useState("");

  // Contact List Dialog State
  const [isContactListOpen, setIsContactListOpen] = useState(false);
  const [addressBook, setAddressBook] = useState<AddressBookContact[]>([]);
  const [contactSearch, setContactSearch] = useState("");

  useEffect(() => {
    let unlisten: (() => void) | undefined;

    const updateChats = (rawChats: any) => {
      // Handle both Array (from invoke) and Object/Map (from event)
      const chatList = Array.isArray(rawChats) ? rawChats : Object.values(rawChats);

      const formattedChats: Contact[] = chatList.map((chat: any) => ({
        id: chat.id,
        name: chat.name,
        lastMessage: chat.lastMessage,
        time: chat.time,
        timestamp: chat.timestamp || 0, // Add timestamp for sorting
        unread: chat.unreadCount || 0
      }));

      // Sort by timestamp descending (newest first)
      formattedChats.sort((a: any, b: any) => {
        return b.timestamp - a.timestamp;
      });

      setContacts(formattedChats);
      setIsLoading(false);
    };

    const fetchChats = async () => {
      try {
        const rawChats = await invoke<any[]>("get_chats");
        updateChats(rawChats);
      } catch (err) {
        console.error("Failed to fetch chats:", err);
      }
    };

    const setupListener = async () => {
      unlisten = await listen<any>('chats_update', (event) => {
        console.log("Received chats update event", event.payload);
        updateChats(event.payload);
      });
    };

    fetchChats();
    setupListener();

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const handleFetchContacts = async () => {
    try {
      const contacts = await invoke<AddressBookContact[]>("get_contacts");
      setAddressBook(contacts);
    } catch (error) {
      console.error("Failed to fetch contacts:", error);
    }
  };

  const handleStartNewChat = () => {
    if (!newChatNumber) return;

    // 1. Remove non-digits (including +)
    let cleanNumber = newChatNumber.replace(/\D/g, "");

    // 2. Normalize Indonesian numbers (08... -> 628...)
    if (cleanNumber.startsWith("08")) {
      cleanNumber = "62" + cleanNumber.substring(1);
    }

    // 3. Ensure JID format
    if (!cleanNumber.includes("@s.whatsapp.net")) {
      cleanNumber = `${cleanNumber}@s.whatsapp.net`;
    }

    // 4. Check if we already have this chat in our list to allow exact matching
    const existingChat = contacts.find(c => c.id === cleanNumber);
    if (existingChat) {
      onSelect(existingChat.id, existingChat.name);
    } else {
      onSelect(cleanNumber, newChatNumber);
    }

    setIsNewChatOpen(false);
    setNewChatNumber("");
  };

  const filteredContacts = addressBook.filter(c =>
    c.name.toLowerCase().includes(contactSearch.toLowerCase()) ||
    c.id.includes(contactSearch)
  );

  return (
    <div className="w-80 border-r bg-background flex flex-col h-full flex-shrink-0">
      <div className="p-4 border-b flex items-center justify-between sticky top-0 bg-background z-10">
        <h2 className="font-semibold text-lg">Chats</h2>
        <div className="flex items-center gap-1">
          <Dialog open={isContactListOpen} onOpenChange={(open) => {
            setIsContactListOpen(open);
            if (open) handleFetchContacts();
          }}>
            <DialogTrigger asChild>
              <Button variant="ghost" size="icon" title="Contacts">
                <Users className="h-5 w-5" />
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-[425px] h-[80vh] flex flex-col">
              <DialogHeader>
                <DialogTitle>Contacts</DialogTitle>
              </DialogHeader>
              <div className="p-1">
                <div className="relative">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search contacts..."
                    className="pl-9"
                    value={contactSearch}
                    onChange={(e) => setContactSearch(e.target.value)}
                  />
                </div>
              </div>
              <ScrollArea className="flex-1 mt-2 -mx-6 px-6">
                <div className="space-y-1">
                  {filteredContacts.length === 0 ? (
                    <div className="text-center py-4 text-muted-foreground">
                      No contacts found
                    </div>
                  ) : (
                    filteredContacts.map((contact) => (
                      <button
                        key={contact.id}
                        onClick={() => {
                          onSelect(contact.id, contact.name);
                          setIsContactListOpen(false);
                        }}
                        className="w-full flex items-center gap-3 p-3 rounded-lg hover:bg-accent text-left transition-colors"
                      >
                        <Avatar className="h-10 w-10">
                          <AvatarFallback>{contact.name.substring(0, 2).toUpperCase()}</AvatarFallback>
                        </Avatar>
                        <div>
                          <div className="font-medium">{contact.name}</div>
                          <div className="text-xs text-muted-foreground">{contact.id.split('@')[0]}</div>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </ScrollArea>
            </DialogContent>
          </Dialog>

          <Dialog open={isNewChatOpen} onOpenChange={setIsNewChatOpen}>
            <DialogTrigger asChild>
              <Button variant="ghost" size="icon" title="New Chat">
                <MessageSquarePlus className="h-5 w-5" />
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-[425px]">
              <DialogHeader>
                <DialogTitle>New Message</DialogTitle>
              </DialogHeader>
              <div className="grid gap-4 py-4">
                <div className="flex flex-col gap-2">
                  <Input
                    placeholder="Phone number (e.g. 628123456789)"
                    value={newChatNumber}
                    onChange={(e) => setNewChatNumber(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    Enter number with country code, without '+' or spaces.
                  </p>
                </div>
                <Button onClick={handleStartNewChat} disabled={!newChatNumber}>
                  Start Chat
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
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

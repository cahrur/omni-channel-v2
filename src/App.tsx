import { useState, useEffect } from "react";
import { Login } from "./components/Login";
import { ChatSidebar } from "./components/ChatSidebar";
import { ChatWindow } from "./components/ChatWindow";
import { NoAccountsPlaceholder } from "./components/NoAccountsPlaceholder";
import { AddAccountDialog } from "./components/AddAccountDialog";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "./App.css";

// Key for storing auth token
const AUTH_TOKEN_KEY = "omni_channel_auth_token";
const AUTH_EXPIRY_KEY = "omni_channel_auth_expiry";

function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [hasAccounts, setHasAccounts] = useState(false);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const [selectedChatId, setSelectedChatId] = useState<string | undefined>(undefined);
  const [selectedChatName, setSelectedChatName] = useState<string | undefined>(undefined);
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);

  // Check persistent auth on mount
  useEffect(() => {
    const token = localStorage.getItem(AUTH_TOKEN_KEY);
    const expiry = localStorage.getItem(AUTH_EXPIRY_KEY);

    if (token && expiry) {
      if (new Date().getTime() < parseInt(expiry)) {
        setIsAuthenticated(true);
        // Auto-init WhatsApp session on startup
        initWhatsAppSession();
      } else {
        localStorage.removeItem(AUTH_TOKEN_KEY);
        localStorage.removeItem(AUTH_EXPIRY_KEY);
      }
    }
    setIsLoadingAuth(false);
  }, []);

  // Listen for WhatsApp connection status
  useEffect(() => {
    let unlistenStatus: (() => void) | undefined;

    const setupListener = async () => {
      unlistenStatus = await listen<string>('session_status', (event) => {
        console.log('Session status:', event.payload);
        if (event.payload === 'connected') {
          setHasAccounts(true);
          setCurrentSessionId("native");
        } else if (event.payload === 'disconnected' || event.payload === 'logged_out') {
          console.log("Session disconnected/logged out, resetting UI and re-initializing...");
          setHasAccounts(false);
          setCurrentSessionId(null);
          // Trigger re-init after disconnect (e.g., after logout cleanup completes)
          invoke("init_session").catch(console.error);
        } else if (event.payload === 'session_invalid') {
          console.log("Session invalid (logged out from phone), waiting for cleanup then re-init...");
          setHasAccounts(false);
          setCurrentSessionId(null);
          // Don't call init_session here - it will be called after cleanup completes
        } else if (event.payload === 'logging_out') {
          console.log("Session logging out, waiting for cleanup...");
          // Don't do anything yet, wait for 'disconnected'
        }
      });
    };

    if (isAuthenticated) {
      setupListener();
    }

    return () => {
      if (unlistenStatus) unlistenStatus();
    };
  }, [isAuthenticated]);

  const initWhatsAppSession = async () => {
    try {
      console.log("Auto-initializing WhatsApp session...");
      const result = await invoke<string>("init_session");
      console.log("Session init result:", result);

      // Check actual status after init
      const status = await invoke<string>("check_session_status");
      console.log("Session status:", status);

      if (status === "connected") {
        setHasAccounts(true);
        setCurrentSessionId("native");
      } else {
        // Not connected yet (waiting for QR scan), show QR page
        setHasAccounts(false);
        setCurrentSessionId(null);
      }
    } catch (err) {
      console.error("Failed to init session:", err);
      setHasAccounts(false);
      setCurrentSessionId(null);
    }
  };

  const checkActiveSessions = async () => {
    try {
      const status = await invoke<string>("check_session_status");
      if (status === "connected") {
        setHasAccounts(true);
        setCurrentSessionId("native"); // Use a placeholder ID for native session
      } else {
        setHasAccounts(false);
        setCurrentSessionId(null);
      }
    } catch (err) {
      console.error("Failed to check sessions:", err);
      setHasAccounts(false);
    }
  };

  const handleLoginSuccess = () => {
    setIsAuthenticated(true);
    const expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() + 30);

    localStorage.setItem(AUTH_TOKEN_KEY, "valid_token_mock");
    localStorage.setItem(AUTH_EXPIRY_KEY, expiryDate.getTime().toString());

    checkActiveSessions();
  };

  const handleAccountAdded = () => {
    setHasAccounts(true);
    // Refresh to get the new session ID
    checkActiveSessions();
  };

  if (isLoadingAuth) {
    return <div className="flex h-screen items-center justify-center">Loading...</div>;
  }

  if (!isAuthenticated) {
    return <Login onLoginSuccess={handleLoginSuccess} />;
  }

  return (
    <>
      <AddAccountDialog
        open={showAddAccount}
        onOpenChange={setShowAddAccount}
        onSuccess={handleAccountAdded}
      />

      {!hasAccounts || !currentSessionId ? (
        <NoAccountsPlaceholder onAddAccount={() => setShowAddAccount(true)} />
      ) : (
        <div className="flex h-screen w-full overflow-hidden bg-background">
          <ChatSidebar
            sessionId={currentSessionId}
            selectedId={selectedChatId}
            onSelect={(id, name) => {
              setSelectedChatId(id);
              setSelectedChatName(name);
            }}
          />
          {selectedChatId ? (
            <ChatWindow
              sessionId={currentSessionId}
              chatId={selectedChatId}
              chatName={selectedChatName}
            />
          ) : (
            <div className="flex-1 flex items-center justify-center bg-slate-50 dark:bg-slate-900/50">
              <p className="text-muted-foreground">Select a chat to start messaging</p>
            </div>
          )}
        </div>
      )}
    </>
  );
}

export default App;

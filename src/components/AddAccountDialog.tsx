import { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Loader2 } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

interface AddAccountDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
}

export function AddAccountDialog({ open, onOpenChange, onSuccess }: AddAccountDialogProps) {
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("initializing");

  useEffect(() => {
    if (!open) {
      setQrCode(null);
      setStatus("initializing");
      return;
    }

    let unlistenQr: () => void;
    let unlistenStatus: () => void;

    const startSession = async () => {
      try {
        setStatus("connecting");

        // Listen for QR code events from Rust
        unlistenQr = await listen<string>('qr_code', (event) => {
          console.log('QR Received:', event.payload);
          setQrCode(event.payload);
          setStatus("scan_qr");
        });

        // Listen for connection status
        unlistenStatus = await listen<string>('session_status', (event) => {
          console.log('Status:', event.payload);
          setStatus(event.payload);
          if (event.payload === 'connected') {
            onSuccess();
            onOpenChange(false);
          }
        });

        // Initialize session in backend
        await invoke("init_session");

      } catch (error) {
        console.error("Failed to start session:", error);
        setStatus(`Error: ${String(error)}`);
      }
    };

    startSession();

    return () => {
      if (unlistenQr) unlistenQr();
      if (unlistenStatus) unlistenStatus();
    };
  }, [open, onSuccess, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Link WhatsApp Account</DialogTitle>
          <DialogDescription>
            Open WhatsApp on your phone, go to Settings {">"} Linked Devices {">"} Link a Device, and scan the QR code below.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col items-center justify-center p-6 space-y-4">
          {status === "connecting" || status === "initializing" ? (
            <div className="flex flex-col items-center gap-2">
              <Loader2 className="h-8 w-8 animate-spin text-primary" />
              <p className="text-sm text-muted-foreground">Generating QR Code...</p>
            </div>
          ) : status === "logging_out" || status === "session_invalid" ? (
            <div className="flex flex-col items-center gap-2">
              <Loader2 className="h-8 w-8 animate-spin text-orange-500" />
              <p className="text-sm text-muted-foreground">Cleaning up previous session...</p>
              <p className="text-xs text-muted-foreground">Please wait, QR code will appear shortly</p>
            </div>
          ) : status === "disconnected" ? (
            <div className="flex flex-col items-center gap-2">
              <Loader2 className="h-8 w-8 animate-spin text-primary" />
              <p className="text-sm text-muted-foreground">Reconnecting...</p>
            </div>
          ) : status === "scan_qr" && qrCode ? (
            <div className="bg-white p-4 rounded-lg shadow-sm">
              <QRCodeSVG value={qrCode} size={256} />
            </div>
          ) : status === "connected" ? (
            <div className="text-green-600 font-medium">Successfully Connected!</div>
          ) : (
            <div className="flex flex-col items-center gap-2">
              <div className="text-red-500 font-medium">Failed to generate QR code</div>
              <p className="text-xs text-muted-foreground">Backend Error</p>
              <p className="text-xs text-muted-foreground">Error details: {status}</p>
            </div>
          )}

          <div className="text-xs text-muted-foreground text-center max-w-xs">
            Status: <span className="font-mono">{status}</span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

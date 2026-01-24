import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PlusCircle, Smartphone } from "lucide-react";

interface NoAccountsPlaceholderProps {
  onAddAccount: () => void;
}

export function NoAccountsPlaceholder({ onAddAccount }: NoAccountsPlaceholderProps) {
  return (
    <div className="flex items-center justify-center h-screen bg-slate-50 dark:bg-slate-900/50 p-4">
      <Card className="w-full max-w-md text-center">
        <CardHeader className="space-y-4 flex flex-col items-center">
          <div className="h-20 w-20 rounded-full bg-primary/10 flex items-center justify-center mb-2">
            <Smartphone className="h-10 w-10 text-primary" />
          </div>
          <CardTitle className="text-2xl">No WhatsApp Connected</CardTitle>
          <CardDescription>
            You haven't connected any WhatsApp account yet. Connect one to start managing your chats.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button onClick={onAddAccount} className="w-full sm:w-auto" size="lg">
            <PlusCircle className="mr-2 h-5 w-5" />
            Add WhatsApp Account
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

import { useState } from "react";
import { Login } from "./components/Login";
import "./App.css";

function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  if (!isAuthenticated) {
    return <Login onLoginSuccess={() => setIsAuthenticated(true)} />;
  }

  return (
    <div className="min-h-screen bg-background text-foreground p-8">
      <header className="mb-8">
        <h1 className="text-3xl font-bold text-primary">Omni Channel Dashboard</h1>
        <p className="text-muted-foreground">Welcome back, Superadmin.</p>
      </header>
      <main>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="p-6 rounded-lg border bg-card text-card-foreground shadow-sm">
            <h3 className="font-semibold mb-2">WhatsApp Status</h3>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-green-500"></span>
              <span>Connected via Baileys</span>
            </div>
          </div>
          {/* More dashboard items would go here */}
        </div>
      </main>
    </div>
  );
}

export default App;

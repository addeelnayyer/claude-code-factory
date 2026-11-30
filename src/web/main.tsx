import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import "./index.css";
import { closeClearedNotifications, followNotificationClicks, resubscribe } from "./push.ts";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TooltipProvider>
      <App />
    </TooltipProvider>
  </StrictMode>,
);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").then(resubscribe).catch(e => console.error("Push:", e)));
  followNotificationClicks();
  closeClearedNotifications();
}

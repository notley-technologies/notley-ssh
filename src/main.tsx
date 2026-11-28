import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ThemeProvider } from "@/components/theme-provider"
import App from "./App"
import "./index.css"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider defaultTheme="dark">
      <TooltipProvider delayDuration={400}>
        <App />
        <Toaster position="bottom-right" closeButton duration={3500} visibleToasts={3} />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>
)

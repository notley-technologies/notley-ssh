import { KeyRound, Lock, Network, Palette, Search, Settings2, ShieldCheck, SquareTerminal } from "lucide-react"
import { useEffect } from "react"
import { CommandPalette, openPalette } from "@/components/command-palette"
import { HostFlyout } from "@/components/host-flyout"
import { ImportConfigFlyout } from "@/components/import-config"
import { AppearancePage } from "@/components/pages/appearance"
import { FleetPage } from "@/components/pages/fleet"
import { KeysPage } from "@/components/pages/keys"
import { SettingsPage } from "@/components/pages/settings"
import { VaultPage } from "@/components/pages/vault"
import { ReferenceFlyout } from "@/components/reference-flyout"
import { SessionFlyout } from "@/components/session-flyout"
import { SnippetsFlyout } from "@/components/snippets-flyout"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Workspace } from "@/components/workspace"
import { api } from "@/lib/api"
import { restoreWorkspace, startWorkspaceAutosave } from "@/lib/workspace"
import { useAiProviders } from "@/lib/ai"
import { useShortcuts } from "@/lib/shortcuts"
import { useApp, type View } from "@/lib/store"
import { cn } from "@/lib/utils"

const NAV: { view: View; label: string; icon: typeof SquareTerminal }[] = [
  { view: "workspace", label: "Sessions", icon: SquareTerminal },
  { view: "fleet", label: "Run on hosts", icon: Network },
  { view: "keys", label: "SSH keys", icon: KeyRound },
  { view: "vault", label: "Vault", icon: ShieldCheck },
  { view: "appearance", label: "Appearance", icon: Palette },
  { view: "settings", label: "Settings", icon: Settings2 },
]

export function Shell() {
  const view = useApp((s) => s.view)
  const setView = useApp((s) => s.setView)
  useShortcuts()

  useEffect(() => {
    useApp
      .getState()
      .loadData()
      .then(() => restoreWorkspace())
      .catch(() => {})
    startWorkspaceAutosave()
    useAiProviders.getState().load()
  }, [])

  return (
    <div className="flex h-full bg-background text-foreground">
      <nav className="flex w-12 shrink-0 flex-col items-center gap-1 border-r bg-sidebar py-2">
        {NAV.map((n) => (
          <Tooltip key={n.view}>
            <TooltipTrigger asChild>
              <button
                onClick={() => setView(n.view)}
                aria-label={n.label}
                aria-current={view === n.view}
                className={cn(
                  "relative grid size-9 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground",
                  view === n.view && "bg-sidebar-accent text-foreground"
                )}
              >
                {view === n.view && <span className="absolute top-2 bottom-2 -left-1.5 w-0.5 rounded-full bg-signal" />}
                <n.icon className="size-[18px]" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{n.label}</TooltipContent>
          </Tooltip>
        ))}
        <div className="flex-1" />
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              aria-label="Command palette"
              onClick={openPalette}
              className="grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
            >
              <Search className="size-[18px]" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">Command palette (Ctrl+Shift+P)</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              aria-label="Lock vault"
              onClick={() => api.vaultLock().finally(() => useApp.getState().locked())}
              className="grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
            >
              <Lock className="size-[18px]" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">Lock the vault (sessions stay open)</TooltipContent>
        </Tooltip>
      </nav>
      <main className="min-w-0 flex-1">
        {view === "workspace" && <Workspace />}
        {view === "fleet" && <FleetPage />}
        {view === "keys" && <KeysPage />}
        {view === "vault" && <VaultPage />}
        {view === "appearance" && <AppearancePage />}
        {view === "settings" && <SettingsPage />}
      </main>
      <ReferenceFlyout />
      <HostFlyout />
      <SessionFlyout />
      <SnippetsFlyout />
      <ImportConfigFlyout />
      <CommandPalette />
    </div>
  )
}

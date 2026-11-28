import { AiSettings } from "@/components/ai-settings"
import { Page, Row, Section } from "@/components/pages/page"
import { SelectMenu } from "@/components/notley/select-menu"
import { Kbd } from "@/components/ui/kbd"
import { Switch } from "@/components/ui/switch"
import { useSettings, type Settings } from "@/lib/settings"
import { SHORTCUTS } from "@/lib/shortcuts"
import { checkForUpdate, feedConfigured, installUpdate, openConnections, useUpdates } from "@/lib/updates"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useEffect, useState } from "react"

function Toggle({ k, label, hint, disabled }: { k: keyof Settings; label: string; hint?: string; disabled?: boolean }) {
  const v = useSettings((s) => s[k]) as boolean
  return (
    <Row label={label} hint={hint}>
      <Switch checked={v} disabled={disabled} onCheckedChange={(x) => useSettings.getState().set({ [k]: x } as Partial<Settings>)} />
    </Row>
  )
}

export function SettingsPage() {
  const s = useSettings()
  return (
    <Page title="Settings">
      <Section title="Command assistant" intro="Explains commands as you type, suggests completions, and offers fixes. Everything runs on this computer.">
        <div className="rounded-md border bg-card px-4">
          <Toggle k="assistEnabled" label="Turn on the assistant" />
          <Toggle k="assistBar" label="Explanation bar" hint="Shows what each part of the command does, under the terminal." disabled={!s.assistEnabled} />
          <Toggle k="assistGhost" label="Inline suggestions" hint="Grey text from your history. Press → to accept." disabled={!s.assistEnabled} />
          <Toggle k="assistFixes" label="Suggest fixes" hint="Typos, missing sudo, missing -p or -r, and more. Alt+Enter applies." disabled={!s.assistEnabled} />
          <Toggle
            k="assistRemoteMan"
            label="Use the server's man pages"
            hint="Reads man pages and the list of installed commands over a second channel of the same connection."
            disabled={!s.assistEnabled}
          />
        </div>
      </Section>

      <AiSettings />

      <Section title="Terminal">
        <div className="rounded-md border bg-card px-4">
          <Row label="Scrollback" hint="Lines kept per terminal.">
            <SelectMenu
              className="w-36"
              value={String(s.scrollback)}
              onValueChange={(v) => s.set({ scrollback: Number(v) })}
              options={[1000, 5000, 10000, 50000, 100000].map((n) => ({ value: String(n), label: n.toLocaleString() }))}
            />
          </Row>
          <Toggle k="copyOnSelect" label="Copy on select" />
          <Toggle k="rightClickPaste" label="Right-click to paste" hint="Right-click copies the selection if there is one, otherwise pastes." />
          <Toggle k="confirmMultilinePaste" label="Confirm multi-line pastes" hint="Each pasted line runs as a command." />
          <Toggle k="statsBar" label="Server stats bar" hint="Load, memory, disk and uptime under each terminal (Linux servers)." />
          <Toggle
            k="readableColors"
            label="Keep text readable"
            hint="Adjusts a program's text color when it's too close to its background, like ls's blue on green for shared folders."
          />
          <Toggle k="highlightKeywords" label="Highlight output" hint="Colors errors, warnings, successes and IP addresses in plain output. Programs' own colors are left alone." />
          <Toggle k="autoReconnect" label="Reconnect automatically" hint="When a connection drops, retry after 2, 5, 10, 20 and 30 seconds." />
          <Toggle k="restoreTabs" label="Reopen tabs at startup" hint="Your tabs, layouts and hosts come back after you unlock the vault." />
          <Toggle k="pingHosts" label="Check hosts are reachable" hint="Shows a dot and response time next to saved hosts, checked every minute." />
          <Toggle k="notifyLongCommands" label="Notify when long commands finish" hint="Only when you're looking at another tab or app." />
          {s.notifyLongCommands && (
            <Row label="Long means at least">
              <SelectMenu
                className="w-36"
                value={String(s.notifyAfterSeconds)}
                onValueChange={(v) => s.set({ notifyAfterSeconds: Number(v) })}
                options={[5, 15, 30, 60, 300].map((n) => ({ value: String(n), label: n < 60 ? `${n} seconds` : `${n / 60} minute${n > 60 ? "s" : ""}` }))}
              />
            </Row>
          )}
          <Toggle k="webgl" label="GPU rendering" hint="Faster with lots of output. Turn off if text looks wrong." />
        </div>
      </Section>

      <UpdatesSection />

      <Section title="Keyboard shortcuts">
        <div className="grid gap-x-8 rounded-md border bg-card px-4 py-2 md:grid-cols-2">
          {SHORTCUTS.map((x) => (
            <div key={x.keys} className="flex items-center justify-between gap-4 border-b py-2 text-sm last:border-b-0">
              <span className="text-muted-foreground">{x.what}</span>
              <Kbd>{x.keys}</Kbd>
            </div>
          ))}
        </div>
      </Section>
    </Page>
  )
}

function UpdatesSection() {
  const u = useUpdates()
  const [version, setVersion] = useState("")
  useEffect(() => {
    import("@tauri-apps/api/app").then((m) => m.getVersion()).then(setVersion).catch(() => {})
    feedConfigured()
  }, [])
  const open = u.available ? openConnections() : 0
  return (
    <Section title="Updates">
      <div className="rounded-md border bg-card px-4">
        <Row
          label={`Notley SSH ${version}`}
          hint={
            u.configured === false
              ? "This build has no update feed configured, so it can't check for new versions."
              : u.available
                ? `Version ${u.available.version} is available.${open ? ` Installing restarts the app and closes ${open} open connection${open > 1 ? "s" : ""}.` : ""}`
                : u.lastChecked
                  ? `Up to date. Checked ${new Date(u.lastChecked).toLocaleTimeString()}.`
                  : "Updates are signed; only ones signed by Notley are installed."
          }
        >
          {u.available ? (
            <Button size="sm" variant="signal" disabled={u.progress !== null} onClick={() => void installUpdate()}>
              {u.progress !== null ? (
                <>
                  <Spinner /> {Math.floor(u.progress * 100)}%
                </>
              ) : (
                "Install and restart"
              )}
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={u.checking || u.configured === false} onClick={() => void checkForUpdate(false)}>
              {u.checking && <Spinner />} Check now
            </Button>
          )}
        </Row>
        <Toggle k="autoUpdate" label="Check for updates automatically" hint="Shortly after starting, then every six hours. You choose when to install." disabled={u.configured === false} />
        {u.error && <p className="pb-3 text-xs text-destructive">{u.error}</p>}
        {u.available?.notes && <p className="pb-3 text-xs whitespace-pre-wrap text-muted-foreground selectable">{u.available.notes}</p>}
      </div>
    </Section>
  )
}

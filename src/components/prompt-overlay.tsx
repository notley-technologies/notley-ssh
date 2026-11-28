import { ClipboardPaste, KeyRound, ShieldAlert, ShieldQuestion, UserRound } from "lucide-react"
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { getSession, useSessions } from "@/lib/session"
import { useApp } from "@/lib/store"

function Card({ children, tone }: { children: React.ReactNode; tone?: "danger" }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-[45] flex justify-center p-4">
      <div
        className={
          "pointer-events-auto w-full max-w-md rounded-lg border bg-popover p-4 text-sm text-popover-foreground shadow-xl " +
          (tone === "danger" ? "border-destructive/60" : "")
        }
      >
        {children}
      </div>
    </div>
  )
}

/**
 * Prompts shown inside the pane (never as a modal): host key checks, password,
 * username, and the multi-line paste guard.
 */
export function PromptOverlay({ sessionId }: { sessionId: string }) {
  const prompt = useSessions((s) => s.meta[sessionId]?.prompt ?? null)
  const target = useSessions((s) => s.meta[sessionId]?.target)
  const pendingPaste = useSessions((s) => s.meta[sessionId]?.pendingPaste ?? null)
  const pendingRaw = useSessions((s) => !!s.meta[sessionId]?.pendingRaw)
  const [value, setValue] = useState("")
  const [save, setSave] = useState(false)
  const session = getSession(sessionId)

  useEffect(() => {
    setValue("")
    setSave(false)
  }, [prompt])

  if (pendingPaste !== null) {
    const lines = pendingPaste.split(/\r|\n/).filter((l, i, a) => l || i < a.length - 1)
    const prod = !!target?.production
    const verb = pendingRaw ? "Send" : "Paste"
    return (
      <Card tone={prod ? "danger" : undefined}>
        <div className="mb-2 flex items-center gap-2 font-medium">
          {prod ? <ShieldAlert className="size-4 text-destructive" /> : <ClipboardPaste className="size-4" />}
          {prod ? `${verb} to production host ${target?.name}?` : `${verb} ${lines.length} lines?`}
        </div>
        <p className="mb-2 text-muted-foreground">
          {prod
            ? "This host is marked as production. Check what's about to run."
            : "Each line runs as a command when it's pasted."}
        </p>
        <pre className="selectable mb-3 max-h-36 overflow-auto rounded-md bg-muted p-2 font-mono text-xs">
          {lines.slice(0, 12).join("\n")}
          {lines.length > 12 ? `\n… ${lines.length - 12} more` : ""}
        </pre>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => session?.confirmPaste(false)}>
            Cancel
          </Button>
          <Button size="sm" variant={prod ? "destructive" : "default"} autoFocus={!prod} onClick={() => session?.confirmPaste(true)}>
            {verb}
          </Button>
        </div>
      </Card>
    )
  }

  if (!prompt || !session) return null

  if (prompt.type === "hostKey") {
    const changed = prompt.status === "changed"
    return (
      <Card tone={changed ? "danger" : undefined}>
        <div className="mb-2 flex items-center gap-2 font-medium">
          {changed ? <ShieldAlert className="size-4 text-destructive" /> : <ShieldQuestion className="size-4" />}
          {changed ? "The host key has changed" : "First connection to this host"}
        </div>
        <p className="mb-3 text-muted-foreground">
          {changed
            ? `${prompt.host} is presenting a different key than last time. This can mean the server was reinstalled, or that someone is intercepting the connection.`
            : `Check that this fingerprint matches ${prompt.host}${prompt.host !== target?.address ? " (a jump host)" : ""} before trusting it.`}
        </p>
        <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Key type</dt>
          <dd className="font-mono">{prompt.algorithm}</dd>
          {changed && prompt.previousFingerprint && (
            <>
              <dt className="text-muted-foreground">Saved</dt>
              <dd className="font-mono break-all line-through decoration-destructive">{prompt.previousFingerprint}</dd>
            </>
          )}
          <dt className="text-muted-foreground">{changed ? "Now" : "Fingerprint"}</dt>
          <dd className="selectable font-mono break-all">{prompt.fingerprint}</dd>
        </dl>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => session.respond({ kind: "hostKey", accept: false, save: false })}>
            Cancel
          </Button>
          {!changed && (
            <Button variant="outline" size="sm" onClick={() => session.respond({ kind: "hostKey", accept: true, save: false })}>
              Connect once
            </Button>
          )}
          <Button
            size="sm"
            variant={changed ? "destructive" : "default"}
            autoFocus={!changed}
            onClick={() => session.respond({ kind: "hostKey", accept: true, save: true })}
          >
            {changed ? "Replace the saved key" : "Trust and connect"}
          </Button>
        </div>
      </Card>
    )
  }

  const isPassword = prompt.type === "passwordPrompt"
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (isPassword) {
      session.respond({ kind: "password", password: value, save })
      if (save) setTimeout(() => useApp.getState().loadData().catch(() => {}), 1500)
    } else session.respond({ kind: "username", username: value })
    setValue("")
  }
  const cancel = () =>
    session.respond(isPassword ? { kind: "password", password: null, save: false } : { kind: "username", username: null })

  return (
    <Card>
      <form onSubmit={submit}>
        <div className="mb-3 flex items-center gap-2 font-medium">
          {isPassword ? <KeyRound className="size-4" /> : <UserRound className="size-4" />}
          {prompt.message}
        </div>
        <Input
          autoFocus
          type={isPassword ? "password" : "text"}
          placeholder={isPassword ? "Password" : "Username"}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && cancel()}
          autoComplete="off"
          spellCheck={false}
        />
        {isPassword && prompt.canSave && (
          <label className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
            <Switch checked={save} onCheckedChange={setSave} size="sm" />
            Save in the vault for this host
          </label>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={cancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={isPassword ? false : !value.trim()}>
            {isPassword ? "Log in" : "Continue"}
          </Button>
        </div>
      </form>
    </Card>
  )
}

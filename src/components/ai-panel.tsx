import { CornerDownLeft, Copy, Play, Settings2, ShieldAlert, Sparkles, Square, TextCursorInput, X } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Spinner } from "@/components/ui/spinner"
import { closeAi, extractCommand, isRisky, runAi, setAiInput, setAiMode, useAi, type AiMode } from "@/lib/ai"
import { api } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { getSession } from "@/lib/session"
import { useApp } from "@/lib/store"
import { cn } from "@/lib/utils"

const MODES: { id: AiMode; label: string; placeholder: string }[] = [
  { id: "command", label: "Command", placeholder: "Describe what you want to do, e.g. find files over 1 GB changed this week" },
  { id: "explain", label: "Explain last", placeholder: "Optional: what do you want to know about the last command?" },
  { id: "ask", label: "Question", placeholder: "Ask anything about this system or a command" },
]

/** Render text with fenced code blocks. */
function Answer({ text }: { text: string }) {
  const parts = text.split(/(```[\w-]*\n[\s\S]*?(?:```|$))/g).filter(Boolean)
  return (
    <div className="selectable space-y-2 text-sm leading-relaxed">
      {parts.map((p, i) => {
        const code = p.match(/^```[\w-]*\n([\s\S]*?)(?:```)?$/)
        if (code)
          return (
            <pre key={i} className="overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-sm whitespace-pre-wrap">
              {code[1].replace(/\n$/, "")}
            </pre>
          )
        return (
          <p key={i} className="whitespace-pre-wrap text-muted-foreground">
            {p.trim()}
          </p>
        )
      })}
    </div>
  )
}

export function AiPanel({ sessionId }: { sessionId: string }) {
  const st = useAi((s) => s.bySession[sessionId])
  const [showSent, setShowSent] = useState(false)
  if (!st?.open) return null
  const mode = MODES.find((m) => m.id === st.mode)!
  const command = st.mode !== "ask" || st.status === "done" ? extractCommand(st.text) : null
  const lines = command?.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#")) ?? []
  const risky = command ? isRisky(command) : false
  const session = getSession(sessionId)

  const insert = () => {
    if (!command || lines.length !== 1) return
    session?.applyFix(lines[0])
    closeAi(sessionId)
  }
  const run = () => {
    if (!lines.length || !session) return
    session.applyFix(lines[0], false)
    session.send("\r")
    for (const l of lines.slice(1)) session.send(l + "\r")
    closeAi(sessionId)
  }

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[45] flex justify-center p-3">
      <div
        className="pointer-events-auto flex max-h-[70%] w-full max-w-2xl flex-col rounded-lg border bg-popover text-popover-foreground shadow-2xl"
        onKeyDown={(e) => {
          if (e.key === "Escape") closeAi(sessionId)
        }}
      >
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <Sparkles className="size-4 text-signal-text" />
          <div className="flex gap-0.5 rounded-md bg-muted p-0.5">
            {MODES.map((m) => (
              <button
                key={m.id}
                onClick={() => setAiMode(sessionId, m.id)}
                className={cn("rounded-sm px-2 py-0.5 text-xs text-muted-foreground", st.mode === m.id && "bg-background text-foreground shadow-xs")}
              >
                {m.label}
              </button>
            ))}
          </div>
          {st.provider && <span className="truncate font-mono text-xs text-muted-foreground">{st.provider}</span>}
          <button aria-label="Close" onClick={() => closeAi(sessionId)} className="ml-auto grid size-6 place-items-center rounded-sm text-muted-foreground hover:bg-muted">
            <X className="size-3.5" />
          </button>
        </div>
        <form
          className="flex items-end gap-2 border-b px-3 py-2"
          onSubmit={(e) => {
            e.preventDefault()
            runAi(sessionId)
          }}
        >
          <textarea
            autoFocus
            rows={1}
            value={st.input}
            onChange={(e) => setAiInput(sessionId, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault()
                runAi(sessionId)
              }
            }}
            placeholder={mode.placeholder}
            className="max-h-32 min-h-8 flex-1 resize-none bg-transparent py-1.5 text-sm outline-none"
            spellCheck
          />
          {st.status === "running" ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                if (st.token) api.aiCancel(st.token).catch(() => {})
              }}
            >
              <Square /> Stop
            </Button>
          ) : (
            <Button type="submit" size="sm" disabled={st.mode !== "explain" && !st.input.trim()}>
              <CornerDownLeft /> {st.mode === "explain" ? "Explain" : "Ask"}
            </Button>
          )}
        </form>
        {(st.status !== "idle" || st.error) && (
          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
            {st.status === "running" && !st.text && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner /> Thinking…
              </div>
            )}
            {st.error && (
              <div className="space-y-2 text-sm">
                <p className="text-destructive">{st.error}</p>
                {/Settings|provider/i.test(st.error) && (
                  <Button size="xs" variant="outline" onClick={() => useApp.getState().setView("settings")}>
                    <Settings2 /> AI settings
                  </Button>
                )}
              </div>
            )}
            {st.text && <Answer text={st.text} />}
            {command && st.status === "done" && (
              <div className="mt-3 space-y-2">
                {risky && (
                  <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs">
                    <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                    This command can delete data, change many files, restart the machine, or run a downloaded script. Read it before you run it.
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" onClick={insert} disabled={lines.length !== 1} title={lines.length > 1 ? "Multi-line commands can only be run" : undefined}>
                    <TextCursorInput /> Insert
                  </Button>
                  <Button size="sm" variant={risky ? "destructive" : "default"} onClick={run}>
                    <Play /> Run{lines.length > 1 ? ` ${lines.length} lines` : ""}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => copyText(command)}>
                    <Copy /> Copy
                  </Button>
                  <span className="ml-auto text-xs text-muted-foreground">
                    Insert puts it at your prompt without running it
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
        <div className="flex items-center gap-2 border-t px-3 py-1.5 text-xs text-muted-foreground">
          <Kbd>Enter</Kbd> ask · <Kbd>Esc</Kbd> close
          {st.sent && (
            <button className="ml-auto underline-offset-2 hover:underline" onClick={() => setShowSent(!showSent)}>
              {showSent ? "Hide what was sent" : "What was sent?"}
            </button>
          )}
        </div>
        {showSent && st.sent && <pre className="selectable max-h-40 overflow-auto border-t bg-muted/50 px-3 py-2 font-mono text-xs whitespace-pre-wrap">{st.sent}</pre>}
      </div>
    </div>
  )
}

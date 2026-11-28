import { BookOpen, Bot, Sparkles, Wand2 } from "lucide-react"
import { aiFromPrompt, explainLast } from "@/lib/ai"
import { useSettings } from "@/lib/settings"
import type { Part } from "@/assist/engine"
import { Kbd } from "@/components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { openReference } from "@/components/reference-flyout"
import { getSession, useSessions } from "@/lib/session"
import { cn } from "@/lib/utils"

const ROLE_STYLE: Partial<Record<Part["role"], string>> = {
  command: "text-foreground font-semibold",
  wrapper: "text-signal-text font-semibold",
  subcommand: "text-foreground font-semibold",
  option: "text-[color-mix(in_oklab,var(--signal)_55%,var(--foreground))]",
  value: "text-muted-foreground italic",
  arg: "text-muted-foreground",
  operator: "text-muted-foreground",
  redirect: "text-muted-foreground",
  env: "text-muted-foreground",
  "unknown-option": "text-destructive underline decoration-dotted",
  "unknown-command": "text-destructive underline decoration-dotted",
}

/** Live explanation of the line being typed, plus fixes. */
export function AssistBar({ sessionId }: { sessionId: string }) {
  const a = useSessions((s) => s.assist[sessionId])
  const status = useSessions((s) => s.meta[sessionId]?.status)
  const session = getSession(sessionId)
  const aiOn = useSettings((s) => s.aiEnabled)
  if (status !== "connected") return null
  const fix = a?.fix ?? (a && !a.line.trim() ? a.outputFix : null)
  const showParts = a?.active && a.parts.length > 0

  return (
    <div className="flex h-8 shrink-0 items-center gap-2 border-t bg-sidebar px-2 text-xs">
      <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto whitespace-nowrap [scrollbar-width:none]">
        {showParts ? (
          a.parts.map((p, i) => (
            <Tooltip key={i}>
              <TooltipTrigger asChild>
                <button
                  className="flex max-w-80 min-w-0 items-baseline gap-1.5 rounded-sm px-1 py-0.5 hover:bg-muted"
                  onClick={() => {
                    const cmd = p.spec ? p : [...a.parts.slice(0, i + 1)].reverse().find((x) => x.spec || x.role === "command")
                    if (cmd?.path) openReference(sessionId, cmd.path, cmd.spec)
                  }}
                >
                  <code className={cn("font-mono", ROLE_STYLE[p.role])}>{p.text.length > 28 ? p.text.slice(0, 27) + "…" : p.text}</code>
                  <span className="truncate text-muted-foreground">{p.desc}</span>
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-sm">
                <div className="font-mono">{p.title}</div>
                <div className="opacity-80">{p.desc}</div>
                {(p.spec || p.role === "command") && <div className="mt-1 opacity-60">Click for the full reference</div>}
              </TooltipContent>
            </Tooltip>
          ))
        ) : a?.loadingMan ? (
          <span className="text-muted-foreground">Reading the server's man page…</span>
        ) : (
          <span className="text-muted-foreground">
            Type a command to see what each part does · <Kbd>Ctrl</Kbd>
            <Kbd className="ml-0.5">Space</Kbd> suggestions · <Kbd>→</Kbd> accept
          </span>
        )}
      </div>
      {fix && (
        <button
          onClick={() => session?.applyFix(fix.command)}
          className="flex max-w-[45%] shrink-0 items-center gap-1.5 rounded-sm bg-signal-subtle px-2 py-0.5 text-left hover:bg-signal/25"
          title={fix.reason}
        >
          <Wand2 className="size-3.5 shrink-0 text-signal-text" />
          <span className="truncate text-muted-foreground">{fix.reason}:</span>
          <code className="truncate font-mono text-foreground">{fix.command}</code>
          <Kbd className="shrink-0">Alt+Enter</Kbd>
        </button>
      )}
      {aiOn && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              aria-label="Ask AI"
              className="flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => (a?.outputFix && !a.line.trim() ? explainLast(sessionId) : aiFromPrompt(sessionId))}
            >
              <Bot className="size-3.5" />
              <span className="text-xs">{a?.outputFix && !a.line.trim() ? "Explain" : "Ask AI"}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent>
            {a?.outputFix && !a.line.trim() ? "Explain what went wrong with the last command" : "Turn what you typed into a command (Ctrl+Shift+A)"}
          </TooltipContent>
        </Tooltip>
      )}
      {showParts && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              aria-label="Reference"
              className="grid size-6 shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => {
                const cmd = a.parts.find((p) => p.role === "command" || p.role === "wrapper")
                const sub = [...a.parts].reverse().find((p) => p.role === "subcommand")
                const pick = sub ?? cmd
                if (pick?.path) openReference(sessionId, pick.path, pick.spec)
              }}
            >
              <BookOpen className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent>Full reference</TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}

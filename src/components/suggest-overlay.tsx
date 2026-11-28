import { useSessions, getSession } from "@/lib/session"
import { useSettings } from "@/lib/settings"
import { fontFamily } from "@/lib/fonts"
import { cn } from "@/lib/utils"

const KIND_LABEL = { history: "hist", command: "cmd", option: "opt", subcommand: "sub" } as const

/** Grey fish-style suggestion at the cursor, and the Ctrl+Space menu. */
export function SuggestOverlay({ sessionId }: { sessionId: string }) {
  const a = useSessions((s) => s.assist[sessionId])
  const fontId = useSettings((s) => s.fontId)
  const customFont = useSettings((s) => s.customFont)
  const fontSize = useSettings((s) => s.fontSize)
  const fg = useSettings((s) => s.theme().term.foreground)
  if (!a) return null
  const family = fontFamily(fontId, customFont)
  return (
    <>
      {a.ghost && a.ghostPos && (
        <div
          className="ghost-text"
          style={{
            left: a.ghostPos.x,
            top: a.ghostPos.y,
            fontFamily: family,
            fontSize,
            color: fg,
            lineHeight: `${a.ghostPos.h}px`,
          }}
        >
          {a.ghost}
        </div>
      )}
      {a.menu && a.menuPos && (
        <div
          className="absolute z-[45] max-h-72 w-[min(460px,90%)] overflow-auto rounded-md border bg-popover p-1 text-xs shadow-xl"
          style={{ left: Math.max(4, a.menuPos.x - 4), top: a.menuPos.y + a.menuPos.h + 2 }}
        >
          {a.menu.map((c, i) => (
            <button
              key={c.kind + c.insert}
              onMouseDown={(e) => {
                e.preventDefault()
                const s = getSession(sessionId)
                s?.acceptCompletion(c)
                s?.focus()
              }}
              className={cn(
                "flex w-full items-baseline gap-2 rounded-sm px-2 py-1 text-left",
                i === a.menuIndex ? "bg-muted text-foreground" : "text-muted-foreground"
              )}
            >
              <span className="w-7 shrink-0 font-mono text-xs text-muted-foreground/70 uppercase">{KIND_LABEL[c.kind]}</span>
              <span className="shrink-0 font-mono text-foreground">{c.label}</span>
              {c.detail && <span className="truncate">{c.detail}</span>}
            </button>
          ))}
          <div className="border-t px-2 pt-1 pb-0.5 text-xs text-muted-foreground">↑↓ choose · Enter or Tab to insert · Esc to close</div>
        </div>
      )}
    </>
  )
}

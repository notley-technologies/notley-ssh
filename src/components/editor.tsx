import { FileText, RotateCw, Save, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Spinner } from "@/components/ui/spinner"
import { closePane } from "@/lib/actions"
import { dirtyPanes } from "@/lib/dirty"
import { api, errorMessage } from "@/lib/api"
import { fontFamily } from "@/lib/fonts"
import { getSession, useSessions } from "@/lib/session"
import { useSettings } from "@/lib/settings"

export function EditorView({ tabId, paneId, sessionId, path }: { tabId: string; paneId: string; sessionId: string; path: string }) {
  const status = useSessions((s) => s.meta[sessionId]?.status)
  const host = useSessions((s) => s.meta[sessionId]?.target.name)
  const s = useSettings()
  const term = s.theme().term
  const [text, setText] = useState("")
  const [original, setOriginal] = useState<string | null>(null)
  const [crlf, setCrlf] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [scroll, setScroll] = useState(0)
  const [height, setHeight] = useState(400)
  const area = useRef<HTMLTextAreaElement>(null)
  const dirty = original !== null && text !== original
  const name = path.split("/").pop() || path
  const lineHeight = Math.round(s.fontSize * 1.5)

  useEffect(() => {
    if (dirty) dirtyPanes.add(paneId)
    else dirtyPanes.delete(paneId)
    return () => {
      dirtyPanes.delete(paneId)
    }
  }, [dirty, paneId])

  const load = useCallback(async () => {
    const id = getSession(sessionId)?.backendId
    if (!id) return setError("The session isn't connected.")
    setLoading(true)
    setError(null)
    try {
      const raw = await api.readRemoteText(id, path)
      const hasCrlf = raw.includes("\r\n")
      const normalized = hasCrlf ? raw.replace(/\r\n/g, "\n") : raw
      setCrlf(hasCrlf)
      setText(normalized)
      setOriginal(normalized)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [sessionId, path])

  useEffect(() => {
    if (status === "connected" && original === null) load()
  }, [status, original, load])

  const save = useCallback(async () => {
    const id = getSession(sessionId)?.backendId
    if (!id || original === null) return
    setSaving(true)
    try {
      await api.writeRemoteText(id, path, crlf ? text.replace(/\n/g, "\r\n") : text)
      setOriginal(text)
      dirtyPanes.delete(paneId)
      toast.success(`Saved ${name}`)
    } catch (e) {
      toast.error(`Couldn't save: ${errorMessage(e)}`)
    } finally {
      setSaving(false)
    }
  }, [sessionId, path, text, crlf, original, name, paneId])

  useEffect(() => {
    const el = area.current
    if (!el) return
    const ro = new ResizeObserver(() => setHeight(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [original])

  const indent = useMemo(() => (/^\t/m.test(original ?? "") ? "\t" : /^ {4}\S/m.test(original ?? "") ? "    " : "  "), [original])
  const lineCount = useMemo(() => {
    let n = 1
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++
    return n
  }, [text])

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault()
      save()
    } else if (e.key === "Tab" && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      const el = e.currentTarget
      const { selectionStart: a, selectionEnd: b } = el
      // execCommand keeps native undo working.
      document.execCommand("insertText", false, indent)
      if (a === b) return
      el.setSelectionRange(a + indent.length, a + indent.length)
    }
  }

  // Only number the visible lines; files can have hundreds of thousands.
  const first = Math.max(0, Math.floor(scroll / lineHeight) - 5)
  const last = Math.min(lineCount, Math.ceil((scroll + height) / lineHeight) + 5)
  const numbers = []
  for (let i = first; i < last; i++)
    numbers.push(
      <div key={i} style={{ position: "absolute", top: i * lineHeight - scroll + 8, right: 8, height: lineHeight }}>
        {i + 1}
      </div>
    )
  const gutter = String(lineCount).length * (s.fontSize * 0.62) + 20

  return (
    <div className="flex h-full min-h-0 flex-col" style={{ background: term.background }}>
      <div className="flex h-7 shrink-0 items-center gap-2 border-b bg-sidebar px-2 text-xs">
        <FileText className="size-3.5 text-muted-foreground" />
        <span className="font-medium">{name}</span>
        {dirty && <span className="size-1.5 rounded-full bg-signal" title="Unsaved changes" />}
        <span className="truncate font-mono text-xs text-muted-foreground">
          {host}:{path}
        </span>
        <span className="ml-auto font-mono text-xs text-muted-foreground">
          {crlf ? "CRLF" : "LF"} · {lineCount.toLocaleString()} lines
        </span>
        <Button size="xs" variant="ghost" onClick={load} disabled={loading} aria-label="Reload from server">
          <RotateCw />
        </Button>
        <Button size="xs" variant={dirty ? "default" : "ghost"} onClick={save} disabled={!dirty || saving}>
          {saving ? <Spinner /> : <Save />} Save <Kbd>Ctrl+S</Kbd>
        </Button>
        <button
          aria-label="Close"
          className="grid size-5 place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => (dirty ? setConfirmClose(true) : closePane(tabId, paneId))}
        >
          <X className="size-3.5" />
        </button>
      </div>
      {confirmClose && (
        <div className="flex shrink-0 items-center gap-2 border-b bg-signal-subtle px-2 py-1.5 text-xs">
          <span className="flex-1">{name} has unsaved changes.</span>
          <Button
            size="xs"
            onClick={async () => {
              await save()
              closePane(tabId, paneId)
            }}
          >
            Save and close
          </Button>
          <Button
            size="xs"
            variant="destructive"
            onClick={() => {
              dirtyPanes.delete(paneId)
              closePane(tabId, paneId)
            }}
          >
            Discard
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setConfirmClose(false)}>
            Cancel
          </Button>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {loading && original === null && (
          <div className="absolute inset-0 grid place-items-center">
            <Spinner />
          </div>
        )}
        {error && (
          <div className="absolute inset-x-4 top-4 rounded-md border border-destructive/40 bg-popover p-3 text-sm">
            <div className="mb-2 text-destructive">{error}</div>
            <Button size="sm" variant="outline" onClick={load} disabled={status !== "connected"}>
              Try again
            </Button>
          </div>
        )}
        {original !== null && (
          <>
            <div
              className="pointer-events-none absolute inset-y-0 left-0 overflow-hidden border-r text-right select-none"
              style={{ width: gutter, color: term.brightBlack, fontFamily: fontFamily(s.fontId, s.customFont), fontSize: s.fontSize * 0.85, lineHeight: `${lineHeight}px`, borderColor: "var(--border)" }}
            >
              {numbers}
            </div>
            <textarea
              ref={area}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKeyDown}
              onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              wrap="off"
              className="selectable absolute inset-y-0 right-0 resize-none border-0 bg-transparent p-2 outline-none"
              style={{
                left: gutter,
                width: `calc(100% - ${gutter}px)`,
                color: term.foreground,
                caretColor: term.cursor,
                fontFamily: fontFamily(s.fontId, s.customFont),
                fontSize: s.fontSize,
                lineHeight: `${lineHeight}px`,
                tabSize: 4,
              }}
            />
          </>
        )}
      </div>
    </div>
  )
}

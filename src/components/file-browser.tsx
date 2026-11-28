import { downloadDir as osDownloadDir } from "@tauri-apps/api/path"
import { getCurrentWebview } from "@tauri-apps/api/webview"
import { open as openDialog } from "@tauri-apps/plugin-dialog"
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eye,
  EyeOff,
  File,
  FileCode,
  FilePlus,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Home,
  Link2,
  Pencil,
  RefreshCw,
  Search,
  SquareTerminal,
  Trash2,
  Upload,
  X,
} from "lucide-react"
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { toast } from "sonner"
import { quote } from "@/assist/tokenize"
import { Button } from "@/components/ui/button"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { errorMessage } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { parentOf } from "@/lib/cwd"
import { getSession, useSessions } from "@/lib/session"
import { useSettings } from "@/lib/settings"
import { useApp } from "@/lib/store"
import { browserFor, joinRemote, sftpApi, type Browser, type FsEntry, type Transfer } from "@/lib/sftp"
import { cn } from "@/lib/utils"

const ROW = 24
const OVERSCAN = 12

type SortKey = "name" | "size" | "mtime"

function fmtSize(n: number) {
  if (n < 1024) return `${n} B`
  const u = ["KB", "MB", "GB", "TB"]
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024
    i++
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`
}

// Like ls: "Nov 27 14:13" this year, "Apr 11  2024" otherwise. The full date is in the tooltip.
const recentFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
const oldFmt = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" })
const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "medium" })
const thisYear = new Date().getFullYear()
const dateCache = new Map<number, string>()
function fmtDate(t: number) {
  if (!t) return ""
  let s = dateCache.get(t)
  if (!s) {
    const d = new Date(t * 1000)
    s = (d.getFullYear() === thisYear ? recentFmt : oldFmt).format(d).replace(",", "")
    if (dateCache.size > 50_000) dateCache.clear()
    dateCache.set(t, s)
  }
  return s
}
const fmtFullDate = (t: number) => (t ? fullFmt.format(new Date(t * 1000)) : undefined)

function fmtPerm(p: number, kind: string) {
  const c = kind === "dir" ? "d" : kind === "link" ? "l" : "-"
  const r = (b: number, ch: string) => (p & b ? ch : "-")
  return c + r(0o400, "r") + r(0o200, "w") + r(0o100, "x") + r(0o40, "r") + r(0o20, "w") + r(0o10, "x") + r(0o4, "r") + r(0o2, "w") + r(0o1, "x")
}

const isDirLike = (e: FsEntry) => e.kind === "dir" || (e.kind === "link" && e.target === "dir")

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })

/** Sort once per listing/sort change. Large folders skip the (slower) locale collator. */
function sortEntries(entries: FsEntry[], key: SortKey, asc: boolean): FsEntry[] {
  const big = entries.length > 20_000
  const byName = big
    ? (a: FsEntry, b: FsEntry) => ((a.lower ?? a.name) < (b.lower ?? b.name) ? -1 : (a.lower ?? a.name) > (b.lower ?? b.name) ? 1 : 0)
    : (a: FsEntry, b: FsEntry) => collator.compare(a.name, b.name)
  const dir = asc ? 1 : -1
  const cmp =
    key === "name"
      ? (a: FsEntry, b: FsEntry) => byName(a, b) * dir
      : key === "size"
        ? (a: FsEntry, b: FsEntry) => (a.size - b.size) * dir || byName(a, b)
        : (a: FsEntry, b: FsEntry) => (a.mtime - b.mtime) * dir || byName(a, b)
  return entries.slice().sort((a, b) => {
    const da = isDirLike(a) ? 0 : 1
    const db = isDirLike(b) ? 0 : 1
    return da - db || cmp(a, b)
  })
}

async function downloadsFolder() {
  const s = useSettings.getState().downloadDir
  if (s) return s
  try {
    return await osDownloadDir()
  } catch {
    return ""
  }
}

export function FilesPanel({ sessionId }: { sessionId: string | null }) {
  const status = useSessions((s) => (sessionId ? s.meta[sessionId]?.status : undefined))
  const name = useSessions((s) => (sessionId ? s.meta[sessionId]?.target.name : undefined))
  if (!sessionId || !status)
    return <PanelEmpty text="Focus a terminal to browse its server's files." />
  if (getSession(sessionId)?.isLocal) return <PanelEmpty text="This is a local shell. The file browser shows remote servers over SFTP." />
  if (status !== "connected")
    return <PanelEmpty text={`${name ?? "This session"} isn't connected.`} />
  return <FileBrowser key={sessionId} sessionId={sessionId} />
}

function PanelEmpty({ text }: { text: string }) {
  return (
    <div className="flex h-full items-center justify-center bg-sidebar p-6 text-center text-xs text-muted-foreground">
      <div>
        <FolderOpen className="mx-auto mb-2 size-6 opacity-60" />
        {text}
      </div>
    </div>
  )
}

type Pending =
  | { kind: "new-folder" | "new-file"; value: string }
  | { kind: "rename"; name: string; value: string }
  | null

function FileBrowser({ sessionId }: { sessionId: string }) {
  const b = browserFor(sessionId)
  const st = useSyncExternalStore(b.subscribe, b.getSnapshot)
  const showHidden = useSettings((s) => s.filesShowHidden)
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: "name", asc: true })
  const [filter, setFilter] = useState("")
  const deferredFilter = useDeferredValue(filter)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [anchor, setAnchor] = useState<number | null>(null)
  const [pending, setPending] = useState<Pending>(null)
  const [del, setDel] = useState<{ names: string[]; top: number; busy: boolean; error?: string } | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [editingPath, setEditingPath] = useState<string | null>(null)
  const [dropping, setDropping] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    b.start()
  }, [b])

  // New folder: clear selection and scroll to the top.
  useEffect(() => {
    setSelected(new Set())
    setAnchor(null)
    setFilter("")
    setPending(null)
    if (listRef.current) listRef.current.scrollTop = 0
  }, [st.path])

  const sorted = useMemo(() => sortEntries(st.entries, sort.key, sort.asc), [st.version, sort.key, sort.asc]) // eslint-disable-line react-hooks/exhaustive-deps
  const visible = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase()
    let list = sorted
    if (!showHidden) list = list.filter((e) => !e.name.startsWith("."))
    if (q) list = list.filter((e) => (e.lower ?? e.name.toLowerCase()).includes(q))
    return list
  }, [sorted, deferredFilter, showHidden])

  const pathOf = useCallback((name: string) => joinRemote(st.path ?? "/", name), [st.path])
  const selectedEntries = useMemo(() => visible.filter((e) => selected.has(e.name)), [visible, selected])

  const open = useCallback(
    async (e: FsEntry) => {
      if (isDirLike(e)) return b.go(pathOf(e.name))
      if (e.kind === "link" && !e.target) {
        try {
          const s = await sftpApi.stat(b.backendId!, pathOf(e.name))
          if (s.kind === "dir") return b.go(pathOf(e.name))
        } catch {
          /* broken link: fall through to download */
        }
      }
      const dir = await downloadsFolder()
      if (dir) b.download([pathOf(e.name)], dir)
    },
    [b, pathOf]
  )

  const downloadTo = async (names: string[], ask: boolean) => {
    const dir = ask ? await openDialog({ directory: true, title: "Download to" }) : await downloadsFolder()
    if (typeof dir !== "string" || !dir) return
    if (ask) useSettings.getState().set({ downloadDir: dir })
    b.download(names.map(pathOf), dir)
  }

  const uploadPick = async (folders: boolean) => {
    const picked = await openDialog({ multiple: true, directory: folders, title: folders ? "Upload folders" : "Upload files" })
    const list = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : []
    if (list.length) b.upload(list)
  }

  // Drag files from the desktop onto the browser to upload them.
  useEffect(() => {
    let unlisten: (() => void) | undefined
    let alive = true
    const inside = (x: number, y: number) => {
      const r = rootRef.current?.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      return !!r && x / dpr >= r.left && x / dpr <= r.right && y / dpr >= r.top && y / dpr <= r.bottom
    }
    getCurrentWebview()
      .onDragDropEvent((ev) => {
        const p = ev.payload
        if (p.type === "over") setDropping(inside(p.position.x, p.position.y))
        else if (p.type === "drop") {
          setDropping(false)
          if (inside(p.position.x, p.position.y) && p.paths.length) b.upload(p.paths)
        } else setDropping(false)
      })
      .then((u) => {
        if (alive) unlisten = u
        else u()
      })
    return () => {
      alive = false
      unlisten?.()
    }
  }, [b])

  const commitPending = async () => {
    if (!pending || !b.backendId || !st.path) return
    const id = b.backendId
    try {
      if (pending.kind === "new-folder" || pending.kind === "new-file") {
        const name = pending.value.trim()
        if (!name || name.includes("/")) return toast.error("Enter a name without slashes")
        const full = pathOf(name)
        if (pending.kind === "new-folder") await sftpApi.mkdir(id, full)
        else await sftpApi.touch(id, full)
        const e = await sftpApi.stat(id, full).catch(() => null)
        b.patchEntries((list) => [...list.filter((x) => x.name !== name), { ...(e ?? { kind: pending.kind === "new-folder" ? "dir" : "file", size: 0, mtime: Date.now() / 1000, perm: 0o755 }), name, lower: name.toLowerCase() } as FsEntry])
        setSelected(new Set([name]))
      } else if (pending.kind === "rename") {
        const to = pending.value.trim()
        if (!to || to === pending.name) return setPending(null)
        if (to.includes("/")) return toast.error("Enter a name without slashes")
        await sftpApi.rename(id, pathOf(pending.name), pathOf(to))
        b.patchEntries((list) => list.map((x) => (x.name === pending.name ? { ...x, name: to, lower: to.toLowerCase() } : x)))
        setSelected(new Set([to]))
      }
      setPending(null)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  /** Open the delete confirmation next to the first selected row. */
  const askDelete = (names: string[]) => {
    if (!names.length) return
    const el = listRef.current
    const idx = visible.findIndex((x) => names.includes(x.name))
    const rowTop = idx >= 0 ? idx * ROW - (el?.scrollTop ?? 0) : 0
    const top = Math.max(0, Math.min(rowTop + ROW, (el?.clientHeight ?? ROW) - 4))
    setPending(null)
    setDel({ names, top, busy: false })
  }

  /** Delete, reporting progress and errors in the confirmation itself (no toasts). */
  const doDelete = async () => {
    const id = b.backendId
    if (!del || !id || del.busy) return
    const names = del.names
    setDel({ ...del, busy: true, error: undefined })
    try {
      await sftpApi.delete(id, names.map(pathOf), `del${Date.now()}`)
    } catch (e) {
      // Some items may be gone already; refresh so the list is truthful.
      setDel({ ...del, busy: false, error: errorMessage(e) })
      b.refresh()
      return
    }
    const gone = new Set(names)
    b.patchEntries((list) => list.filter((x) => !gone.has(x.name)))
    for (const n of names) b.invalidate(pathOf(n))
    setSelected(new Set())
    setDel(null)
    setNote(`Deleted ${names.length === 1 ? names[0] : `${names.length} items`}`)
    window.setTimeout(() => setNote(null), 4000)
    rootRef.current?.focus()
  }

  const select = (e: React.MouseEvent, index: number, name: string) => {
    if (e.shiftKey && anchor !== null) {
      const [a, z] = anchor < index ? [anchor, index] : [index, anchor]
      setSelected(new Set(visible.slice(a, z + 1).map((x) => x.name)))
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      setSelected(next)
      setAnchor(index)
    } else {
      setSelected(new Set([name]))
      setAnchor(index)
    }
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return
    const idx = anchor ?? -1
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      const n = Math.max(0, Math.min(visible.length - 1, idx + (e.key === "ArrowDown" ? 1 : -1)))
      const item = visible[n]
      if (!item) return
      setSelected(new Set([item.name]))
      setAnchor(n)
      const el = listRef.current
      if (el) {
        if (n * ROW < el.scrollTop) el.scrollTop = n * ROW
        else if ((n + 1) * ROW > el.scrollTop + el.clientHeight) el.scrollTop = (n + 1) * ROW - el.clientHeight
      }
    } else if (e.key === "Enter" && selectedEntries.length === 1) open(selectedEntries[0])
    else if (e.key === "Backspace" || (e.altKey && e.key === "ArrowUp")) b.up()
    else if (e.key === "Delete" && selectedEntries.length) askDelete(selectedEntries.map((x) => x.name))
    else if (e.key === "F2" && selectedEntries.length === 1) setPending({ kind: "rename", name: selectedEntries[0].name, value: selectedEntries[0].name })
    else if (e.key === "F5") b.refresh()
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault()
      setSelected(new Set(visible.map((x) => x.name)))
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Type to jump: select the first entry starting with what was typed.
      const ch = e.key.toLowerCase()
      const n = visible.findIndex((x, i) => i > idx && (x.lower ?? x.name.toLowerCase()).startsWith(ch))
      const m = n >= 0 ? n : visible.findIndex((x) => (x.lower ?? x.name.toLowerCase()).startsWith(ch))
      if (m >= 0) {
        setSelected(new Set([visible[m].name]))
        setAnchor(m)
        if (listRef.current) listRef.current.scrollTop = Math.max(0, m * ROW - 3 * ROW)
      }
    }
  }

  const cdTerminal = (path: string) => {
    const s = getSession(sessionId)
    s?.send(` cd ${quote(path)}\r`)
    s?.focus()
  }

  const toggleSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, asc: !s.asc } : { key, asc: key === "name" }))

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className={cn("@container relative flex h-full min-h-0 flex-col bg-sidebar text-sm outline-none", dropping && "ring-2 ring-signal ring-inset")}
    >
      {/* Toolbar */}
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b px-1.5">
        <Tool label="Back" onClick={() => b.goBack()} disabled={!st.back.length}>
          <ArrowLeft />
        </Tool>
        <Tool label="Forward" onClick={() => b.goForward()} disabled={!st.forward.length}>
          <ArrowRight />
        </Tool>
        <Tool label="Up (Backspace)" onClick={() => b.up()} disabled={!st.path || st.path === "/"}>
          <ArrowUp />
        </Tool>
        <Tool label="Home" onClick={() => st.home && b.go(st.home)}>
          <Home />
        </Tool>
        <Tool label="Refresh (F5)" onClick={() => b.refresh()}>
          <RefreshCw className={cn(st.refreshing && "animate-spin")} />
        </Tool>
        <div className="mx-1 h-4 w-px bg-border" />
        <Tool label="New folder" onClick={() => setPending({ kind: "new-folder", value: "" })}>
          <FolderPlus />
        </Tool>
        <Tool label="New file" onClick={() => setPending({ kind: "new-file", value: "" })}>
          <FilePlus />
        </Tool>
        <Tool label="Upload files (or drop them here)" onClick={() => uploadPick(false)}>
          <Upload />
        </Tool>
        <Tool label="Upload a folder" onClick={() => uploadPick(true)}>
          <FolderInput />
        </Tool>
        <div className="flex-1" />
        <Tool label={showHidden ? "Hide dotfiles" : "Show dotfiles"} onClick={() => useSettings.getState().set({ filesShowHidden: !showHidden })}>
          {showHidden ? <Eye /> : <EyeOff />}
        </Tool>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              onClick={() => b.setFollow(!st.follow)}
              className={cn(
                "flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground",
                st.follow && "bg-signal-subtle text-signal-text hover:bg-signal-subtle"
              )}
              aria-pressed={st.follow}
            >
              <Link2 className="size-3.5" /> Follow
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">
            {st.follow ? "Following the terminal: cd there, and this folder follows." : "Not following the terminal. Click to follow cd."}
          </TooltipContent>
        </Tooltip>
      </div>

      {/* Path and filter */}
      <div className="flex h-8 shrink-0 items-center gap-1 border-b px-1.5">
        {editingPath !== null ? (
          <form
            className="flex-1"
            onSubmit={(e) => {
              e.preventDefault()
              b.go(editingPath.trim() || "~")
              setEditingPath(null)
            }}
          >
            <input
              autoFocus
              value={editingPath}
              onChange={(e) => setEditingPath(e.target.value)}
              onBlur={() => setEditingPath(null)}
              onKeyDown={(e) => e.key === "Escape" && setEditingPath(null)}
              className="h-6 w-full rounded-sm bg-background px-1.5 font-mono text-xs outline-none ring-1 ring-ring/40"
              spellCheck={false}
            />
          </form>
        ) : (
          <Breadcrumbs path={st.path} home={st.home} onGo={(p) => b.go(p)} onEdit={() => setEditingPath(st.path ?? "")} onHover={(p) => b.prefetch(p)} />
        )}
        <div className="relative w-28 shrink-0">
          <Search className="absolute top-1/2 left-1.5 size-3 -translate-y-1/2 text-muted-foreground" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter"
            className="h-6 w-full rounded-sm bg-background pr-1 pl-5 text-xs outline-none ring-1 ring-border focus:ring-ring/50"
            spellCheck={false}
          />
        </div>
      </div>

      {/* Inline new-folder / new-file / rename bar */}
      {pending && (
        <form
          className="flex shrink-0 items-center gap-1.5 border-b bg-background px-2 py-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            commitPending()
          }}
        >
          {pending.kind === "new-folder" ? <FolderPlus className="size-3.5 text-muted-foreground" /> : pending.kind === "new-file" ? <FilePlus className="size-3.5 text-muted-foreground" /> : <Pencil className="size-3.5 text-muted-foreground" />}
          <input
            autoFocus
            value={pending.value}
            onFocus={(e) => {
              if (pending.kind === "rename") {
                const dot = pending.name.lastIndexOf(".")
                e.target.setSelectionRange(0, dot > 0 ? dot : pending.name.length)
              }
            }}
            onChange={(e) => setPending({ ...pending, value: e.target.value })}
            onKeyDown={(e) => e.key === "Escape" && setPending(null)}
            placeholder={pending.kind === "new-folder" ? "Folder name" : pending.kind === "new-file" ? "File name" : "New name"}
            className="h-6 min-w-0 flex-1 rounded-sm bg-card px-1.5 font-mono text-xs outline-none ring-1 ring-ring/40"
            spellCheck={false}
          />
          <Button type="submit" size="xs">
            {pending.kind === "rename" ? "Rename" : "Create"}
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => setPending(null)}>
            Cancel
          </Button>
        </form>
      )}

      {/* Column headers */}
      <div className="flex h-6 shrink-0 items-center border-b px-2 text-xs text-muted-foreground select-none">
        <SortHeader className="flex-1" label="Name" k="name" sort={sort} onSort={toggleSort} />
        <SortHeader className="w-16 justify-end" label="Size" k="size" sort={sort} onSort={toggleSort} />
        <SortHeader className="hidden w-36 justify-end @[420px]:flex" label="Modified" k="mtime" sort={sort} onSort={toggleSort} />
        <span className="hidden w-24 pl-3 @[560px]:block">Permissions</span>
      </div>

      {/* Rows */}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="relative min-h-0 flex-1">
            <VirtualList
              listRef={listRef}
              entries={visible}
              selected={selected}
              renaming={pending?.kind === "rename" ? pending.name : null}
              onSelect={select}
              onOpen={open}
              onPrefetch={(e) => isDirLike(e) && b.prefetch(pathOf(e.name))}
              onContext={(index, name) => {
                if (!selected.has(name)) {
                  setSelected(new Set([name]))
                  setAnchor(index)
                }
              }}
            />
            <Popover
              open={!!del}
              onOpenChange={(o) => {
                if (!o && !del?.busy) {
                  setDel(null)
                  rootRef.current?.focus()
                }
              }}
            >
              <PopoverAnchor asChild>
                <div className="pointer-events-none absolute left-6 h-0 w-0" style={{ top: del?.top ?? 0 }} />
              </PopoverAnchor>
              <PopoverContent
                side="bottom"
                align="start"
                collisionPadding={12}
                className="w-80 p-3"
                // Don't close just because focus moved (closing the right-click menu moves it); Esc, Cancel or a click outside close it.
                onFocusOutside={(e) => e.preventDefault()}
              >
                {del && (
                  <DeleteConfirm
                    names={del.names}
                    dirs={del.names.filter((n) => {
                      const e = st.entries.find((x) => x.name === n)
                      return !!e && e.kind === "dir"
                    }).length}
                    busy={del.busy}
                    error={del.error}
                    onConfirm={doDelete}
                    onCancel={() => {
                      setDel(null)
                      rootRef.current?.focus()
                    }}
                  />
                )}
              </PopoverContent>
            </Popover>
            {st.loading && !st.entries.length && (
              <div className="absolute inset-0 grid place-items-center">
                <Spinner />
              </div>
            )}
            {st.error && (
              <div className="absolute inset-x-2 top-2 rounded-md border border-destructive/40 bg-popover p-2 text-xs">
                <div className="mb-1 font-medium text-destructive">{st.error}</div>
                <div className="flex gap-1">
                  <Button size="xs" variant="outline" onClick={() => b.refresh()}>
                    Try again
                  </Button>
                  {st.path && st.path !== "/" && (
                    <Button size="xs" variant="ghost" onClick={() => b.go(parentOf(st.path!))}>
                      Go up
                    </Button>
                  )}
                </div>
              </div>
            )}
            {!st.loading && !st.error && st.path && visible.length === 0 && (
              <div className="absolute inset-x-0 top-8 text-center text-xs text-muted-foreground">
                {filter ? "Nothing matches the filter." : st.entries.length ? "Only hidden files here." : "This folder is empty."}
              </div>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent
          className="w-56"
          // The menu would hand focus back to the list as it closes, taking it from whatever the
          // chosen item just opened (delete confirmation, name box). Only refocus the list if nothing else has focus.
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            requestAnimationFrame(() => {
              if (!document.activeElement || document.activeElement === document.body) rootRef.current?.focus()
            })
          }}
        >
          {selectedEntries.length === 1 && isDirLike(selectedEntries[0]) && (
            <ContextMenuItem onClick={() => open(selectedEntries[0])}>
              <FolderOpen /> Open
            </ContextMenuItem>
          )}
          {selectedEntries.length === 1 && !isDirLike(selectedEntries[0]) && selectedEntries[0].target !== "broken" && (
            <ContextMenuItem onClick={() => useApp.getState().openEditor(sessionId, pathOf(selectedEntries[0].name))}>
              <FileCode /> Edit
            </ContextMenuItem>
          )}
          {selectedEntries.length > 0 && (
            <>
              <ContextMenuItem onClick={() => downloadTo(selectedEntries.map((x) => x.name), false)}>
                <Download /> {selectedEntries.length > 1 ? `Download ${selectedEntries.length} items` : "Download"}
              </ContextMenuItem>
              <ContextMenuItem onClick={() => downloadTo(selectedEntries.map((x) => x.name), true)}>
                <Download /> Download to…
              </ContextMenuItem>
            </>
          )}
          {selectedEntries.length === 1 && isDirLike(selectedEntries[0]) && (
            <ContextMenuItem onClick={() => cdTerminal(pathOf(selectedEntries[0].name))}>
              <SquareTerminal /> cd here in the terminal
            </ContextMenuItem>
          )}
          {selectedEntries.length === 0 && st.path && (
            <ContextMenuItem onClick={() => cdTerminal(st.path!)}>
              <SquareTerminal /> cd here in the terminal
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => uploadPick(false)}>
            <Upload /> Upload files…
          </ContextMenuItem>
          <ContextMenuItem onClick={() => setPending({ kind: "new-folder", value: "" })}>
            <FolderPlus /> New folder
          </ContextMenuItem>
          <ContextMenuItem onClick={() => setPending({ kind: "new-file", value: "" })}>
            <FilePlus /> New file
          </ContextMenuItem>
          {selectedEntries.length > 0 && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => copyText(selectedEntries.map((x) => pathOf(x.name)).join("\n"))}>
                <Copy /> Copy path{selectedEntries.length > 1 ? "s" : ""}
              </ContextMenuItem>
              {selectedEntries.length === 1 && (
                <ContextMenuItem onClick={() => setPending({ kind: "rename", name: selectedEntries[0].name, value: selectedEntries[0].name })}>
                  <Pencil /> Rename
                </ContextMenuItem>
              )}
              <ContextMenuItem variant="destructive" onClick={() => askDelete(selectedEntries.map((x) => x.name))}>
                <Trash2 /> Delete…
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>

      <Transfers b={b} transfers={st.transfers} />

      {/* Status bar */}
      <div className="flex h-6 shrink-0 items-center gap-2 border-t px-2 font-mono text-xs text-muted-foreground">
        <span>{visible.length.toLocaleString()} items</span>
        {visible.length !== st.entries.length && <span>({st.entries.length.toLocaleString()} total)</span>}
        {selected.size > 0 && <span>· {selected.size.toLocaleString()} selected</span>}
        {note && <span className="text-success">· {note}</span>}
        {(st.loading || st.refreshing) && (
          <span className="flex items-center gap-1">
            · <Spinner className="size-3" /> {st.loading ? `reading… ${st.entries.length.toLocaleString()}` : "refreshing"}
          </span>
        )}
      </div>

      {dropping && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center bg-signal/10 text-sm font-medium text-signal-text">
          Drop to upload to {st.path}
        </div>
      )}
    </div>
  )
}

/** Confirmation shown next to the selection. Progress and errors stay in it. */
function DeleteConfirm({
  names,
  dirs,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  names: string[]
  dirs: number
  busy: boolean
  error?: string
  onConfirm: () => void
  onCancel: () => void
}) {
  const shown = names.slice(0, 5)
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-start gap-2">
        <Trash2 className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div className="min-w-0">
          <div className="font-medium">{names.length === 1 ? `Delete ${names[0]}?` : `Delete ${names.length} items?`}</div>
          <div className="text-xs text-muted-foreground">
            {dirs > 0 ? (dirs === names.length && dirs === 1 ? "The folder and everything inside it. " : "Folders are deleted with everything inside. ") : ""}
            This can't be undone.
          </div>
        </div>
      </div>
      {names.length > 1 && (
        <ul className="max-h-28 overflow-y-auto rounded-sm bg-muted px-2 py-1 font-mono text-xs">
          {shown.map((n) => (
            <li key={n} className="truncate">
              {n}
            </li>
          ))}
          {names.length > shown.length && <li className="text-muted-foreground">and {names.length - shown.length} more</li>}
        </ul>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
          {error ? "Close" : "Cancel"}
        </Button>
        {!error && (
          <Button size="sm" variant="destructive" onClick={onConfirm} disabled={busy}>
            {busy ? <Spinner /> : <Trash2 />} {busy ? "Deleting…" : "Delete"}
          </Button>
        )}
      </div>
    </div>
  )
}

function Tool({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label={label}
          onClick={onClick}
          disabled={disabled}
          className="grid size-6 place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-3.5"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function SortHeader({ label, k, sort, onSort, className }: { label: string; k: SortKey; sort: { key: SortKey; asc: boolean }; onSort: (k: SortKey) => void; className?: string }) {
  return (
    <button onClick={() => onSort(k)} className={cn("flex items-center gap-0.5 hover:text-foreground", className)}>
      {label}
      {sort.key === k && (sort.asc ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />)}
    </button>
  )
}

function Breadcrumbs({ path, home, onGo, onEdit, onHover }: { path: string | null; home: string | null; onGo: (p: string) => void; onEdit: () => void; onHover: (p: string) => void }) {
  if (!path) return <div className="flex-1" />
  const inHome = home && (path === home || path.startsWith(home + "/"))
  const rest = inHome ? path.slice(home!.length) : path
  const parts = rest.split("/").filter(Boolean)
  const crumbs: { label: string; path: string }[] = [inHome ? { label: "~", path: home! } : { label: "/", path: "/" }]
  let acc = inHome ? home! : ""
  for (const p of parts) {
    acc = `${acc}/${p}`
    crumbs.push({ label: p, path: acc })
  }
  return (
    <div className="flex min-w-0 flex-1 items-center overflow-hidden font-mono text-xs" onDoubleClick={onEdit} title="Double-click to type a path">
      <div className="flex min-w-0 items-center overflow-x-auto [scrollbar-width:none]">
        {crumbs.map((c, i) => (
          <span key={c.path} className="flex shrink-0 items-center">
            {i > 1 || (i === 1 && crumbs[0].label !== "/") ? <span className="px-0.5 text-muted-foreground/60">/</span> : null}
            <button
              onClick={() => onGo(c.path)}
              onMouseEnter={() => onHover(c.path)}
              className={cn("rounded-sm px-1 py-0.5 hover:bg-muted", i === crumbs.length - 1 ? "text-foreground" : "text-muted-foreground")}
            >
              {c.label}
            </button>
          </span>
        ))}
      </div>
      <button onClick={onEdit} className="ml-auto shrink-0 rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Type a path">
        <Pencil className="size-3" />
      </button>
    </div>
  )
}

/** Renders only the rows in view, so folders with 100k+ entries scroll smoothly. */
function VirtualList({
  listRef,
  entries,
  selected,
  renaming,
  onSelect,
  onOpen,
  onPrefetch,
  onContext,
}: {
  listRef: React.RefObject<HTMLDivElement | null>
  entries: FsEntry[]
  selected: Set<string>
  renaming: string | null
  onSelect: (e: React.MouseEvent, index: number, name: string) => void
  onOpen: (e: FsEntry) => void
  onPrefetch: (e: FsEntry) => void
  onContext: (index: number, name: string) => void
}) {
  const [scroll, setScroll] = useState(0)
  const [height, setHeight] = useState(400)
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setHeight(el.clientHeight))
    ro.observe(el)
    setHeight(el.clientHeight)
    return () => ro.disconnect()
  }, [listRef])
  const first = Math.max(0, Math.floor(scroll / ROW) - OVERSCAN)
  const last = Math.min(entries.length, Math.ceil((scroll + height) / ROW) + OVERSCAN)
  const hoverTimer = useRef(0)
  const rows = []
  for (let i = first; i < last; i++) {
    const e = entries[i]
    rows.push(
      <Row
        key={e.name}
        e={e}
        index={i}
        selected={selected.has(e.name)}
        renaming={renaming === e.name}
        onSelect={onSelect}
        onOpen={onOpen}
        onContext={onContext}
        onHover={() => {
          window.clearTimeout(hoverTimer.current)
          hoverTimer.current = window.setTimeout(() => onPrefetch(e), 220)
        }}
      />
    )
  }
  return (
    <div ref={listRef} className="absolute inset-0 overflow-y-auto" onScroll={(e) => setScroll(e.currentTarget.scrollTop)}>
      <div style={{ height: entries.length * ROW, position: "relative" }}>{rows}</div>
    </div>
  )
}

const Row = memo(function Row({
  e,
  index,
  selected,
  renaming,
  onSelect,
  onOpen,
  onContext,
  onHover,
}: {
  e: FsEntry
  index: number
  selected: boolean
  renaming: boolean
  onSelect: (ev: React.MouseEvent, index: number, name: string) => void
  onOpen: (e: FsEntry) => void
  onContext: (index: number, name: string) => void
  onHover: () => void
}) {
  const dir = isDirLike(e)
  const Icon = dir ? Folder : File
  return (
    <div
      onMouseDown={(ev) => ev.button === 0 && onSelect(ev, index, e.name)}
      onDoubleClick={() => onOpen(e)}
      onContextMenu={() => onContext(index, e.name)}
      onMouseEnter={dir ? onHover : undefined}
      className={cn(
        "absolute inset-x-0 flex items-center px-2 select-none",
        selected ? "bg-signal-subtle text-foreground" : "hover:bg-muted/60",
        renaming && "outline outline-1 outline-ring"
      )}
      style={{ top: index * ROW, height: ROW }}
    >
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <Icon className={cn("size-3.5 shrink-0", dir ? "text-signal-text" : "text-muted-foreground")} />
        <span className={cn("truncate", e.name.startsWith(".") && "text-muted-foreground")}>{e.name}</span>
        {e.kind === "link" && <Link2 className={cn("size-3 shrink-0", e.target === "broken" ? "text-destructive" : "text-muted-foreground")} />}
      </span>
      <span className="w-16 shrink-0 text-right font-mono text-xs text-muted-foreground">{dir ? "" : fmtSize(e.size)}</span>
      <span className="hidden w-36 shrink-0 truncate text-right font-mono text-xs whitespace-nowrap text-muted-foreground @[420px]:block" title={fmtFullDate(e.mtime)}>
        {fmtDate(e.mtime)}
      </span>
      <span className="hidden w-24 shrink-0 pl-3 font-mono text-xs text-muted-foreground @[560px]:block" title={e.user ? `${e.user}:${e.group ?? ""}` : undefined}>
        {fmtPerm(e.perm, e.kind)}
      </span>
    </div>
  )
})

function Transfers({ b, transfers }: { b: Browser; transfers: Transfer[] }) {
  if (!transfers.length) return null
  return (
    <div className="max-h-40 shrink-0 overflow-y-auto border-t bg-background/40">
      {transfers.map((t) => {
        const pct = t.total ? Math.min(100, (t.bytes / t.total) * 100) : t.status === "done" ? 100 : 0
        return (
          <div key={t.token} className="flex items-center gap-2 border-b px-2 py-1.5 text-xs last:border-b-0">
            {t.kind === "download" ? <Download className="size-3.5 shrink-0 text-muted-foreground" /> : <Upload className="size-3.5 shrink-0 text-muted-foreground" />}
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="truncate">{t.label}</span>
                <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
                  {t.status === "running" && (t.total ? `${fmtSize(t.bytes)} / ${fmtSize(t.total)}` : "starting…")}
                  {t.status === "done" && `done · ${fmtSize(t.bytes)}`}
                  {t.status === "cancelled" && "cancelled"}
                </span>
              </div>
              {t.status === "failed" ? (
                <div className="truncate text-destructive" title={t.message}>
                  {t.message}
                </div>
              ) : (
                <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                  <div className={cn("h-full rounded-full transition-[width]", t.status === "done" ? "bg-success" : "bg-signal")} style={{ width: `${pct}%` }} />
                </div>
              )}
            </div>
            {t.status === "done" && t.kind === "download" && (t.localPath || t.localDir) && (
              <button
                className="shrink-0 rounded-sm px-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={() => import("@tauri-apps/plugin-opener").then((m) => m.revealItemInDir(t.localPath ?? t.localDir!)).catch(() => {})}
              >
                Show
              </button>
            )}
            <button
              aria-label={t.status === "running" ? "Cancel" : "Dismiss"}
              className="grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => (t.status === "running" ? b.cancelTransfer(t.token) : b.dismissTransfer(t.token))}
            >
              <X className="size-3" />
            </button>
          </div>
        )
      })}
    </div>
  )
}

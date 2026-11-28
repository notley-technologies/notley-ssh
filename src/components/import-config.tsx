import { FileInput } from "lucide-react"
import { useEffect, useState } from "react"
import { create } from "zustand"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { api, errorMessage, type ConfigHost, type Host } from "@/lib/api"
import { useApp } from "@/lib/store"

const useImport = create<{ open: boolean }>(() => ({ open: false }))
export const openConfigImport = () => useImport.setState({ open: true })

const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase()

/** Import hosts (and their keys, jump hosts and forwards) from ~/.ssh/config. */
export function ImportConfigFlyout() {
  const { open } = useImport()
  const hosts = useApp((s) => s.hosts)
  const [found, setFound] = useState<ConfigHost[] | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [withKeys, setWithKeys] = useState(true)
  const [busy, setBusy] = useState(false)

  const exists = (c: ConfigHost) => hosts.some((h) => h.address === c.hostName && h.port === c.port && (!c.user || h.username === c.user))

  useEffect(() => {
    if (!open) return
    setFound(null)
    api.sshConfigScan().then((list) => {
      setFound(list)
      setPicked(new Set(list.filter((c) => !exists(c)).map((c) => c.alias)))
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  async function run() {
    if (!found) return
    setBusy(true)
    try {
      const chosen = found.filter((c) => picked.has(c.alias))
      // Map identity files to vault keys, importing them if asked.
      const keyFor = new Map<string, string>()
      let needPass = 0
      if (withKeys) {
        const scan = await api.keyScan()
        let vaultKeys = await api.keyList()
        const files = [...new Set(chosen.flatMap((c) => c.identityFiles))]
        for (const file of files) {
          const s = scan.find((k) => norm(k.path) === norm(file))
          const have = s?.fingerprint ? vaultKeys.find((k) => k.fingerprint === s.fingerprint) : undefined
          if (have) {
            keyFor.set(norm(file), have.id)
            continue
          }
          if (!s) continue
          if (s.encrypted) {
            needPass++
            continue
          }
          try {
            const k = await api.keyImport({ name: s.name, path: s.path })
            vaultKeys = [...vaultKeys, k]
            keyFor.set(norm(file), k.id)
          } catch {
            /* unreadable key: the host falls back to agent or password */
          }
        }
      }
      // Create hosts, then link jump hosts by alias.
      const byAlias = new Map<string, Host>()
      for (const h of hosts) byAlias.set(h.name, h)
      const created: [ConfigHost, Host][] = []
      for (const c of chosen) {
        const keyId = c.identityFiles.map((f) => keyFor.get(norm(f))).find(Boolean) ?? null
        const host = await api.hostSave({
          id: "",
          name: c.alias,
          group: "Imported",
          address: c.hostName,
          port: c.port,
          username: c.user,
          auth: keyId ? "key" : "ask",
          keyId,
          credentialId: null,
          color: null,
          notes: "From ~/.ssh/config",
          jumpHostId: null,
          forwards: c.forwards.map((f) => ({ ...f, id: crypto.randomUUID(), autoStart: true, label: "" })),
        })
        byAlias.set(c.alias, host)
        created.push([c, host])
      }
      for (const [c, host] of created) {
        const jump = c.proxyJump ? byAlias.get(c.proxyJump.split("@").pop()!.split(":")[0]) ?? byAlias.get(c.proxyJump) : undefined
        if (jump) await api.hostSave({ ...host, jumpHostId: jump.id })
      }
      await useApp.getState().loadData()
      toast.success(
        `Imported ${created.length} host${created.length === 1 ? "" : "s"}` +
          (needPass ? `. ${needPass} key${needPass === 1 ? " needs its" : "s need their"} passphrase: import ${needPass === 1 ? "it" : "them"} on the SSH keys page.` : "")
      )
      useImport.setState({ open: false })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open={open} onOpenChange={(o) => useImport.setState({ open: o })}>
      <SheetContent side="left" className="w-[420px] gap-0 sm:max-w-[420px]">
        <SheetHeader className="border-b">
          <SheetTitle>Import from ~/.ssh/config</SheetTitle>
          <SheetDescription>Hosts, users, ports, keys, jump hosts and forwards. Wildcard entries are skipped.</SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto p-3">
          {!found && (
            <div className="grid place-items-center p-8">
              <Spinner />
            </div>
          )}
          {found?.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">No hosts found in ~/.ssh/config.</p>}
          {found?.map((c) => {
            const dup = exists(c)
            return (
              <label key={c.alias} className="flex cursor-pointer items-start gap-3 rounded-md px-2 py-2 hover:bg-muted">
                <Checkbox
                  className="mt-0.5"
                  checked={picked.has(c.alias)}
                  onCheckedChange={(v) => {
                    const next = new Set(picked)
                    if (v) next.add(c.alias)
                    else next.delete(c.alias)
                    setPicked(next)
                  }}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-sm">
                    {c.alias} {dup && <span className="text-xs text-muted-foreground">(already saved)</span>}
                  </div>
                  <div className="truncate font-mono text-xs text-muted-foreground">
                    {c.user ? `${c.user}@` : ""}
                    {c.hostName}
                    {c.port !== 22 ? `:${c.port}` : ""}
                    {c.proxyJump ? ` via ${c.proxyJump}` : ""}
                    {c.forwards.length ? ` · ${c.forwards.length} forward${c.forwards.length > 1 ? "s" : ""}` : ""}
                  </div>
                </div>
              </label>
            )
          })}
        </div>
        <SheetFooter className="border-t">
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={withKeys} onCheckedChange={setWithKeys} /> Also import their keys into the vault
          </label>
          <Button variant="signal" onClick={run} disabled={busy || !picked.size}>
            {busy ? <Spinner /> : <FileInput />} Import {picked.size || ""} host{picked.size === 1 ? "" : "s"}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

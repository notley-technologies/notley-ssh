import { Check, KeyRound } from "lucide-react"
import { useEffect, useState } from "react"
import { create } from "zustand"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { api, errorMessage, type SshKey } from "@/lib/api"
import { installCommand } from "@/lib/authorized-keys"
import { getSession, useSessions } from "@/lib/session"
import { useApp } from "@/lib/store"
import { cn } from "@/lib/utils"

const useInstallKey = create<{ sessionId: string | null }>(() => ({ sessionId: null }))
export const openInstallKey = (sessionId: string) => useInstallKey.setState({ sessionId })

/** Left fly-out: put one of your vault keys on the server you're connected to (like ssh-copy-id). */
export function InstallKey({ sessionId }: { sessionId: string }) {
  const open = useInstallKey((s) => s.sessionId === sessionId)
  const close = () => useInstallKey.setState({ sessionId: null })
  return (
    <Sheet open={open} onOpenChange={(o) => !o && close()}>
      <SheetContent side="left" className="w-[440px] gap-0 sm:max-w-[440px]">
        {open && <InstallKeyBody sessionId={sessionId} onDone={close} />}
      </SheetContent>
    </Sheet>
  )
}

function InstallKeyBody({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const meta = useSessions((s) => s.meta[sessionId])
  const hosts = useApp((s) => s.hosts)
  const host = hosts.find((h) => h.id === meta?.target.hostId)
  const [keys, setKeys] = useState<SshKey[] | null>(null)
  const [keyId, setKeyId] = useState<string | null>(null)
  const [useForHost, setUseForHost] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    api
      .keyList()
      .then((k) => {
        setKeys(k)
        setKeyId(host?.keyId && k.some((x) => x.id === host.keyId) ? host.keyId : (k[0]?.id ?? null))
      })
      .catch((e) => setError(errorMessage(e)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const where = `${meta?.user || meta?.target.username}@${meta?.target.name}`

  async function install() {
    const key = keys?.find((k) => k.id === keyId)
    const s = getSession(sessionId)
    if (!key || !s?.backendId) return
    const cmd = installCommand(key.publicKey)
    if (!cmd) return setError("That public key doesn't look right, so it wasn't sent.")
    setBusy(true)
    setError("")
    try {
      const r = await api.sshExec(s.backendId, cmd)
      const had = r.stdout.includes("NOTLEY_HAD")
      if (!had && !r.stdout.includes("NOTLEY_ADDED")) {
        throw new Error((r.stderr || r.stdout).trim() || `The server didn't confirm the change (exit code ${r.code ?? "unknown"}).`)
      }
      let switched = false
      if (host && useForHost && (host.auth !== "key" || host.keyId !== key.id)) {
        await api.hostSave({ ...host, auth: "key", keyId: key.id })
        await useApp.getState().refreshHosts()
        switched = true
      }
      toast.success(
        had ? `${key.name} was already on ${where}` : `Installed ${key.name} on ${where}`,
        switched ? { description: `${host!.name} now signs in with this key.` } : undefined
      )
      onDone()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle>Install a key on this server</SheetTitle>
        <SheetDescription>
          Adds the key's public half to ~/.ssh/authorized_keys for <span className="font-mono">{where}</span>, so you can sign in without a password. The private
          key never leaves the vault.
        </SheetDescription>
      </SheetHeader>
      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {keys === null && !error && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner /> Loading your keys…
          </p>
        )}
        {keys?.length === 0 && (
          <div className="space-y-3 rounded-md border border-dashed p-4 text-sm text-muted-foreground">
            <p>There are no keys in the vault yet.</p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                onDone()
                useApp.getState().setView("keys")
              }}
            >
              <KeyRound /> Generate or import one
            </Button>
          </div>
        )}
        {!!keys?.length && (
          <div className="divide-y rounded-md border" role="radiogroup" aria-label="Key">
            {keys.map((k) => (
              <button
                key={k.id}
                role="radio"
                aria-checked={k.id === keyId}
                onClick={() => setKeyId(k.id)}
                className={cn("flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-muted/60", k.id === keyId && "bg-signal-subtle")}
              >
                <KeyRound className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{k.name}</span>
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {k.algorithm} · {k.fingerprint}
                  </span>
                </span>
                {k.id === keyId && <Check className="size-4 shrink-0 text-signal-text" />}
              </button>
            ))}
          </div>
        )}
        {host && !!keys?.length && (
          <label className="flex items-start gap-3 rounded-md border p-3">
            <Switch checked={useForHost} onCheckedChange={setUseForHost} className="mt-0.5" />
            <span className="text-sm">
              <span className="font-medium">Sign in to {host.name} with this key from now on</span>
              <span className="block text-xs text-muted-foreground">Changes the saved host's sign-in method to this key.</span>
            </span>
          </label>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
      <SheetFooter className="border-t">
        <Button variant="signal" onClick={install} disabled={busy || !keyId}>
          {busy ? <Spinner /> : <KeyRound />} Install key
        </Button>
      </SheetFooter>
    </>
  )
}

import { Fingerprint, KeyRound, LockKeyhole, ShieldCheck } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { LogoMark } from "@/components/notley/logo"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { api, errorMessage } from "@/lib/api"
import { useApp } from "@/lib/store"
import { cn } from "@/lib/utils"

function strength(pw: string): { score: number; label: string } {
  let score = 0
  if (pw.length >= 8) score++
  if (pw.length >= 12) score++
  if (pw.length >= 16) score++
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++
  if (/\d/.test(pw)) score++
  if (/[^A-Za-z0-9]/.test(pw)) score++
  const s = Math.min(4, Math.floor(score / 1.5))
  return { score: s, label: ["Too short", "Weak", "Fair", "Good", "Strong"][s] }
}

export function LockScreen({ exists }: { exists: boolean }) {
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const s = useMemo(() => strength(password), [password])
  const creating = !exists
  const [passkeys, setPasskeys] = useState(0)

  useEffect(() => {
    if (!creating) api.passkeyStatus().then((p) => setPasskeys(p.supported ? p.enrolled : 0)).catch(() => {})
  }, [creating])

  async function unlockWithPasskey() {
    setError("")
    setBusy(true)
    try {
      await api.passkeyUnlock()
      await useApp.getState().refreshVault()
      await useApp.getState().loadData()
    } catch (err) {
      const msg = errorMessage(err)
      if (msg !== "Cancelled.") setError(msg)
    } finally {
      setBusy(false)
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError("")
    if (creating) {
      if (password.length < 8) return setError("Use at least 8 characters.")
      if (password !== confirm) return setError("The passwords don't match.")
    }
    setBusy(true)
    try {
      if (creating) await api.vaultCreate(password)
      else await api.vaultUnlock(password)
      setPassword("")
      setConfirm("")
      await useApp.getState().refreshVault()
      await useApp.getState().loadData()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid h-full place-items-center bg-background bg-dots p-6">
      <form onSubmit={submit} className="ticks ticks-on w-full max-w-[380px] rounded-lg border bg-card p-7 shadow-sm">
        <div className="mb-6 flex items-center gap-3">
          <LogoMark className="size-9" />
          <div>
            <h1 className="text-base font-semibold">Notley SSH</h1>
            <p className="text-sm text-muted-foreground">{creating ? "Set up your vault" : "Unlock your vault"}</p>
          </div>
        </div>

        {creating && (
          <p className="mb-5 text-sm text-muted-foreground">
            Hosts, passwords and SSH keys are kept in an encrypted vault on this device. Choose a master password to
            protect it. There's no way to recover it if you forget it.
          </p>
        )}

        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="master">Master password</FieldLabel>
            <Input
              id="master"
              type="password"
              autoFocus
              autoComplete={creating ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
            />
            {creating && password && (
              <div className="flex items-center gap-2">
                <div className="flex flex-1 gap-1">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className={cn(
                        "h-1 flex-1 rounded-full bg-muted",
                        i < s.score && (s.score >= 3 ? "bg-success" : s.score === 2 ? "bg-signal" : "bg-destructive")
                      )}
                    />
                  ))}
                </div>
                <span className="w-16 text-right text-xs text-muted-foreground">{s.label}</span>
              </div>
            )}
          </Field>
          {creating && (
            <Field>
              <FieldLabel htmlFor="confirm">Confirm password</FieldLabel>
              <Input
                id="confirm"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                disabled={busy}
              />
            </Field>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
          <Button type="submit" variant="signal" size="lg" disabled={busy || !password}>
            {busy ? <Spinner /> : creating ? <ShieldCheck /> : <LockKeyhole />}
            {creating ? "Create vault" : "Unlock"}
          </Button>
          {passkeys > 0 && (
            <>
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" /> or <span className="h-px flex-1 bg-border" />
              </div>
              <Button type="button" variant="outline" size="lg" onClick={unlockWithPasskey} disabled={busy}>
                <Fingerprint /> Unlock with a passkey
              </Button>
            </>
          )}
          {creating && (
            <FieldDescription className="flex items-start gap-2 text-xs">
              <KeyRound className="mt-0.5 size-3.5 shrink-0" />
              Argon2id derives the key from your password, and XChaCha20-Poly1305 encrypts the vault.
            </FieldDescription>
          )}
        </FieldGroup>
      </form>
    </div>
  )
}

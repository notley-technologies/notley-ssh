import { Plus, X } from "lucide-react"
import { SelectMenu } from "@/components/notley/select-menu"
import { Button } from "@/components/ui/button"
import { FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import type { ForwardSpec } from "@/lib/api"

export const FORWARD_KINDS = [
  { value: "local", label: "Local (-L)" },
  { value: "remote", label: "Remote (-R)" },
  { value: "dynamic", label: "SOCKS (-D)" },
]

export function newForward(kind: ForwardSpec["kind"] = "local"): ForwardSpec {
  return {
    id: crypto.randomUUID(),
    kind,
    bindAddress: "127.0.0.1",
    bindPort: kind === "dynamic" ? 1080 : 8080,
    destHost: kind === "dynamic" ? "" : "localhost",
    destPort: kind === "dynamic" ? 0 : 80,
    autoStart: true,
    label: "",
  }
}

export function describeForward(f: ForwardSpec) {
  const bind = `${f.bindAddress === "127.0.0.1" ? "localhost" : f.bindAddress}:${f.bindPort}`
  if (f.kind === "dynamic") return `SOCKS proxy on ${bind}`
  if (f.kind === "local") return `${bind} → ${f.destHost}:${f.destPort} (via server)`
  return `server ${bind} → ${f.destHost}:${f.destPort} (this computer)`
}

const num = (v: string) => Number(v.replace(/\D/g, "").slice(0, 5)) || 0

/** Edit a list of port forwards. Used for saved hosts. */
export function ForwardsEditor({ value, onChange }: { value: ForwardSpec[]; onChange: (v: ForwardSpec[]) => void }) {
  const update = (id: string, p: Partial<ForwardSpec>) => onChange(value.map((f) => (f.id === id ? { ...f, ...p } : f)))
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <FieldLabel>Port forwarding</FieldLabel>
        <Button type="button" size="xs" variant="outline" onClick={() => onChange([...value, newForward()])}>
          <Plus /> Add
        </Button>
      </div>
      {value.length === 0 && (
        <FieldDescription>Tunnel ports through this connection: local, remote, or a SOCKS proxy for your browser.</FieldDescription>
      )}
      {value.map((f) => (
        <ForwardRow key={f.id} f={f} onChange={(p) => update(f.id, p)} onRemove={() => onChange(value.filter((x) => x.id !== f.id))} />
      ))}
    </div>
  )
}

export function ForwardRow({
  f,
  onChange,
  onRemove,
  hideAutoStart,
}: {
  f: ForwardSpec
  onChange: (p: Partial<ForwardSpec>) => void
  onRemove?: () => void
  hideAutoStart?: boolean
}) {
  return (
    <div className="space-y-2 rounded-md border bg-background/50 p-2">
      <div className="flex items-center gap-2">
        <SelectMenu
          className="h-7 w-32 text-xs"
          value={f.kind}
          onValueChange={(v) => onChange({ kind: v as ForwardSpec["kind"], ...(v === "dynamic" ? { destHost: "", destPort: 0 } : {}) })}
          options={FORWARD_KINDS}
        />
        <Input
          className="h-7 min-w-0 flex-1 font-mono text-xs"
          value={f.bindAddress}
          onChange={(e) => onChange({ bindAddress: e.target.value })}
          aria-label="Listen address"
          placeholder="127.0.0.1"
        />
        <span className="text-muted-foreground">:</span>
        <Input
          className="h-7 w-16 font-mono text-xs"
          inputMode="numeric"
          value={f.bindPort || ""}
          onChange={(e) => onChange({ bindPort: num(e.target.value) })}
          aria-label="Listen port"
        />
        {onRemove && (
          <button type="button" aria-label="Remove" onClick={onRemove} className="grid size-6 place-items-center rounded-sm text-muted-foreground hover:bg-muted">
            <X className="size-3.5" />
          </button>
        )}
      </div>
      {f.kind !== "dynamic" && (
        <div className="flex items-center gap-2">
          <span className="w-32 text-right text-xs text-muted-foreground">to</span>
          <Input
            className="h-7 min-w-0 flex-1 font-mono text-xs"
            value={f.destHost}
            onChange={(e) => onChange({ destHost: e.target.value })}
            aria-label="Destination host"
            placeholder="localhost"
          />
          <span className="text-muted-foreground">:</span>
          <Input
            className="h-7 w-16 font-mono text-xs"
            inputMode="numeric"
            value={f.destPort || ""}
            onChange={(e) => onChange({ destPort: num(e.target.value) })}
            aria-label="Destination port"
          />
          {onRemove && <span className="w-6" />}
        </div>
      )}
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate">{describeForward(f)}</span>
        {!hideAutoStart && (
          <label className="flex shrink-0 items-center gap-1.5">
            <Switch size="sm" checked={f.autoStart} onCheckedChange={(v) => onChange({ autoStart: v })} /> Start on connect
          </label>
        )}
      </div>
    </div>
  )
}

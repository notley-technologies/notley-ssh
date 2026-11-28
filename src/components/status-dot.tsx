import type { SessionStatus } from "@/lib/session"
import { cn } from "@/lib/utils"

export function StatusDot({ status, color, className }: { status: SessionStatus; color?: string | null; className?: string }) {
  const busy = status === "connecting" || status === "authenticating" || status === "opening"
  return (
    <span
      title={status}
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        status === "connected" && "bg-success",
        busy && "pulse-dot bg-signal",
        status === "error" && "bg-destructive",
        (status === "closed" || status === "idle") && "bg-muted-foreground/50",
        className
      )}
      style={status === "connected" && color ? { backgroundColor: color } : undefined}
    />
  )
}

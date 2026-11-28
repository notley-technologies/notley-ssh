import { cn } from "@/lib/utils"

export function Page({ title, intro, actions, children }: { title: string; intro?: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl px-8 py-8">
        <header className="mb-8 flex items-end justify-between gap-6 border-b pb-5">
          <div>
            <h1 className="text-display font-semibold">{title}</h1>
            {intro && <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{intro}</p>}
          </div>
          {actions && <div className="flex shrink-0 gap-2">{actions}</div>}
        </header>
        <div className="space-y-10">{children}</div>
      </div>
    </div>
  )
}

export function Section({ title, intro, children, className, actions }: { title: string; intro?: string; children: React.ReactNode; className?: string; actions?: React.ReactNode }) {
  return (
    <section className={cn("space-y-4", className)}>
      <div className="flex items-end justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold">{title}</h2>
          {intro && <p className="mt-0.5 text-sm text-muted-foreground">{intro}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  )
}

export function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 border-b py-3 last:border-b-0">
      <div className="min-w-0">
        <div className="text-sm">{label}</div>
        {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  )
}

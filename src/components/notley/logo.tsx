import * as React from "react"
import { cn } from "@/lib/utils"

/**
 * Notley "N" monogram: an ink tile with a paper N and signal-orange nodes.
 * Reads on both paper and ink backgrounds.
 */
function LogoMark({ className, ...props }: React.ComponentProps<"svg">) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      data-slot="logo-mark"
      className={cn("size-8 shrink-0", className)}
      {...props}
    >
      <rect x="1" y="1" width="30" height="30" rx="6" fill="#111317" stroke="rgb(255 255 255 / 0.15)" />
      <path
        d="M10 22V10l12 12V10"
        stroke="#f4f2ed"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="10" cy="10" r="2" fill="#f0581a" />
      <circle cx="22" cy="22" r="2" fill="#f0581a" />
    </svg>
  )
}

/** Monogram plus "Notley Technologies" wordmark. */
function Logo({
  className,
  markClassName,
  ...props
}: React.ComponentProps<"span"> & { markClassName?: string }) {
  return (
    <span
      data-slot="logo"
      className={cn("inline-flex items-center gap-2.5 text-sm font-semibold tracking-tight", className)}
      {...props}
    >
      <LogoMark className={markClassName} />
      <span>
        Notley <span className="font-normal text-muted-foreground">Technologies</span>
      </span>
    </span>
  )
}

export { Logo, LogoMark }

import * as React from "react"

/**
 * Minimal light/dark theme provider for client-rendered apps. Toggles the
 * `.dark` class on <html> and remembers the choice in localStorage. Exposes
 * the same `useTheme()` shape shadcn components expect from next-themes
 * (`theme`, `resolvedTheme`, `setTheme`), so they work unchanged.
 */
type Theme = "light" | "dark" | "system"

type ThemeContextValue = {
  theme: Theme
  resolvedTheme: "light" | "dark"
  setTheme: (theme: Theme) => void
}

const ThemeContext = React.createContext<ThemeContextValue | null>(null)

function systemTheme(): "light" | "dark" {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
}

function readStored(key: string): Theme | null {
  try {
    const v = localStorage.getItem(key)
    return v === "light" || v === "dark" || v === "system" ? v : null
  } catch {
    return null
  }
}

function ThemeProvider({
  children,
  defaultTheme = "light",
  storageKey = "notley-theme",
}: {
  children: React.ReactNode
  defaultTheme?: Theme
  storageKey?: string
}) {
  const [theme, setThemeState] = React.useState<Theme>(() => readStored(storageKey) ?? defaultTheme)
  const [system, setSystem] = React.useState<"light" | "dark">(systemTheme)

  React.useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)")
    const onChange = () => setSystem(mq.matches ? "dark" : "light")
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])

  const resolvedTheme = theme === "system" ? system : theme

  React.useEffect(() => {
    document.documentElement.classList.toggle("dark", resolvedTheme === "dark")
    document.documentElement.style.colorScheme = resolvedTheme
  }, [resolvedTheme])

  const setTheme = React.useCallback(
    (next: Theme) => {
      setThemeState(next)
      try {
        localStorage.setItem(storageKey, next)
      } catch {
        /* storage unavailable: keep the in-memory choice */
      }
    },
    [storageKey]
  )

  const value = React.useMemo(() => ({ theme, resolvedTheme, setTheme }), [theme, resolvedTheme, setTheme])
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

function useTheme(): ThemeContextValue {
  const ctx = React.useContext(ThemeContext)
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>")
  return ctx
}

export { ThemeProvider, useTheme, type Theme }

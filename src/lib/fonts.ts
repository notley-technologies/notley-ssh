export type FontOption = {
  id: string
  label: string
  /** CSS font-family list; the first entry is the font itself. */
  family: string
  bundled: boolean
  ligatures?: boolean
}

const FALLBACK = `ui-monospace, "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace`

export const FONTS: FontOption[] = [
  { id: "jetbrains", label: "JetBrains Mono", family: `"JetBrains Mono Variable", ${FALLBACK}`, bundled: true },
  { id: "fira", label: "Fira Code", family: `"Fira Code Variable", ${FALLBACK}`, bundled: true },
  { id: "source", label: "Source Code Pro", family: `"Source Code Pro Variable", ${FALLBACK}`, bundled: true },
  { id: "plex", label: "IBM Plex Mono", family: `"IBM Plex Mono", ${FALLBACK}`, bundled: true },
  { id: "geist", label: "Geist Mono", family: `"Geist Mono Variable", ${FALLBACK}`, bundled: true },
  { id: "cascadia-code", label: "Cascadia Code", family: `"Cascadia Code", ${FALLBACK}`, bundled: false },
  { id: "cascadia-mono", label: "Cascadia Mono", family: `"Cascadia Mono", ${FALLBACK}`, bundled: false },
  { id: "consolas", label: "Consolas", family: `Consolas, ${FALLBACK}`, bundled: false },
  { id: "sf-mono", label: "SF Mono", family: `"SF Mono", ${FALLBACK}`, bundled: false },
  { id: "menlo", label: "Menlo", family: `Menlo, ${FALLBACK}`, bundled: false },
  { id: "ubuntu-mono", label: "Ubuntu Mono", family: `"Ubuntu Mono", ${FALLBACK}`, bundled: false },
  { id: "dejavu", label: "DejaVu Sans Mono", family: `"DejaVu Sans Mono", ${FALLBACK}`, bundled: false },
  { id: "courier", label: "Courier New", family: `"Courier New", ${FALLBACK}`, bundled: false },
]

export function fontFamily(id: string, custom: string): string {
  if (id === "custom" && custom.trim()) return `"${custom.trim().replace(/"/g, "")}", ${FALLBACK}`
  return (FONTS.find((f) => f.id === id) ?? FONTS[0]).family
}

function firstFamily(family: string) {
  return family.split(",")[0].trim()
}

/** Whether a system font is installed. Bundled fonts are always available. */
export function isFontAvailable(f: FontOption): boolean {
  if (f.bundled) return true
  const name = firstFamily(f.family).replace(/"/g, "")
  // Compare widths against two generic fallbacks; a real font changes at least one.
  const canvas = document.createElement("canvas")
  const ctx = canvas.getContext("2d")
  if (!ctx) return true
  const sample = "mmmmmmmmmmlli10OQ@#"
  const width = (fam: string) => {
    ctx.font = `32px ${fam}`
    return ctx.measureText(sample).width
  }
  for (const base of ["monospace", "serif"]) {
    if (width(`"${name}", ${base}`) !== width(base)) return true
  }
  return false
}

/** Wait for a font (regular, bold and italic) to load before xterm measures it. */
export async function ensureFontLoaded(family: string, size: number) {
  const fam = firstFamily(family)
  try {
    await Promise.all([
      document.fonts.load(`${size}px ${fam}`),
      document.fonts.load(`bold ${size}px ${fam}`),
      document.fonts.load(`italic ${size}px ${fam}`),
    ])
  } catch {
    // A missing system font simply falls back.
  }
}

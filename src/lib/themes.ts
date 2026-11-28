import type { ITheme } from "@xterm/xterm"

export type UiColors = {
  /** Window title bar. Optional so themes made before it existed still load. */
  titlebar?: string
  background: string
  surface: string
  surface2: string
  border: string
  foreground: string
  muted: string
  accent: string
}

export type TermColors = {
  background: string
  foreground: string
  cursor: string
  selection: string
  black: string
  red: string
  green: string
  yellow: string
  blue: string
  magenta: string
  cyan: string
  white: string
  brightBlack: string
  brightRed: string
  brightGreen: string
  brightYellow: string
  brightBlue: string
  brightMagenta: string
  brightCyan: string
  brightWhite: string
}

export type Theme = {
  id: string
  name: string
  dark: boolean
  builtin?: boolean
  ui: UiColors
  term: TermColors
}

export const ANSI_KEYS = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const satisfies readonly (keyof TermColors)[]

type Ansi = [string, string, string, string, string, string, string, string]

function term(
  base: { background: string; foreground: string; cursor: string; selection: string },
  normal: Ansi,
  bright: Ansi
): TermColors {
  const [black, red, green, yellow, blue, magenta, cyan, white] = normal
  const [bBlack, bRed, bGreen, bYellow, bBlue, bMagenta, bCyan, bWhite] = bright
  return {
    ...base,
    black,
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan,
    white,
    brightBlack: bBlack,
    brightRed: bRed,
    brightGreen: bGreen,
    brightYellow: bYellow,
    brightBlue: bBlue,
    brightMagenta: bMagenta,
    brightCyan: bCyan,
    brightWhite: bWhite,
  }
}

export const BUILTIN_THEMES: Theme[] = [
  {
    id: "notley-ink",
    name: "Notley Ink",
    dark: true,
    builtin: true,
    ui: {
      background: "#111317",
      surface: "#1a1d22",
      surface2: "#2b2f37",
      border: "#2a2d33",
      foreground: "#f4f2ed",
      muted: "#a3a6ad",
      accent: "#ff7a3d",
      titlebar: "#0a0b0e",
    },
    term: term(
      { background: "#111317", foreground: "#e8e6e1", cursor: "#ff7a3d", selection: "#ff7a3d40" },
      ["#2b2f37", "#f97066", "#3ccf8e", "#f5c451", "#6aa7ff", "#c792ea", "#5fd7d7", "#d6d3cc"],
      ["#5a5f6a", "#ff8a80", "#5ee0a5", "#ffd77a", "#8fbcff", "#dcaaf5", "#82e6e6", "#f4f2ed"]
    ),
  },
  {
    id: "notley-paper",
    name: "Notley Paper",
    dark: false,
    builtin: true,
    ui: {
      background: "#f4f2ed",
      surface: "#ffffff",
      surface2: "#ebe8e0",
      border: "#dedad0",
      foreground: "#111317",
      muted: "#63676e",
      accent: "#d9480f",
      titlebar: "#e6e1d6",
    },
    term: term(
      { background: "#fbfaf7", foreground: "#1a1d22", cursor: "#d9480f", selection: "#f0581a33" },
      ["#111317", "#b42318", "#1f7a4d", "#8a5a00", "#1f5fbf", "#7c3aed", "#0f7c86", "#8a8f98"],
      ["#63676e", "#d92d20", "#1f9d63", "#a66d00", "#2f74e0", "#9b5cff", "#1597a3", "#b9b4a6"]
    ),
  },
  {
    id: "midnight",
    name: "Midnight",
    dark: true,
    builtin: true,
    ui: {
      background: "#0d1321",
      surface: "#121a2c",
      surface2: "#1c2740",
      border: "#1f2a42",
      foreground: "#e6ecf7",
      muted: "#8b98b3",
      accent: "#5b9cff",
      titlebar: "#080d18",
    },
    term: term(
      { background: "#0d1321", foreground: "#d8e0ef", cursor: "#5b9cff", selection: "#5b9cff40" },
      ["#1c2740", "#ff6b81", "#4fd6a0", "#ffcb6b", "#5b9cff", "#b392f0", "#4fc3dc", "#c3cde0"],
      ["#4b5a7a", "#ff8fa0", "#7ae6bb", "#ffdb94", "#8ab8ff", "#cdb4ff", "#7fd8ea", "#f2f5fb"]
    ),
  },
  {
    id: "ember",
    name: "Ember",
    dark: true,
    builtin: true,
    ui: {
      background: "#18110e",
      surface: "#211814",
      surface2: "#33241e",
      border: "#33251f",
      foreground: "#f3e5d8",
      muted: "#b29d8c",
      accent: "#ff9f43",
      titlebar: "#100a08",
    },
    term: term(
      { background: "#18110e", foreground: "#efdccb", cursor: "#ff9f43", selection: "#ff9f4338" },
      ["#33241e", "#ef6f5e", "#a6c15a", "#f4b35e", "#7fa7d9", "#d48cb8", "#6fc2b0", "#dccbbb"],
      ["#6b5649", "#ff8f7f", "#bfd877", "#ffc982", "#9fc1ea", "#e8a8cf", "#8ed8c7", "#fff3e6"]
    ),
  },
  {
    id: "forest",
    name: "Forest",
    dark: true,
    builtin: true,
    ui: {
      background: "#0f1612",
      surface: "#141e18",
      surface2: "#1e2c23",
      border: "#203027",
      foreground: "#dfeee3",
      muted: "#8fa898",
      accent: "#4ade80",
      titlebar: "#090f0c",
    },
    term: term(
      { background: "#0f1612", foreground: "#d4e6d9", cursor: "#4ade80", selection: "#4ade8033" },
      ["#1e2c23", "#f2777a", "#4ade80", "#e6c86e", "#6cb6eb", "#c59be8", "#5cd6c0", "#c8d8cc"],
      ["#4c6455", "#ff9a9c", "#86efac", "#f3dc97", "#93cbf2", "#dcbaf5", "#8ae6d4", "#f0f8f2"]
    ),
  },
  {
    id: "dusk",
    name: "Dusk",
    dark: true,
    builtin: true,
    ui: {
      background: "#15111e",
      surface: "#1c1728",
      surface2: "#2a2238",
      border: "#2c2440",
      foreground: "#ece6f7",
      muted: "#a499b8",
      accent: "#c084fc",
      titlebar: "#0e0b15",
    },
    term: term(
      { background: "#15111e", foreground: "#e2dbf0", cursor: "#c084fc", selection: "#c084fc38" },
      ["#2a2238", "#ff7aa2", "#7ee0a7", "#f7cf7a", "#82aaff", "#c084fc", "#78d6e6", "#d0c8de"],
      ["#5c5070", "#ff9cbc", "#a3ecc3", "#fbe0a4", "#a8c4ff", "#d8b4fe", "#a1e5f0", "#faf7ff"]
    ),
  },
  {
    id: "harbor",
    name: "Harbor",
    dark: true,
    builtin: true,
    ui: {
      background: "#0b1a1c",
      surface: "#0f2326",
      surface2: "#183236",
      border: "#1a3438",
      foreground: "#dff3f1",
      muted: "#8db0ad",
      accent: "#2dd4bf",
      titlebar: "#061214",
    },
    term: term(
      { background: "#0b1a1c", foreground: "#d2eae7", cursor: "#2dd4bf", selection: "#2dd4bf33" },
      ["#183236", "#f47e7e", "#6fdc9a", "#f0c674", "#6db3f2", "#c49af2", "#2dd4bf", "#c5dcd9"],
      ["#4b6b6e", "#ff9e9e", "#97e9b8", "#f7d89c", "#97c9f6", "#d9b9f7", "#7ce8d8", "#f2fbfa"]
    ),
  },
  {
    id: "mono",
    name: "High Contrast",
    dark: true,
    builtin: true,
    ui: {
      background: "#000000",
      surface: "#0b0b0b",
      surface2: "#1c1c1c",
      border: "#3a3a3a",
      foreground: "#ffffff",
      muted: "#c4c4c4",
      accent: "#ffd400",
      titlebar: "#000000",
    },
    term: term(
      { background: "#000000", foreground: "#ffffff", cursor: "#ffd400", selection: "#ffd40055" },
      ["#000000", "#ff5555", "#55ff55", "#ffff55", "#5c9dff", "#ff55ff", "#55ffff", "#d0d0d0"],
      ["#808080", "#ff8080", "#80ff80", "#ffff99", "#8fbcff", "#ff99ff", "#99ffff", "#ffffff"]
    ),
  },
  {
    id: "glacier",
    name: "Glacier",
    dark: false,
    builtin: true,
    ui: {
      background: "#f2f5f8",
      surface: "#ffffff",
      surface2: "#e4eaf0",
      border: "#d6dee7",
      foreground: "#0f1b2a",
      muted: "#5a6b7f",
      accent: "#0e7490",
      titlebar: "#dde5ee",
    },
    term: term(
      { background: "#fafcfe", foreground: "#14233a", cursor: "#0e7490", selection: "#0e749033" },
      ["#14233a", "#c2304a", "#16794c", "#8f6200", "#1d5fc4", "#8044c9", "#0e7490", "#8796a8"],
      ["#5a6b7f", "#e0455f", "#1f9a62", "#b07a00", "#3a7ae0", "#9a5fe0", "#1592b3", "#c3cdd8"]
    ),
  },
  {
    id: "sandstone",
    name: "Sandstone",
    dark: false,
    builtin: true,
    ui: {
      background: "#f5eee3",
      surface: "#fffaf3",
      surface2: "#ebe1d1",
      border: "#e0d3bf",
      foreground: "#2a1f14",
      muted: "#7a6a58",
      accent: "#b45309",
      titlebar: "#e9dfcd",
    },
    term: term(
      { background: "#fdf8f0", foreground: "#2f2418", cursor: "#b45309", selection: "#b4530930" },
      ["#2f2418", "#b3261e", "#4d7c0f", "#a16207", "#2563a8", "#9d3f8f", "#0f766e", "#8c7b66"],
      ["#7a6a58", "#d1392f", "#65a30d", "#ca8a04", "#3b7bc8", "#b9529f", "#14958b", "#c9b8a0"]
    ),
  },
]

export function toXtermTheme(t: TermColors): ITheme {
  const { selection, ...rest } = t
  return {
    ...rest,
    cursorAccent: t.background,
    selectionBackground: selection,
    selectionInactiveBackground: selection,
  }
}

/** Push a theme's UI colors into the kit's CSS tokens. */
export function applyUiTheme(theme: Theme) {
  const root = document.documentElement
  root.classList.toggle("dark", theme.dark)
  root.style.colorScheme = theme.dark ? "dark" : "light"
  const u = theme.ui
  const mix = (c: string, pct: number, base = "transparent") => `color-mix(in oklab, ${c} ${pct}%, ${base})`
  const vars: Record<string, string> = {
    "--background": u.background,
    "--foreground": u.foreground,
    "--card": u.surface,
    "--card-foreground": u.foreground,
    "--popover": u.surface,
    "--popover-foreground": u.foreground,
    "--primary": u.foreground,
    "--primary-foreground": u.background,
    "--secondary": u.surface2,
    "--secondary-foreground": u.foreground,
    "--muted": u.surface2,
    "--muted-foreground": u.muted,
    "--accent": u.surface2,
    "--accent-foreground": u.foreground,
    "--border": u.border,
    "--input": mix(u.foreground, 20, u.border),
    "--ring": u.accent,
    "--signal": u.accent,
    "--signal-foreground": theme.dark ? u.background : "#ffffff",
    "--signal-text": u.accent,
    "--signal-subtle": mix(u.accent, 15),
    "--sidebar": u.surface,
    "--sidebar-foreground": u.foreground,
    "--sidebar-primary": u.accent,
    "--sidebar-primary-foreground": u.background,
    "--sidebar-accent": u.surface2,
    "--sidebar-accent-foreground": u.foreground,
    "--sidebar-border": u.border,
    "--sidebar-ring": u.accent,
    "--term-bg": theme.term.background,
    "--titlebar": u.titlebar ?? u.surface,
  }
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v)
}

export function cloneTheme(t: Theme, name: string): Theme {
  return {
    ...structuredClone(t),
    id: `custom-${crypto.randomUUID().slice(0, 8)}`,
    name,
    builtin: false,
  }
}

export function isValidTheme(x: unknown): x is Theme {
  if (!x || typeof x !== "object") return false
  const t = x as Theme
  return (
    typeof t.name === "string" &&
    typeof t.dark === "boolean" &&
    !!t.ui &&
    !!t.term &&
    ANSI_KEYS.every((k) => typeof t.term[k] === "string") &&
    typeof t.term.background === "string"
  )
}

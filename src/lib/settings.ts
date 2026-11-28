import { create } from "zustand"
import { api, isTauri } from "./api"
import { BUILTIN_THEMES, applyUiTheme, isValidTheme, type Theme } from "./themes"

export type Settings = {
  themeId: string
  customThemes: Theme[]
  fontId: string
  customFont: string
  fontSize: number
  lineHeight: number
  letterSpacing: number
  fontWeight: number
  fontWeightBold: number
  cursorStyle: "block" | "bar" | "underline"
  cursorBlink: boolean
  scrollback: number
  copyOnSelect: boolean
  rightClickPaste: boolean
  confirmMultilinePaste: boolean
  webgl: boolean
  assistEnabled: boolean
  assistGhost: boolean
  assistBar: boolean
  assistFixes: boolean
  assistRemoteMan: boolean
  autoLockMinutes: number
  /** Lock the vault when Windows locks. */
  lockWithWindows: boolean
  /** Keep the window out of screenshots, recordings and screen sharing. */
  hideFromCapture: boolean
  /** Look for new versions in the background. */
  autoUpdate: boolean
  sidebarOpen: boolean
  filesOpen: boolean
  statsBar: boolean
  autoReconnect: boolean
  highlightKeywords: boolean
  /** Raise text contrast where a program's colors would be unreadable. */
  readableColors: boolean
  notifyLongCommands: boolean
  notifyAfterSeconds: number
  restoreTabs: boolean
  pingHosts: boolean
  aiEnabled: boolean
  aiProviderId: string
  /** Send the OS and current folder with AI requests. */
  aiIncludeEnvironment: boolean
  filesShowHidden: boolean
  /** Where downloads go; empty means the system Downloads folder. */
  downloadDir: string
}

export const DEFAULT_SETTINGS: Settings = {
  themeId: "notley-ink",
  customThemes: [],
  fontId: "jetbrains",
  customFont: "",
  fontSize: 14,
  lineHeight: 1.2,
  letterSpacing: 0,
  fontWeight: 400,
  fontWeightBold: 700,
  cursorStyle: "block",
  cursorBlink: true,
  scrollback: 10000,
  copyOnSelect: false,
  rightClickPaste: true,
  confirmMultilinePaste: true,
  webgl: true,
  assistEnabled: true,
  assistGhost: true,
  assistBar: true,
  assistFixes: true,
  assistRemoteMan: true,
  autoLockMinutes: 15,
  lockWithWindows: true,
  hideFromCapture: false,
  autoUpdate: true,
  sidebarOpen: true,
  filesOpen: false,
  statsBar: true,
  autoReconnect: true,
  highlightKeywords: true,
  readableColors: true,
  notifyLongCommands: true,
  notifyAfterSeconds: 15,
  restoreTabs: true,
  pingHosts: true,
  aiEnabled: true,
  aiProviderId: "",
  aiIncludeEnvironment: true,
  filesShowHidden: false,
  downloadDir: "",
}

type SettingsStore = Settings & {
  loaded: boolean
  load: () => Promise<void>
  set: (patch: Partial<Settings>) => void
  theme: () => Theme
  allThemes: () => Theme[]
  saveTheme: (t: Theme) => void
  deleteTheme: (id: string) => void
}

let saveTimer: number | undefined

function persist(s: Settings) {
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => {
    const json = JSON.stringify(s, null, 2)
    if (isTauri) api.settingsSave(json).catch(() => {})
    else localStorage.setItem("notley-ssh-settings", json)
  }, 300)
}

function pick(s: SettingsStore): Settings {
  const out = {} as Record<string, unknown>
  for (const k of Object.keys(DEFAULT_SETTINGS)) out[k] = s[k as keyof Settings]
  return out as Settings
}

export const useSettings = create<SettingsStore>((set, get) => ({
  ...DEFAULT_SETTINGS,
  loaded: false,
  async load() {
    let raw: string | null = null
    try {
      raw = isTauri ? await api.settingsLoad() : localStorage.getItem("notley-ssh-settings")
    } catch {
      raw = null
    }
    let parsed: Partial<Settings> = {}
    try {
      parsed = raw ? JSON.parse(raw) : {}
    } catch {
      parsed = {}
    }
    const customThemes = Array.isArray(parsed.customThemes) ? parsed.customThemes.filter(isValidTheme) : []
    set({ ...DEFAULT_SETTINGS, ...parsed, customThemes, loaded: true })
    applyUiTheme(get().theme())
  },
  set(patch) {
    set(patch)
    if ("themeId" in patch || "customThemes" in patch) applyUiTheme(get().theme())
    persist(pick(get()))
  },
  allThemes: () => [...BUILTIN_THEMES, ...get().customThemes],
  theme: () => get().allThemes().find((t) => t.id === get().themeId) ?? BUILTIN_THEMES[0],
  saveTheme(t) {
    const list = get().customThemes.filter((x) => x.id !== t.id)
    get().set({ customThemes: [...list, { ...t, builtin: false }] })
  },
  deleteTheme(id) {
    const s = get()
    s.set({
      customThemes: s.customThemes.filter((t) => t.id !== id),
      themeId: s.themeId === id ? DEFAULT_SETTINGS.themeId : s.themeId,
    })
  },
}))

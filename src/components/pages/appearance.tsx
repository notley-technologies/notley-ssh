import { Check, Copy, FileJson, Palette, Trash2 } from "lucide-react"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { ColorField } from "@/components/color-field"
import { SelectMenu } from "@/components/notley/select-menu"
import { Page, Row, Section } from "@/components/pages/page"
import { TerminalPreview } from "@/components/terminal-preview"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { copyText } from "@/lib/clipboard"
import { FONTS, fontFamily, isFontAvailable } from "@/lib/fonts"
import { useSettings } from "@/lib/settings"
import { ANSI_KEYS, cloneTheme, isValidTheme, type TermColors, type Theme, type UiColors } from "@/lib/themes"
import { cn } from "@/lib/utils"

const UI_LABELS: Record<keyof UiColors, string> = {
  titlebar: "Title bar",
  background: "Background",
  surface: "Panels",
  surface2: "Raised",
  border: "Borders",
  foreground: "Text",
  muted: "Secondary text",
  accent: "Accent",
}

const TERM_BASE: { key: keyof TermColors; label: string; alpha?: boolean }[] = [
  { key: "background", label: "Background" },
  { key: "foreground", label: "Text" },
  { key: "cursor", label: "Cursor" },
  { key: "selection", label: "Selection", alpha: true },
]

const ansiLabel = (k: string) => k.replace("bright", "bright ").replace(/([A-Z])/g, (m) => m.toLowerCase())

export function AppearancePage() {
  const s = useSettings()
  const themes = s.allThemes()
  const active = s.theme()
  const [importing, setImporting] = useState(false)
  const family = fontFamily(s.fontId, s.customFont)

  const customize = () => {
    if (active.builtin) {
      const t = cloneTheme(active, `${active.name} (custom)`)
      s.saveTheme(t)
      s.set({ themeId: t.id })
      toast("Made an editable copy. Changes apply as you make them")
    }
  }
  const edit = (patch: (t: Theme) => Theme) => {
    if (active.builtin) return
    s.saveTheme(patch(structuredClone(active)))
  }

  return (
    <Page title="Appearance" intro="Themes color the whole app and the terminal. Pick one, or customize a copy.">
      <Section title="Theme">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
          {themes.map((t) => (
            <button
              key={t.id}
              onClick={() => s.set({ themeId: t.id })}
              className={cn("ticks group overflow-hidden rounded-md border text-left", t.id === active.id && "ticks-on ring-1 ring-signal")}
            >
              <div className="h-2.5 border-b" style={{ background: t.ui.titlebar ?? t.ui.surface, borderColor: t.ui.border }} />
              <div className="p-3" style={{ background: t.term.background }}>
                <div className="mb-2 flex gap-1">
                  {(["red", "green", "yellow", "blue", "magenta", "cyan"] as const).map((k) => (
                    <span key={k} className="h-2 flex-1 rounded-[1px]" style={{ background: t.term[k] }} />
                  ))}
                </div>
                <div className="font-mono text-xs leading-4" style={{ color: t.term.foreground }}>
                  <span style={{ color: t.term.green }}>~</span> <span style={{ color: t.term.blue }}>$</span> ssh prod
                  <span className="ml-0.5 inline-block h-3 w-1.5 align-middle" style={{ background: t.term.cursor }} />
                </div>
              </div>
              <div className="flex items-center gap-2 border-t px-3 py-2 text-xs" style={{ background: t.ui.surface, color: t.ui.foreground, borderColor: t.ui.border }}>
                <span className="size-2 rounded-full" style={{ background: t.ui.accent }} />
                <span className="truncate">{t.name}</span>
                {t.id === active.id && <Check className="ml-auto size-3.5" />}
              </div>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={customize} disabled={!active.builtin}>
            <Palette /> {active.builtin ? `Customize ${active.name}` : "Editing below"}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              copyText(JSON.stringify({ ...active, id: undefined, builtin: undefined }, null, 2))
              toast.success("Theme JSON copied")
            }}
          >
            <Copy /> Copy as JSON
          </Button>
          <Button variant="ghost" onClick={() => setImporting(true)}>
            <FileJson /> Import JSON
          </Button>
        </div>
      </Section>

      {!active.builtin && (
        <Section
          title="Customize"
          intro="Changes apply right away."
          actions={
            <Button variant="destructive" size="sm" onClick={() => s.deleteTheme(active.id)}>
              <Trash2 /> Delete theme
            </Button>
          }
        >
          <div className="grid gap-6 lg:grid-cols-[1fr_minmax(0,420px)]">
            <div className="space-y-6">
              <div className="flex items-end gap-4">
                <label className="flex-1">
                  <span className="text-xs text-muted-foreground">Name</span>
                  <Input value={active.name} onChange={(e) => edit((t) => ({ ...t, name: e.target.value }))} />
                </label>
                <label className="flex items-center gap-2 pb-2 text-sm">
                  <Switch checked={active.dark} onCheckedChange={(v) => edit((t) => ({ ...t, dark: v }))} /> Dark
                </label>
              </div>
              <div>
                <h3 className="mb-2 text-xs font-medium text-muted-foreground">App colors</h3>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {(Object.keys(UI_LABELS) as (keyof UiColors)[]).map((k) => (
                    <ColorField key={k} label={UI_LABELS[k]} value={active.ui[k] ?? active.ui.surface} onChange={(v) => edit((t) => ({ ...t, ui: { ...t.ui, [k]: v } }))} />
                  ))}
                </div>
              </div>
              <div>
                <h3 className="mb-2 text-xs font-medium text-muted-foreground">Terminal</h3>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {TERM_BASE.map((x) => (
                    <ColorField
                      key={x.key}
                      label={x.label}
                      alpha={x.alpha}
                      value={active.term[x.key]}
                      onChange={(v) => edit((t) => ({ ...t, term: { ...t.term, [x.key]: v } }))}
                    />
                  ))}
                </div>
              </div>
              <div>
                <h3 className="mb-2 text-xs font-medium text-muted-foreground">The 16 ANSI colors</h3>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {ANSI_KEYS.map((k) => (
                    <ColorField key={k} label={ansiLabel(k)} value={active.term[k]} onChange={(v) => edit((t) => ({ ...t, term: { ...t.term, [k]: v } }))} />
                  ))}
                </div>
              </div>
            </div>
            <div className="lg:sticky lg:top-4 lg:self-start">
              <TerminalPreview colors={active.term} fontFamily={family} fontSize={s.fontSize} lineHeight={s.lineHeight} fontWeight={s.fontWeight} fontWeightBold={s.fontWeightBold} cursorStyle={s.cursorStyle} />
            </div>
          </div>
        </Section>
      )}

      <FontSection />

      <Sheet open={importing} onOpenChange={setImporting}>
        <SheetContent side="left" className="w-[420px] gap-0 sm:max-w-[420px]">
          <ImportTheme onDone={() => setImporting(false)} />
        </SheetContent>
      </Sheet>
    </Page>
  )
}

function FontSection() {
  const s = useSettings()
  const options = useMemo(
    () => [
      ...FONTS.map((f) => {
        const ok = isFontAvailable(f)
        return { value: f.id, label: `${f.label}${f.bundled ? "" : ok ? " (system)" : " (not installed)"}`, disabled: !ok }
      }),
      { value: "custom", label: "Other installed font…" },
    ],
    []
  )
  const family = fontFamily(s.fontId, s.customFont)
  return (
    <Section title="Font and cursor">
      <div className="grid gap-6 lg:grid-cols-[1fr_minmax(0,420px)]">
        <div className="rounded-md border bg-card px-4">
          <Row label="Font">
            <SelectMenu className="w-60" value={s.fontId} onValueChange={(v) => s.set({ fontId: v })} options={options} />
          </Row>
          {s.fontId === "custom" && (
            <Row label="Font name" hint="Any monospace font installed on this computer.">
              <Input className="w-60" value={s.customFont} onChange={(e) => s.set({ customFont: e.target.value })} placeholder="e.g. Iosevka" />
            </Row>
          )}
          <SliderRow label="Size" value={s.fontSize} min={9} max={28} step={1} unit="px" onChange={(v) => s.set({ fontSize: v })} />
          <SliderRow label="Line height" value={s.lineHeight} min={1} max={1.8} step={0.05} onChange={(v) => s.set({ lineHeight: v })} />
          <SliderRow label="Letter spacing" value={s.letterSpacing} min={-1} max={4} step={0.5} unit="px" onChange={(v) => s.set({ letterSpacing: v })} />
          <SliderRow label="Weight" value={s.fontWeight} min={200} max={600} step={100} onChange={(v) => s.set({ fontWeight: v })} />
          <SliderRow label="Bold weight" value={s.fontWeightBold} min={500} max={900} step={100} onChange={(v) => s.set({ fontWeightBold: v })} />
          <Row label="Cursor">
            <ToggleGroup type="single" variant="outline" size="sm" value={s.cursorStyle} onValueChange={(v) => v && s.set({ cursorStyle: v as "block" })}>
              <ToggleGroupItem value="block">Block</ToggleGroupItem>
              <ToggleGroupItem value="bar">Bar</ToggleGroupItem>
              <ToggleGroupItem value="underline">Underline</ToggleGroupItem>
            </ToggleGroup>
          </Row>
          <Row label="Blinking cursor">
            <Switch checked={s.cursorBlink} onCheckedChange={(v) => s.set({ cursorBlink: v })} />
          </Row>
        </div>
        <div className="lg:sticky lg:top-4 lg:self-start">
          <TerminalPreview
            colors={s.theme().term}
            fontFamily={family}
            fontSize={s.fontSize}
            lineHeight={s.lineHeight}
            letterSpacing={s.letterSpacing}
            fontWeight={s.fontWeight}
            fontWeightBold={s.fontWeightBold}
            cursorStyle={s.cursorStyle}
          />
        </div>
      </div>
    </Section>
  )
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  unit = "",
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  unit?: string
  onChange: (v: number) => void
}) {
  return (
    <Row label={label}>
      <Slider className="w-44" value={[value]} min={min} max={max} step={step} onValueChange={([v]) => onChange(Number(v.toFixed(2)))} />
      <span className="w-12 text-right font-mono text-xs text-muted-foreground">
        {value}
        {unit}
      </span>
    </Row>
  )
}

function ImportTheme({ onDone }: { onDone: () => void }) {
  const [text, setText] = useState("")
  const [error, setError] = useState("")
  const go = () => {
    try {
      const parsed = JSON.parse(text)
      if (!isValidTheme(parsed)) throw new Error()
      const t = cloneTheme({ ...(parsed as Theme), id: "x" }, (parsed as Theme).name)
      useSettings.getState().saveTheme(t)
      useSettings.getState().set({ themeId: t.id })
      toast.success(`Imported ${t.name}`)
      onDone()
    } catch {
      setError("That isn't a Notley SSH theme. Copy one with “Copy as JSON” to see the format.")
    }
  }
  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle>Import a theme</SheetTitle>
        <SheetDescription>Paste a theme's JSON.</SheetDescription>
      </SheetHeader>
      <div className="flex-1 space-y-2 p-4">
        <Textarea rows={16} value={text} onChange={(e) => setText(e.target.value)} className="font-mono text-xs" spellCheck={false} />
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
      <SheetFooter className="border-t">
        <Button onClick={go} disabled={!text.trim()}>
          Import
        </Button>
      </SheetFooter>
    </>
  )
}

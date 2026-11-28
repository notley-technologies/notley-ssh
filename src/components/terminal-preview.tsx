import type { TermColors } from "@/lib/themes"

type Span = { t: string; c?: keyof TermColors; b?: boolean; i?: boolean; u?: boolean; bg?: keyof TermColors }

const LINES: Span[][] = [
  [{ t: "deploy@web-01", c: "green", b: true }, { t: ":" }, { t: "~/app", c: "blue", b: true }, { t: "$ " }, { t: "ls -la" }],
  [{ t: "drwxr-xr-x  5 deploy staff  160 " }, { t: "src", c: "blue", b: true }],
  [{ t: "-rwxr-xr-x  1 deploy staff 2.1K " }, { t: "deploy.sh", c: "green", b: true }],
  [{ t: "lrwxr-xr-x  1 deploy staff   12 " }, { t: "current", c: "cyan", b: true }, { t: " -> releases/42" }],
  [{ t: "deploy@web-01", c: "green", b: true }, { t: ":" }, { t: "~/app", c: "blue", b: true }, { t: "$ " }, { t: "git status" }],
  [{ t: "  modified:   ", c: "red" }, { t: "src/server.rs", c: "red" }],
  [{ t: "  new file:   ", c: "green" }, { t: "src/vault.rs", c: "green" }],
  [{ t: "warning: ", c: "yellow", b: true }, { t: "bold", b: true }, { t: ", " }, { t: "italic", i: true }, { t: ", " }, { t: "underline", u: true }, { t: " and " }, { t: "bold italic", b: true, i: true, c: "magenta" }],
]

const ANSI: (keyof TermColors)[] = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"]

export function TerminalPreview({
  colors,
  fontFamily,
  fontSize = 13,
  lineHeight = 1.3,
  letterSpacing = 0,
  fontWeight = 400,
  fontWeightBold = 700,
  cursorStyle = "block",
}: {
  colors: TermColors
  fontFamily: string
  fontSize?: number
  lineHeight?: number
  letterSpacing?: number
  fontWeight?: number
  fontWeightBold?: number
  cursorStyle?: "block" | "bar" | "underline"
}) {
  return (
    <div
      className="overflow-hidden rounded-md border p-4 shadow-sm"
      style={{ background: colors.background, color: colors.foreground, fontFamily, fontSize, lineHeight, letterSpacing, fontWeight }}
    >
      {LINES.map((line, i) => (
        <div key={i} className="whitespace-pre">
          {line.map((s, j) => (
            <span
              key={j}
              style={{
                color: s.c ? colors[s.c] : undefined,
                background: s.bg ? colors[s.bg] : undefined,
                fontWeight: s.b ? fontWeightBold : undefined,
                fontStyle: s.i ? "italic" : undefined,
                textDecoration: s.u ? "underline" : undefined,
              }}
            >
              {s.t}
            </span>
          ))}
        </div>
      ))}
      <div className="whitespace-pre">
        <span style={{ color: colors.green, fontWeight: fontWeightBold }}>deploy@web-01</span>:<span style={{ color: colors.blue, fontWeight: fontWeightBold }}>~/app</span>$ <span style={{ background: colors.selection }}>selected text</span>{" "}
        <span
          style={{
            background: cursorStyle === "block" ? colors.cursor : undefined,
            borderLeft: cursorStyle === "bar" ? `2px solid ${colors.cursor}` : undefined,
            borderBottom: cursorStyle === "underline" ? `2px solid ${colors.cursor}` : undefined,
            color: cursorStyle === "block" ? colors.background : undefined,
          }}
        >
          {" "}
        </span>
      </div>
      <div className="mt-3 flex gap-1">
        {ANSI.map((k) => (
          <span key={k} className="h-3 flex-1 rounded-[2px]" style={{ background: colors[k] }} title={k} />
        ))}
      </div>
      <div className="mt-1 flex gap-1">
        {ANSI.map((k) => {
          const bk = ("bright" + k[0].toUpperCase() + k.slice(1)) as keyof TermColors
          return <span key={k} className="h-3 flex-1 rounded-[2px]" style={{ background: colors[bk] }} title={bk} />
        })}
      </div>
    </div>
  )
}

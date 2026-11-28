import { HexAlphaColorPicker, HexColorPicker } from "react-colorful"
import { useEffect, useState } from "react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i

/** A color swatch that opens a picker, with an editable hex value. */
export function ColorField({
  label,
  value,
  onChange,
  alpha,
  className,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  alpha?: boolean
  className?: string
}) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const Picker = alpha ? HexAlphaColorPicker : HexColorPicker
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <Popover>
        <PopoverTrigger asChild>
          <button
            aria-label={`${label}: ${value}`}
            className="size-7 shrink-0 rounded-sm border shadow-inner"
            style={{
              background: `linear-gradient(${value}, ${value}), repeating-conic-gradient(#8884 0% 25%, transparent 0% 50%) 50% / 8px 8px`,
            }}
          />
        </PopoverTrigger>
        <PopoverContent className="w-auto p-3" align="start">
          <Picker color={value} onChange={onChange} />
          <div className="mt-2 text-center font-mono text-xs text-muted-foreground">{value}</div>
        </PopoverContent>
      </Popover>
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs text-muted-foreground">{label}</div>
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            if (HEX.test(e.target.value)) onChange(e.target.value.toLowerCase())
          }}
          onBlur={() => setText(value)}
          className="w-full bg-transparent font-mono text-xs outline-none"
          spellCheck={false}
        />
      </div>
    </div>
  )
}

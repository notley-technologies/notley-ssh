import * as React from "react"
import { cn } from "@/lib/utils"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"

type SelectOption = { value: string; label: React.ReactNode; disabled?: boolean }

// Radix keeps "" for "nothing chosen", so an empty choice travels under another name.
const EMPTY = "__empty__"

/**
 * A dropdown from a list of options, built on the kit's Select. Use it instead
 * of NativeSelect, which opens the browser's own menu. An option may have an
 * empty value ("Anyone", "Nobody").
 */
function SelectMenu({
  value,
  onValueChange,
  options,
  placeholder,
  className,
  contentClassName,
  size,
  disabled,
  required,
  name,
  ...props
}: Omit<React.ComponentProps<typeof SelectTrigger>, "value" | "onChange" | "children"> & {
  value: string
  onValueChange: (value: string) => void
  options: SelectOption[]
  placeholder?: string
  contentClassName?: string
  required?: boolean
  name?: string
}) {
  const known = options.some((o) => o.value === value)
  return (
    <Select
      value={known ? value || EMPTY : ""}
      onValueChange={(v) => {
        // Radix sends "" when the form it's in is reset.
        if (v) onValueChange(v === EMPTY ? "" : v)
      }}
      disabled={disabled}
      required={required}
      name={name}
    >
      <SelectTrigger size={size} className={cn("min-w-0 [&>span]:truncate", className)} {...props}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" align="start" className={cn("max-h-72 p-1", contentClassName)}>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value || EMPTY} disabled={o.disabled}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export { SelectMenu, type SelectOption }

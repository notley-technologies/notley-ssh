import { useEffect, useState } from "react"
import { localShells } from "./actions"
import type { ShellInfo } from "./api"

export function useShells() {
  const [shells, setShells] = useState<ShellInfo[]>([])
  useEffect(() => {
    localShells().then(setShells)
  }, [])
  return shells
}

import { isTauri } from "./api"

export async function copyText(text: string) {
  if (!text) return
  try {
    if (isTauri) {
      const { writeText } = await import("@tauri-apps/plugin-clipboard-manager")
      await writeText(text)
    } else {
      await navigator.clipboard.writeText(text)
    }
  } catch {
    /* clipboard unavailable */
  }
}

export async function pasteText(): Promise<string> {
  try {
    if (isTauri) {
      const { readText } = await import("@tauri-apps/plugin-clipboard-manager")
      return (await readText()) ?? ""
    }
    return await navigator.clipboard.readText()
  } catch {
    return ""
  }
}

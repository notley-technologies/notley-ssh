/**
 * Spots local web servers in terminal output ("http://localhost:5173/") so the
 * app can offer to forward the port and open it in your browser.
 */

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g
// Only URLs with a scheme: dev servers print those, while netstat/ss tables don't.
const URL_RE = /\b(https?):\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::(\d{2,5}))(\/[^\s'"<>)\]\x1b]*)?/g

export type PortOffer = { port: number; scheme: string; path: string }

export class PortDetector {
  private decoder = new TextDecoder()
  private tail = ""
  private seen = new Set<number>()
  private onFound: (offer: PortOffer) => void

  constructor(onFound: (offer: PortOffer) => void) {
    this.onFound = onFound
  }

  push(bytes: Uint8Array) {
    const chunk = this.decoder.decode(bytes, { stream: true })
    if (!chunk.includes(":") && !this.tail.includes(":")) {
      this.tail = chunk.slice(-160)
      return
    }
    const text = (this.tail + chunk).replace(ANSI, "")
    this.tail = text.slice(-160)
    for (const m of text.matchAll(URL_RE)) {
      const port = Number(m[2])
      if (!port || port > 65535 || port === 22 || this.seen.has(port)) continue
      this.seen.add(port)
      this.onFound({ port, scheme: m[1], path: m[3] ?? "/" })
    }
  }

  /** Allow a port to be offered again (after the user dismissed or closed its forward). */
  forget(port: number) {
    this.seen.delete(port)
  }
}

/** The address to open locally once the server port is forwarded to `localPort`. */
export function localUrl(offer: PortOffer, localPort: number) {
  return `${offer.scheme}://localhost:${localPort}${offer.path}`
}

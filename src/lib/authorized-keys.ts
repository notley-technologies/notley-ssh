/** Adding a public key to ~/.ssh/authorized_keys on a server, like ssh-copy-id. */

/**
 * The public key line, rebuilt from its parts so it's safe to put in a shell command:
 * type and base64 can't contain quotes, and the comment keeps only plain characters.
 */
export function safeKeyLine(publicKey: string): { line: string; match: string } | null {
  const [type, data, ...rest] = publicKey.trim().split(/\s+/)
  if (!type || !data || !/^[a-z0-9@.-]+$/i.test(type) || !/^[A-Za-z0-9+/=]+$/.test(data)) return null
  const comment = rest.join(" ").replace(/[^\w@.:+ -]/g, "").trim()
  const match = `${type} ${data}`
  return { line: comment ? `${match} ${comment}` : match, match }
}

/** The command that adds a key to ~/.ssh/authorized_keys once, with the permissions sshd wants. */
export function installCommand(publicKey: string): string | null {
  const k = safeKeyLine(publicKey)
  if (!k) return null
  const script = [
    "umask 077",
    "mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys",
    "chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys",
    `if grep -qF '${k.match}' ~/.ssh/authorized_keys; then echo NOTLEY_HAD; else printf '%s\\n' '${k.line}' >> ~/.ssh/authorized_keys && echo NOTLEY_ADDED; fi`,
  ].join("; ")
  return `sh -c "${script}"`
}

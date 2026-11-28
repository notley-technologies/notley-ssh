/** One option (flag) of a command. */
export type OptionSpec = {
  /** Every spelling of the flag, e.g. ["-l"], ["-a", "--all"], ["--color"]. */
  flags: string[]
  /** Name of the value the flag takes, if any, e.g. "FILE", "N", "WHEN". */
  arg?: string
  /** One short sentence, sentence case, no trailing period. */
  desc: string
}

/** A command (or a subcommand of one, like `git commit`). */
export type CommandSpec = {
  name: string
  /** What the command does, one short line, no trailing period. */
  summary: string
  /** Optional synopsis, e.g. "ls [OPTION]... [FILE]...". */
  usage?: string
  options?: OptionSpec[]
  subcommands?: CommandSpec[]
  /** Describes positional (non-flag) arguments, in order. The last one repeats. */
  args?: string[]
  /** Commands that commonly get mistyped as something else are matched by name; aliases also resolve here. */
  aliases?: string[]
  /** Needs root for most uses (helps the "add sudo" fixer). */
  needsRoot?: boolean
}

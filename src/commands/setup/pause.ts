import type { SetupArg } from './args'

// Without a TTY, setup never prompts. A step that needs an answer it cannot
// ask for throws a `SetupPause`; `index.ts` prints what the run needs and a
// `Next:` line with the exact command to run, and exits 3. A pause is not an
// error, so it prints no `promptless-error:` line.

/** The command every `Next:` line starts with. */
export const SETUP_COMMAND = 'npx -y @promptless/cli@latest setup'

/** The flags the sign-in step needs only until the key is saved. */
export const SIGN_IN_FLAGS = ['--email', '--code'] as const

/** A flag the next run must add, shown with a placeholder for its value, as in `--code <code>`. */
export interface MissingFlag {
  name: string
  placeholder: string
}

export interface PauseChange {
  /** The flag the next run needs. Omit when the same command should run again, as after a GitHub install. */
  add?: MissingFlag
  /** Flags the next run must leave out, as `--code` after the code expired. */
  drop?: readonly string[]
}

/** A stop that waits for an answer the run cannot ask for. */
export class SetupPause extends Error {
  /** What the run needs, one line each. */
  readonly needs: string[]
  readonly change: PauseChange

  constructor(needs: string[], change: PauseChange = {}) {
    super(needs.join('\n'))
    this.name = 'SetupPause'
    this.needs = needs
    this.change = change
  }
}

const SAFE_SHELL_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/

/** Quote a value for a POSIX shell when it holds anything other than safe characters. */
export function shellQuote(value: string): string {
  return SAFE_SHELL_WORD.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * Build the command for the next run: `SETUP_COMMAND` with every flag of this
 * run in its order, minus `drop`, then `add` in place of any value it had.
 *
 * @example
 *   buildNextCommand([{ name: '--email', value: 'a@acme.com' }], { add: { name: '--code', placeholder: '<code>' } })
 *   // → 'npx -y @promptless/cli@latest setup --email a@acme.com --code <code>'
 */
export function buildNextCommand(args: SetupArg[], change: PauseChange): string {
  const omitted = new Set([...(change.drop ?? []), ...(change.add === undefined ? [] : [change.add.name])])
  const words = [SETUP_COMMAND]
  for (const arg of args) {
    if (omitted.has(arg.name)) continue
    words.push(arg.value === null ? arg.name : `${arg.name} ${shellQuote(arg.value)}`)
  }
  if (change.add !== undefined) words.push(`${change.add.name} ${change.add.placeholder}`)
  return words.join(' ')
}

/**
 * The text a pause prints on stdout: what the run needs, then the `Next:` line.
 *
 * @param signedIn True once the key is saved, so the next run drops `--email` and `--code`.
 */
export function renderPause(pause: SetupPause, args: SetupArg[], signedIn: boolean): string {
  const drop = [...(pause.change.drop ?? []), ...(signedIn ? SIGN_IN_FLAGS : [])]
  const next = buildNextCommand(args, { ...pause.change, drop })
  return `${[...pause.needs, `Next: ${next}`].join('\n')}\n`
}

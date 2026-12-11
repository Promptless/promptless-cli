// What the promptless-terms launcher does with its arguments, and where the package keeps its
// nushell module.

import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { TERMS_HELP, TERMS_SUBCOMMANDS } from './help'

export type ParsedTermsArgs =
  | { kind: 'help'; text: string }
  | { kind: 'module-path' }
  | { kind: 'run'; argv: string[]; readsStdin: boolean }
  | { kind: 'usage_error'; message: string; help: string }

/** Parse the arguments of promptless-terms. */
export function parseTermsArgs(argv: string[]): ParsedTermsArgs {
  const subcommand = argv[0]
  if (subcommand === undefined) return { kind: 'usage_error', message: 'missing subcommand', help: TERMS_HELP }
  if (subcommand === '-h' || subcommand === '--help' || subcommand === 'help') return { kind: 'help', text: TERMS_HELP }
  const known = TERMS_SUBCOMMANDS.find((entry) => entry.name === subcommand)
  if (known === undefined) {
    return { kind: 'usage_error', message: `unknown subcommand '${subcommand}'`, help: TERMS_HELP }
  }
  if (argv.includes('-h') || argv.includes('--help')) return { kind: 'help', text: known.help }
  if (subcommand === 'module-path') {
    return argv.length === 1
      ? { kind: 'module-path' }
      : { kind: 'usage_error', message: `unknown option ${argv[1]}`, help: known.help }
  }
  return { kind: 'run', argv, readsStdin: subcommand === 'propose' }
}

/** The package's nu/ directory: beside dist/ when installed, and at the repository root in development. */
export function nuDirectory(): string {
  for (const relative of ['../nu/', '../../nu/']) {
    const candidate = fileURLToPath(new URL(relative, import.meta.url))
    if (existsSync(`${candidate}promptless-terms.nu`)) return candidate
  }
  throw new Error('the promptless-terms nushell module is missing from the package')
}

/**
 * The usage error for a nushell run that exited 1 because nushell couldn't parse the subcommand's
 * arguments, such as a missing argument or an unknown flag, or null for any other failure.
 * nushell names such a failure with a `nu::parser::` code and states it on its `x` line.
 */
export function nushellUsageError(stderr: string, subcommand: string): string | null {
  if (!/nu::parser::[a-z_]+/.test(stderr)) return null
  const stated = /^\s*[x×] (.+)$/m.exec(stderr)?.[1]?.trim() ?? 'The arguments are not valid.'
  const message = stated.replace(/`promptless-terms-cli\.nu /g, '`promptless-terms ')
  return `${message} Run \`promptless-terms ${subcommand} --help\`.`
}

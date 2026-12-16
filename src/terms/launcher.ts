// What the promptless-terms launcher does with its arguments, where the package keeps its
// nushell module, and how the nushell script calls back for Vale and manni.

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
  return { kind: 'run', argv, readsStdin: (subcommand === 'propose' && !argv.includes('--from-vale')) || subcommand === 'revise' }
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
 * The command, as argv, that finds one tool the nushell script runs: given `vale` or `manni`, it
 * prints `{"path": ...}`, or `{"error": ...}` with the reason there is none, as one JSON line on
 * stdout, and progress such as a first-run download on stderr. It runs resolve-tool beside this
 * module: dist/resolve-tool.js when installed, or src/terms/resolve-tool.ts through the loader
 * this process runs with in development.
 */
export function resolverCommand(): string[] {
  const development = fileURLToPath(import.meta.url).endsWith('.ts')
  const entry = fileURLToPath(new URL(development ? './resolve-tool.ts' : './resolve-tool.js', import.meta.url))
  return [process.execPath, ...(development ? process.execArgv : []), entry]
}

/**
 * Whether nushell's stderr so far could still be the start of an error report, which begins with
 * `Error:`, in color under FORCE_COLOR. The launcher holds stderr while it could, so that an
 * argument error becomes a bad_arguments line, and passes the rest through as nushell writes it.
 */
export function mayBeErrorReport(coloredStderr: string): boolean {
  const stderr = coloredStderr.replace(/\x1b\[[0-9;]*m/g, '')
  return stderr.startsWith('Error:') || 'Error:'.startsWith(stderr)
}

/** Why a nushell run failed to parse: the caller's arguments, or the package's own scripts. */
export type NushellParseFailure = { kind: 'arguments'; message: string } | { kind: 'scripts'; message: string }

/**
 * Classify a nushell run that exited 1 with a parse report, or return null for any other failure.
 * nushell names a parse failure with a `nu::parser::` code, states it on its `x` line, and points
 * at its source: `<commandline>` for the subcommand's arguments, such as a missing argument or an
 * unknown flag, and a file path for a failure in promptless-terms.nu or promptless-terms-cli.nu
 * themselves, as a nushell release that changed a command the scripts use would cause.
 * nushell draws the report in ASCII, or in color with Unicode frames when FORCE_COLOR or the
 * like asks for it, so this reads the report with its color codes removed and either frame.
 */
export function nushellParseFailure(coloredStderr: string, subcommand: string): NushellParseFailure | null {
  const stderr = coloredStderr.replace(/\x1b\[[0-9;]*m/g, '')
  if (!/nu::parser::[a-z_]+/.test(stderr)) return null
  if (!/(?:,-|╭─)\[<commandline>:/.test(stderr)) {
    return {
      kind: 'scripts',
      message:
        'This nushell could not parse the promptless-terms scripts, which are written for nushell 0.115.0. Put nushell 0.115.0 on PATH, or set PROMPTLESS_NU to it.',
    }
  }
  const stated = /^\s*[x×] (.+)$/m.exec(stderr)?.[1]?.trim() ?? 'The arguments are not valid.'
  const message = stated.replace(/`promptless-terms-cli\.nu /g, '`promptless-terms ')
  return { kind: 'arguments', message: `${message} Run \`promptless-terms ${subcommand} --help\`.` }
}

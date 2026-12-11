#!/usr/bin/env node
// The promptless-terms launcher. It answers --help and module-path itself, then runs the
// nushell CLI script in the package's nu/ directory with the subcommand and its arguments,
// passing stdin, stdout, and the exit code through, and stderr once nushell exits. An argument
// error nushell reports itself becomes a bad_arguments line and exit 2. A nushell that can't
// parse the package's own scripts gets a nu_unavailable line after its report.

import { spawn } from 'node:child_process'

import { formatErrorLine } from '../lib/errors'
import { NuUnavailableError, resolveNu } from '../lib/nu'
import { nuDirectory, nushellParseFailure, parseTermsArgs } from './launcher'

async function main(): Promise<void> {
  const parsed = parseTermsArgs(process.argv.slice(2))
  if (parsed.kind === 'help') {
    process.stdout.write(parsed.text)
    process.exit(0)
  }
  if (parsed.kind === 'usage_error') {
    process.stderr.write(`${formatErrorLine({ code: 'bad_arguments', message: parsed.message })}\n\n${parsed.help}`)
    process.exit(2)
  }
  if (parsed.kind === 'module-path') {
    process.stdout.write(`${nuDirectory()}promptless-terms.nu\n`)
    process.exit(0)
  }

  let nu: string
  try {
    nu = await resolveNu({
      onDownload: (version) => process.stderr.write(`promptless-terms: downloading nushell ${version} (first run only)\n`),
    })
  } catch (err) {
    if (!(err instanceof NuUnavailableError)) throw err
    process.stderr.write(`${formatErrorLine({ code: 'nu_unavailable', message: err.message })}\n`)
    process.exit(1)
  }
  const script = `${nuDirectory()}promptless-terms-cli.nu`
  // stderr is held until nushell exits, so that an argument error nushell reports itself becomes
  // the same bad_arguments line and exit 2 as the launcher's own. The script writes stderr only
  // when it fails, so holding it delays nothing a caller reads while a command runs.
  const child = spawn(nu, ['--no-config-file', ...(parsed.readsStdin ? ['--stdin'] : []), script, ...parsed.argv], {
    stdio: ['inherit', 'inherit', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => (stderr += chunk))
  child.on('error', (err) => {
    process.stderr.write(`${formatErrorLine({ code: 'nu_unavailable', message: `Could not run ${nu}: ${err.message}` })}\n`)
    process.exit(1)
  })
  child.on('close', (code, signal) => {
    const failure = code === 1 ? nushellParseFailure(stderr, parsed.argv[0]) : null
    if (failure?.kind === 'arguments') {
      process.stderr.write(`${formatErrorLine({ code: 'bad_arguments', message: failure.message })}\n`)
      process.exit(2)
    }
    process.stderr.write(stderr)
    if (failure?.kind === 'scripts') {
      process.stderr.write(`${formatErrorLine({ code: 'nu_unavailable', message: failure.message })}\n`)
    }
    process.exit(code ?? (signal === null ? 1 : 128))
  })
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err)
  process.stderr.write(`${formatErrorLine({ code: 'internal_error', message })}\n`)
  process.exit(1)
})

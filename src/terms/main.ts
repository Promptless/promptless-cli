#!/usr/bin/env node
// The promptless-terms launcher. It answers --help and module-path itself, then runs the
// nushell CLI script in the package's nu/ directory with the subcommand and its arguments,
// passing stdin, stdout, stderr, and the exit code through. It names the resolve-tool command to
// the script in PROMPTLESS_TERMS_RESOLVER, so lint and vale-sync find Vale and manni, downloading
// or installing each, only once a run needs it. An argument error nushell reports itself becomes
// a bad_arguments line and exit 2. A nushell that can't parse the package's own scripts gets a
// nu_unavailable line after its report.

import { spawn } from 'node:child_process'

import { formatErrorLine } from '../lib/errors'
import { NuUnavailableError, resolveNu } from '../lib/nu'
import { mayBeErrorReport, nuDirectory, nushellParseFailure, parseTermsArgs, resolverCommand } from './launcher'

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
  const env = { ...process.env, PROMPTLESS_TERMS_RESOLVER: JSON.stringify(resolverCommand()) }
  const script = `${nuDirectory()}promptless-terms-cli.nu`
  // stderr is held while it could be the start of nushell's own error report, so that an argument
  // error nushell reports itself becomes the same bad_arguments line and exit 2 as the launcher's
  // own. Anything else, such as lint's notes, resolve-tool's first-run progress, or a question
  // vale-sync asks, passes through as nushell writes it.
  const child = spawn(nu, ['--no-config-file', ...(parsed.readsStdin ? ['--stdin'] : []), script, ...parsed.argv], {
    stdio: ['inherit', 'inherit', 'pipe'],
    env,
  })
  // Decoded as UTF-8 across chunks, so a character split between two chunks stays whole.
  child.stderr.setEncoding('utf8')
  let held: string | null = ''
  child.stderr.on('data', (chunk: string) => {
    if (held === null) return void process.stderr.write(chunk)
    held += chunk
    if (!mayBeErrorReport(held)) {
      process.stderr.write(held)
      held = null
    }
  })
  child.on('error', (err) => {
    process.stderr.write(`${formatErrorLine({ code: 'nu_unavailable', message: `Could not run ${nu}: ${err.message}` })}\n`)
    process.exit(1)
  })
  child.on('close', (code, signal) => {
    const stderr = held ?? ''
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

#!/usr/bin/env node
// The promptless-terms launcher. It answers --help and module-path itself, then runs the
// nushell CLI script in the package's nu/ directory with the subcommand and its arguments,
// passing stdin, stdout, stderr, and the exit code through.

import { spawn } from 'node:child_process'

import { formatErrorLine } from '../lib/errors'
import { NuUnavailableError, resolveNu } from '../lib/nu'
import { nuDirectory, parseTermsArgs } from './launcher'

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
  const child = spawn(nu, ['--no-config-file', ...(parsed.readsStdin ? ['--stdin'] : []), script, ...parsed.argv], {
    stdio: 'inherit',
  })
  child.on('error', (err) => {
    process.stderr.write(`${formatErrorLine({ code: 'nu_unavailable', message: `Could not run ${nu}: ${err.message}` })}\n`)
    process.exit(1)
  })
  child.on('exit', (code, signal) => process.exit(code ?? (signal === null ? 1 : 128)))
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err)
  process.stderr.write(`${formatErrorLine({ code: 'internal_error', message })}\n`)
  process.exit(1)
})

#!/usr/bin/env node
// Finds one tool for the promptless-terms nushell script, which runs this the first time a run
// needs Vale or manni: `resolve-tool vale` or `resolve-tool manni`. It prints `{"path": ...}`, or
// `{"error": ...}` with the reason there is no usable tool, as one JSON line on stdout, and exits
// 0 either way; the script reports the error with its own code. A first-run download or install
// says so on stderr as it starts.

import { resolveManni } from '../lib/manni'
import { resolveVale } from '../lib/vale'

const progress = (line: string): void => void process.stderr.write(`promptless-terms: ${line} (first run only)\n`)

async function resolve(tool: string | undefined): Promise<string> {
  if (tool === 'vale') return resolveVale({ onDownload: (version) => progress(`downloading Vale ${version}`) })
  if (tool === 'manni') return resolveManni({ onInstall: (version) => progress(`installing manni ${version} with npm`) })
  throw new Error(`resolve-tool finds vale or manni, not ${tool ?? 'nothing'}.`)
}

resolve(process.argv[2]).then(
  (path) => process.stdout.write(`${JSON.stringify({ path })}\n`),
  (err: unknown) => process.stdout.write(`${JSON.stringify({ error: err instanceof Error ? err.message : String(err) })}\n`),
)

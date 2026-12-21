#!/usr/bin/env node
// The who-is-who executable. It gets its credential from `promptless auth token`, so it runs the
// same way on a laptop, where that is the stored API key, and in a Promptless agent session, where
// the session's own `promptless` answers with the session's credential. It sends one request to
// the Promptless API and prints the answer as JSON. A failure is one `promptless-error:` JSON line
// on stderr and exit 1, and a usage error is exit 2.

import { spawnSync } from 'node:child_process'

import { failure, parseArgs, shape } from './cli'
import type { ApiRequest } from './cli'

const ERROR_PREFIX = 'promptless-error:'

interface Credential {
  token: string
  api_base_url: string
}

function fail(code: string, message: string, exitCode = 1): never {
  process.stderr.write(`${ERROR_PREFIX} ${JSON.stringify({ code, message })}\n`)
  process.exit(exitCode)
}

function credential(): Credential {
  const result = spawnSync('promptless', ['auth', 'token'], { encoding: 'utf8' })
  if (result.error !== undefined) {
    fail(
      'promptless_cli_missing',
      'who-is-who needs the promptless CLI on PATH. Install it with `npm install -g @promptless/cli`, then run `promptless login`.',
    )
  }
  if (result.status !== 0) {
    // `promptless auth token` reports its own failure in the same line format: pass it through.
    const line = result.stderr.split('\n').find((each) => each.startsWith(ERROR_PREFIX))
    if (line !== undefined) {
      process.stderr.write(`${line}\n`)
      process.exit(1)
    }
    fail('auth_failed', `promptless auth token failed: ${result.stderr.trim()}`)
  }
  return JSON.parse(result.stdout) as Credential
}

async function call(auth: Credential, request: ApiRequest): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(`${auth.api_base_url}/v1${request.path}`, {
      method: request.method,
      headers: {
        Authorization: `Bearer ${auth.token}`,
        ...(request.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      signal: AbortSignal.timeout(60_000),
    })
  } catch (err) {
    fail('network_error', `Promptless could not be reached at ${auth.api_base_url}: ${err instanceof Error ? err.message : String(err)}`)
  }
  const text = await response.text()
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    body = null
  }
  if (!response.ok) {
    const { code, message } = failure(response.status, body)
    fail(code, message)
  }
  return body
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2))
  if (parsed.kind === 'help') {
    process.stdout.write(parsed.text)
    process.exit(0)
  }
  if (parsed.kind === 'usage_error') {
    process.stderr.write(`${ERROR_PREFIX} ${JSON.stringify({ code: 'bad_arguments', message: parsed.message })}\n\n${parsed.help}`)
    process.exit(2)
  }
  const body = await call(credential(), parsed.request)
  process.stdout.write(`${JSON.stringify(shape(parsed.subcommand, body), null, 2)}\n`)
}

main().catch((err: unknown) => {
  fail('internal_error', err instanceof Error ? err.message : String(err))
})

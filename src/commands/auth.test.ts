import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, it } from 'node:test'

import { ERROR_LINE_PREFIX } from '../lib/errors'
import { parseAuthArgs, runToken } from './auth'

function errorLine(stderr: string): { code: string; message: string } {
  assert.ok(stderr.startsWith(`${ERROR_LINE_PREFIX} `), stderr)
  return JSON.parse(stderr.slice(ERROR_LINE_PREFIX.length + 1))
}

describe('parseAuthArgs', () => {
  it('parses token and both helps', () => {
    assert.deepEqual(parseAuthArgs(['token']), { kind: 'token' })
    const help = parseAuthArgs(['--help'])
    assert.match(help.kind === 'help' ? help.text : '', /subcommands:/)
    const tokenHelp = parseAuthArgs(['token', '-h'])
    assert.match(tokenHelp.kind === 'help' ? tokenHelp.text : '', /exit codes:/)
  })

  it('rejects a missing or unknown subcommand and unknown options', () => {
    assert.equal(parseAuthArgs([]).kind, 'usage_error')
    const unknown = parseAuthArgs(['login'])
    assert.equal(unknown.kind === 'usage_error' ? unknown.message : '', "unknown subcommand 'login'")
    const option = parseAuthArgs(['token', '--json'])
    assert.equal(option.kind === 'usage_error' ? option.message : '', 'unknown option --json')
  })
})

describe('runToken', () => {
  let server: Server
  let baseUrl: string
  const seen: Array<string | undefined> = []

  function handle(req: IncomingMessage, res: ServerResponse): void {
    seen.push(req.headers.authorization)
    if (req.url !== '/v1/account') {
      res.writeHead(404).end()
    } else if (req.headers.authorization === 'Bearer sk-pl-good') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ org_id: 'org_1', org_name: 'Acme' }))
    } else if (req.headers.authorization === 'Bearer sk-pl-broken') {
      res.writeHead(500, { 'Content-Type': 'application/json' }).end('{"error": "internal"}')
    } else {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end('{"error": "authentication_failed"}')
    }
  }

  before(async () => {
    server = createServer(handle)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  after(() => {
    server.close()
  })

  it('prints the checked key with the API base URL and org as one JSON line', async () => {
    const outcome = await runToken('sk-pl-good', { baseUrl })

    assert.equal(outcome.exitCode, 0)
    assert.equal(outcome.stderr, '')
    assert.deepEqual(JSON.parse(outcome.stdout), {
      token: 'sk-pl-good',
      api_base_url: baseUrl,
      org_id: 'org_1',
      expires_at: null,
    })
    assert.equal(outcome.stdout.split('\n').length, 2)
    assert.equal(seen.at(-1), 'Bearer sk-pl-good')
  })

  it('names each failure by its code and never prints the key', async () => {
    const missing = await runToken(undefined, { baseUrl })
    const revoked = await runToken('sk-pl-revoked', { baseUrl })
    const broken = await runToken('sk-pl-broken', { baseUrl })
    const unreachable = await runToken('sk-pl-good', { baseUrl: 'http://127.0.0.1:1' })

    assert.deepEqual(
      [missing, revoked, broken, unreachable].map((outcome) => [outcome.exitCode, outcome.stdout, errorLine(outcome.stderr).code]),
      [
        [1, '', 'not_logged_in'],
        [1, '', 'auth_failed'],
        [1, '', 'api_error'],
        [1, '', 'network_error'],
      ],
    )
    for (const outcome of [revoked, broken, unreachable]) assert.ok(!outcome.stderr.includes('sk-pl-'), outcome.stderr)
  })
})

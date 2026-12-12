// promptless-terms end to end: the launcher runs the nushell CLI against a local fake of the
// Promptless API, with a fake `promptless` on PATH that prints its credential. Without `nu` on
// PATH, the launcher downloads the pinned nushell into a cache this suite shares.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ERROR_LINE_PREFIX } from '../lib/errors'
import { resolveNu } from '../lib/nu'
import { nuDirectory } from './launcher'

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url))
const TERMS = [
  { term_id: 'api-key', label: 'API key', review_status: 'approved', alt_labels: ['key'] },
  { term_id: 'sign-in', label: 'sign in', review_status: 'proposed', alt_labels: [] },
  { term_id: 'webhook', label: 'webhook', review_status: 'proposed', alt_labels: [] },
]

interface Seen {
  method: string
  url: string
  contentType: string | undefined
  body: string
}

interface Run {
  code: number | null
  stdout: string
  stderr: string
}

function lines(stdout: string): unknown[] {
  return stdout
    .trim()
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line))
}

function errorCode(stderr: string): string {
  const line = stderr.split('\n').find((candidate) => candidate.startsWith(`${ERROR_LINE_PREFIX} `))
  assert.ok(line, stderr)
  return JSON.parse(line.slice(ERROR_LINE_PREFIX.length + 1)).code
}

describe('promptless-terms', () => {
  let server: Server
  let baseUrl: string
  let bin: string
  let cache: string
  let calls: string
  const seen: Seen[] = []

  function reply(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body = ''
    for await (const chunk of req) body += chunk
    seen.push({ method: req.method ?? '', url: req.url ?? '', contentType: req.headers['content-type'], body })
    if (req.headers.authorization !== 'Bearer sk-pl-good') {
      return reply(res, 401, { error: 'authentication_failed', message: 'Authentication failed.' })
    }
    const url = new URL(req.url ?? '/', baseUrl)
    // A server reads a path's percent-encoding, which nushell's \`url encode\` also applies to `-`.
    const path = decodeURIComponent(url.pathname)
    if (req.method === 'GET' && path === '/v1/terms') {
      const start = Number(url.searchParams.get('cursor') ?? '0')
      const next = start + 2 < TERMS.length ? String(start + 2) : null
      return reply(res, 200, { terms: TERMS.slice(start, start + 2), next_cursor: next, total_count: start === 0 ? 3 : null })
    }
    if (req.method === 'GET' && path === '/v1/terms/sign-in') return reply(res, 200, { term: TERMS[1] })
    if (req.method === 'GET' && path === '/v1/terms/sign-in/history') {
      return reply(res, 200, { history: [{ term_id: 'sign-in', action: 'create', actor_kind: 'user', actor_id: 'user_1' }] })
    }
    if (req.method === 'POST' && path === '/v1/term-proposals') {
      const dryRun = url.searchParams.get('dry_run') === 'true'
      return reply(res, 200, {
        dry_run: dryRun,
        write_id: dryRun ? null : 'write-1',
        rows: [{ label: 'webhook', outcome: 'added', term_id: 'webhook', reason: null, warnings: ['a warning'] }],
      })
    }
    if (req.method === 'PATCH' && path === '/v1/terms/sign-in') {
      const fields = JSON.parse(body) as { sources?: unknown[] }
      const changes = fields.sources === undefined ? {} : { sources: { from: [{ title: 'Old page' }], to: fields.sources } }
      return reply(res, 200, { term: TERMS[1], changes, write_id: fields.sources === undefined ? null : 'write-2' })
    }
    if (req.method === 'PATCH' && path === '/v1/terms/api-key') {
      return reply(res, 409, { error: 'term_approved', message: "'api-key' is approved." })
    }
    if (req.method === 'POST' && path === '/v1/term-writes/write-1/undo') {
      return reply(res, 200, { entries: [{ term_id: 'webhook', outcome: 'undone', reason: null }] })
    }
    return reply(res, 404, { error: 'term_not_found', message: 'No entry has that term ID.' })
  }

  /** Run promptless-terms with `token` as the fake promptless's credential, or with no promptless on PATH. */
  function run(argv: string[], opts: { stdin?: string; token?: string | null; withPromptless?: boolean } = {}): Promise<Run> {
    const pathParts = [opts.withPromptless === false ? null : bin, process.env.PATH ?? ''].filter((part) => part !== null)
    const env = {
      ...process.env,
      PATH: opts.withPromptless === false ? '/usr/bin:/bin' : pathParts.join(delimiter),
      XDG_CACHE_HOME: cache,
      FAKE_TOKEN: opts.token === null ? '' : (opts.token ?? 'sk-pl-good'),
      FAKE_API: baseUrl,
      FAKE_CALLS: calls,
    }
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...argv], { env })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => (stdout += chunk))
      child.stderr.on('data', (chunk) => (stderr += chunk))
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, stdout, stderr }))
      child.stdin.end(opts.stdin ?? '')
    })
  }

  before(async () => {
    server = createServer((req, res) => void handle(req, res))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    bin = mkdtempSync(join(tmpdir(), 'promptless-bin-'))
    cache = mkdtempSync(join(tmpdir(), 'promptless-cache-'))
    calls = join(bin, 'calls')
    // A stand-in for `promptless auth token`: the credential, or the error line of a missing sign-in.
    writeFileSync(
      join(bin, 'promptless'),
      `#!/bin/sh
echo "$*" >> "$FAKE_CALLS"
if [ -z "$FAKE_TOKEN" ]; then
  echo 'promptless-error: {"code":"not_logged_in","message":"No Promptless API key."}' >&2
  exit 1
fi
echo "{\\"token\\":\\"$FAKE_TOKEN\\",\\"api_base_url\\":\\"$FAKE_API\\",\\"org_id\\":\\"org_1\\",\\"expires_at\\":null}"
`,
    )
    chmodSync(join(bin, 'promptless'), 0o755)
    // Download nushell once here, if it isn't on PATH, rather than inside the first test's time.
    await resolveNu({ env: { ...process.env, XDG_CACHE_HOME: cache } })
  })

  after(() => {
    server.close()
  })

  it('lists every page as JSON lines, passes the filters, and gets the credential once', async () => {
    writeFileSync(calls, '')
    const result = await run(['list', '--status', 'proposed', '--label', 'sign in', '--needs-decision'])

    assert.equal(result.code, 0, result.stderr)
    assert.equal(readFileSync(calls, 'utf8'), 'auth token\n')
    assert.deepEqual(
      lines(result.stdout).map((term) => (term as { term_id: string }).term_id),
      ['api-key', 'sign-in', 'webhook'],
    )
    const first = new URL(seen.filter((request) => request.url.startsWith('/v1/terms?')).at(-2)!.url, baseUrl)
    assert.equal(first.searchParams.get('review_status'), 'proposed')
    assert.equal(first.searchParams.get('label'), 'sign in')
    assert.equal(first.searchParams.get('needs_decision'), 'true')
  })

  it('gets an entry and its history, and writes CSV with list cells as JSON', async () => {
    const entry = await run(['get', 'sign-in'])
    const history = await run(['history', 'sign-in'])
    const csv = await run(['list', '--format', 'csv'])

    assert.deepEqual(lines(entry.stdout), [TERMS[1]])
    assert.deepEqual(
      lines(history.stdout).map((change) => (change as { actor_kind: string }).actor_kind),
      ['user'],
    )
    assert.equal(csv.stdout.split('\n')[0], 'term_id,label,review_status,alt_labels')
    assert.ok(csv.stdout.includes('"[""key""]"'), csv.stdout)
  })

  it('proposes JSON and TSV with their content types, adds the write_id to each row, and undoes the write', async () => {
    const json = await run(['propose'], { stdin: '[{"label": "webhook"}]' })
    const jsonRequest = seen.at(-1)!
    const tsv = await run(['propose', '--dry-run'], { stdin: 'Term\tDefinition\nwebhook\tAn HTTP callback.\n' })
    const tsvRequest = seen.at(-1)!
    const undone = await run(['undo', 'write-1'])

    assert.deepEqual(lines(json.stdout), [
      { label: 'webhook', outcome: 'added', term_id: 'webhook', reason: null, warnings: ['a warning'], write_id: 'write-1' },
    ])
    assert.equal(jsonRequest.contentType?.split(';')[0], 'application/json')
    assert.deepEqual(JSON.parse(jsonRequest.body), [{ label: 'webhook' }])
    assert.equal(tsvRequest.contentType?.split(';')[0], 'text/tab-separated-values')
    assert.equal(new URL(tsvRequest.url, baseUrl).searchParams.get('dry_run'), 'true')
    assert.equal((lines(tsv.stdout)[0] as { write_id: string | null }).write_id, null)
    assert.deepEqual(lines(undone.stdout), [{ term_id: 'webhook', outcome: 'undone', reason: null }])
  })

  it('revises a proposed entry with the fields on stdin and reports what changed', async () => {
    const revised = await run(['revise', 'sign-in'], { stdin: '{"sources": []}' })
    const request = seen.at(-1)!
    const same = await run(['revise', 'sign-in'], { stdin: '{"alt_labels": []}' })
    const approved = await run(['revise', 'api-key'], { stdin: '{"alt_labels": []}' })
    const before = seen.length
    const noInput = await run(['revise', 'sign-in'])

    assert.deepEqual(lines(revised.stdout), [
      { term_id: 'sign-in', outcome: 'updated', changes: { sources: { from: [{ title: 'Old page' }], to: [] } }, write_id: 'write-2' },
    ])
    assert.equal(request.method, 'PATCH')
    assert.equal(request.contentType?.split(';')[0], 'application/json')
    assert.deepEqual(JSON.parse(request.body), { sources: [] })
    assert.deepEqual(lines(same.stdout), [{ term_id: 'sign-in', outcome: 'unchanged', changes: {}, write_id: null }])
    assert.deepEqual([approved.code, errorCode(approved.stderr)], [1, 'term_approved'])
    assert.deepEqual([noInput.code, errorCode(noInput.stderr)], [2, 'bad_arguments'])
    assert.equal(seen.length, before, 'no request reached the API')
  })

  it('reports each failure as its error line and exit code', async () => {
    const missing = await run(['get', 'nope'])
    const revoked = await run(['list'], { token: 'sk-pl-revoked' })
    const signedOut = await run(['list'], { token: null })
    const noCli = await run(['list'], { withPromptless: false })
    const noInput = await run(['propose'])
    const unknown = await run(['approve', 'sign-in'])

    assert.deepEqual(
      [missing, revoked, signedOut, noCli, noInput, unknown].map((result) => [result.code, errorCode(result.stderr)]),
      [
        [1, 'term_not_found'],
        [1, 'auth_failed'],
        [1, 'not_logged_in'],
        [1, 'promptless_cli_missing'],
        [2, 'bad_arguments'],
        [2, 'bad_arguments'],
      ],
    )
    assert.ok(!revoked.stderr.includes('sk-pl-'), revoked.stderr)
  })

  it('refuses a bad --format before a proposal or an undo writes anything', async () => {
    const before = seen.length
    const proposal = await run(['propose', '--format', 'yaml'], { stdin: '[{"label": "webhook"}]' })
    const undo = await run(['undo', 'write-1', '--format', 'yaml'])

    assert.deepEqual(
      [proposal, undo].map((result) => [result.code, errorCode(result.stderr)]),
      [
        [2, 'bad_arguments'],
        [2, 'bad_arguments'],
      ],
    )
    assert.equal(seen.length, before, 'no request reached the API')
  })

  it('reports the argument errors nushell finds as bad_arguments with exit 2', async () => {
    const before = seen.length
    const results = await Promise.all([run(['get']), run(['list', '--bogus']), run(['list', '--status'])])

    assert.deepEqual(
      results.map((result) => [result.code, errorCode(result.stderr), result.stderr.includes('nu::parser')]),
      [
        [2, 'bad_arguments', false],
        [2, 'bad_arguments', false],
        [2, 'bad_arguments', false],
      ],
    )
    assert.match(results[1].stderr, /`promptless-terms list` command doesn't have flag `bogus`/)
    assert.equal(seen.length, before)
  })

  it('works as a nushell module that takes and returns tables', async () => {
    const nu = await resolveNu({ env: { ...process.env, XDG_CACHE_HOME: cache } })
    const script = `use ${nuDirectory()}promptless-terms.nu; [[label]; [webhook]] | promptless-terms propose | get write_id | to json --raw`
    const result = await new Promise<Run>((resolve, reject) => {
      const child = spawn(nu, ['--no-config-file', '-c', script], {
        env: { ...process.env, PATH: [bin, process.env.PATH ?? ''].join(delimiter), FAKE_TOKEN: 'sk-pl-good', FAKE_API: baseUrl },
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => (stdout += chunk))
      child.stderr.on('data', (chunk) => (stderr += chunk))
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, stdout, stderr }))
    })

    assert.equal(result.code, 0, result.stderr)
    assert.equal(result.stdout.trim(), '["write-1"]')
    assert.deepEqual(JSON.parse(seen.at(-1)!.body), [{ label: 'webhook' }])
  })
})

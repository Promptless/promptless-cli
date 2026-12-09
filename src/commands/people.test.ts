import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, it } from 'node:test'

import type { Person } from '../lib/api'
import { formatPeople, parsePeopleArgs, runFind } from './people'

const ADA: Person = {
  person_id: '7c1f0e9a-2b3d-4e5f-8a9b-0c1d2e3f4a5b',
  display_name: 'Ada Lovelace',
  accounts: [
    { system: 'slack', id: 'U0123ABCD', shown_as: 'ada', confirmed: true, active: true },
    { system: 'github', id: 'ada-l', shown_as: 'ada-l', confirmed: true, active: true },
    { system: 'email', id: 'ada@example.com', shown_as: null, confirmed: false, active: false },
  ],
}

describe('parsePeopleArgs', () => {
  it('parses find with separate and = values', () => {
    assert.deepEqual(parsePeopleArgs(['find', '--system', 'slack', '--id', '<@U0123ABCD>']), {
      kind: 'find',
      args: { system: 'slack', id: '<@U0123ABCD>', json: false },
    })
    assert.deepEqual(parsePeopleArgs(['find', '--system=name', '--id=Ada Lovelace', '--json']), {
      kind: 'find',
      args: { system: 'name', id: 'Ada Lovelace', json: true },
    })
  })

  it('returns help for people and for find', () => {
    const top = parsePeopleArgs(['--help'])
    assert.equal(top.kind, 'help')
    assert.match(top.kind === 'help' ? top.text : '', /subcommands:/)
    const find = parsePeopleArgs(['find', '-h'])
    assert.equal(find.kind, 'help')
    assert.match(find.kind === 'help' ? find.text : '', /exit codes:/)
  })

  it('rejects a missing or unknown subcommand', () => {
    assert.deepEqual(parsePeopleArgs([]).kind, 'usage_error')
    const unknown = parsePeopleArgs(['search'])
    assert.equal(unknown.kind === 'usage_error' ? unknown.message : '', "unknown subcommand 'search'")
  })

  it('rejects bad find arguments', () => {
    const message = (argv: string[]): string => {
      const parsed = parsePeopleArgs(['find', ...argv])
      return parsed.kind === 'usage_error' ? parsed.message : `parsed as ${parsed.kind}`
    }
    assert.equal(message(['--id', 'x']), '--system is required')
    assert.equal(message(['--system', 'slack']), '--id is required')
    assert.equal(message(['--system', 'slack', '--id', '  ']), '--id must not be empty')
    assert.equal(message(['--system']), '--system expects a value')
    assert.match(message(['--system', 'discord', '--id', 'x']), /^--system expects one of: slack, jira/)
    assert.equal(message(['--system', 'slack', '--id', 'x', '--verbose']), 'unknown option --verbose')
  })
})

describe('formatPeople', () => {
  it('shows the name, person id, and one aligned line per account', () => {
    assert.equal(
      formatPeople([ADA]),
      [
        'Ada Lovelace (7c1f0e9a-2b3d-4e5f-8a9b-0c1d2e3f4a5b)',
        '  slack   U0123ABCD (ada)',
        '  github  ada-l',
        '  email   ada@example.com [unconfirmed, inactive]',
        '',
      ].join('\n'),
    )
  })

  it('separates people with a blank line and notes a person with no accounts', () => {
    const bare: Person = { person_id: 'p2', display_name: 'Grace Hopper', accounts: [] }
    assert.equal(
      formatPeople([bare, bare]),
      'Grace Hopper (p2)\n  no linked accounts\n\nGrace Hopper (p2)\n  no linked accounts\n',
    )
  })
})

describe('runFind', () => {
  let server: Server
  let baseUrl: string
  const seen: Array<{ url: string | undefined; authorization: string | undefined }> = []

  const respond = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    seen.push({ url: req.url, authorization: req.headers.authorization })
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname !== '/v1/people/find') return respond(res, 404, { detail: 'Not Found' })
    if (req.headers.authorization !== 'Bearer sk-pl-good') {
      return respond(res, 401, { error: 'authentication_failed', message: 'API key is unknown or revoked' })
    }
    const id = url.searchParams.get('id')
    if (id === 'not-an-id') return respond(res, 422, { detail: 'Slack ids look like U0123ABCD' })
    if (id === 'U0123ABCD') return respond(res, 200, { matches: [ADA] })
    return respond(res, 200, { matches: [] })
  }

  before(async () => {
    server = createServer(handle)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  after(() => {
    server.closeAllConnections()
    server.close()
  })

  it('sends the system, id, and bearer key, and prints the match', async () => {
    seen.length = 0
    const outcome = await runFind({ system: 'slack', id: 'U0123ABCD', json: false }, 'sk-pl-good', { baseUrl })
    assert.deepEqual(seen, [{ url: '/v1/people/find?system=slack&id=U0123ABCD', authorization: 'Bearer sk-pl-good' }])
    assert.deepEqual(outcome, { exitCode: 0, stdout: formatPeople([ADA]), stderr: '' })
  })

  it('encodes ids that need escaping', async () => {
    seen.length = 0
    await runFind({ system: 'slack', id: '<@U0123 ABCD>', json: false }, 'sk-pl-good', { baseUrl })
    assert.equal(seen[0]?.url, '/v1/people/find?system=slack&id=%3C%40U0123+ABCD%3E')
  })

  it('prints the response body as JSON with --json', async () => {
    const outcome = await runFind({ system: 'slack', id: 'U0123ABCD', json: true }, 'sk-pl-good', { baseUrl })
    assert.equal(outcome.exitCode, 0)
    assert.deepEqual(JSON.parse(outcome.stdout), { matches: [ADA] })
  })

  it('exits 1 with a one-line message when nobody has the account', async () => {
    const outcome = await runFind({ system: 'github', id: 'nobody', json: false }, 'sk-pl-good', { baseUrl })
    assert.deepEqual(outcome, {
      exitCode: 1,
      stdout: '',
      stderr: 'No one in the Promptless people directory has github account nobody.\n',
    })
  })

  it('exits 1 with empty matches as JSON', async () => {
    const outcome = await runFind({ system: 'github', id: 'nobody', json: true }, 'sk-pl-good', { baseUrl })
    assert.equal(outcome.exitCode, 1)
    assert.deepEqual(JSON.parse(outcome.stdout), { matches: [] })
  })

  it('points to promptless login on 401', async () => {
    const outcome = await runFind({ system: 'slack', id: 'U0123ABCD', json: false }, 'sk-pl-revoked', { baseUrl })
    assert.equal(outcome.exitCode, 1)
    assert.equal(outcome.stdout, '')
    assert.match(outcome.stderr, /^promptless people find: authentication failed .*Run `promptless login`/)
  })

  it("shows the runtime's message on 422", async () => {
    const outcome = await runFind({ system: 'slack', id: 'not-an-id', json: false }, 'sk-pl-good', { baseUrl })
    assert.deepEqual(outcome, {
      exitCode: 1,
      stdout: '',
      stderr: 'promptless people find: Slack ids look like U0123ABCD\n',
    })
  })

  it('reports not logged in without calling the API', async () => {
    seen.length = 0
    const outcome = await runFind({ system: 'slack', id: 'U0123ABCD', json: false }, undefined, { baseUrl })
    assert.deepEqual(seen, [])
    assert.deepEqual(outcome, {
      exitCode: 1,
      stdout: '',
      stderr: 'promptless people find: not logged in. Run `promptless login`.\n',
    })
  })
})

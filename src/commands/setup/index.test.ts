import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { KEY_TYPE, encryptApiKey } from '../../lib/auth/keypair'
import { ERROR_LINE_PREFIX } from '../../lib/errors'
import { SETUP_COMMAND } from './pause'
import type { SetupEntitlements } from '../../lib/setup-api'

// The setup command as a process without a TTY, against a fake runtime: the
// first run sends the code and pauses, the second checks the code, saves the
// key, and pauses at the GitHub step.

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const ORG = 'org_new'
const KEY = 'sk-pl-terminal'

interface Run {
  exitCode: number | null
  stdout: string
  stderr: string
}

function nextLine(stdout: string): string {
  const line = stdout.split('\n').find((l) => l.startsWith('Next: '))
  assert.ok(line, `no Next: line in ${JSON.stringify(stdout)}`)
  return line.slice('Next: '.length)
}

describe('promptless setup without a TTY', () => {
  let server: Server
  let apiBaseUrl: string
  let configDir: string
  const requests: string[] = []
  const TRIAL_TERMS: { status: string; trial_end?: string } = { status: 'trial', trial_end: '2099-10-15T00:00:00Z' }
  const NO_TRIAL: SetupEntitlements = { trial_end: null, card_on_file: false, yc_trial: null }
  let terms = TRIAL_TERMS
  /** What setup/status reports once a deal was claimed. */
  let afterClaim = NO_TRIAL
  let pending = false
  let multiple = false
  let failure: { route: string; status: number; code: string } | null = null
  let isAdmin = true
  const claims: unknown[] = []

  before(async () => {
    server = createServer((req, res) => {
      let raw = ''
      req.on('data', (chunk: Buffer) => (raw += chunk.toString('utf8')))
      req.on('end', () => {
        const key = `${req.method} ${req.url}`
        requests.push(key)
        const reply = (status: number, body: unknown): void => {
          res.writeHead(status, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(body))
        }
        if (failure && key.endsWith('/' + failure.route)) {
          return reply(failure.status, failure.status === 200 ? { status: failure.code } : { error: failure.code })
        }
        switch (key) {
          case 'POST /v1/auth/email-code':
            return reply(202, { email: JSON.parse(raw).email, expires_in_seconds: 600, resend_after_seconds: 60 })
          case 'POST /v1/auth/email-code/verify': {
            const body = JSON.parse(raw) as { public_key: string }
            void encryptApiKey(KEY, body.public_key).then((encryptedKey) =>
              reply(200, {
                encrypted_key: encryptedKey,
                key_type: KEY_TYPE,
                organization_id: ORG,
                account_created: true,
                organization_created: true,
              }),
            )
            return
          }
          case 'GET /v1/me':
            if (req.headers.authorization !== `Bearer ${KEY}`) return reply(401, { error: 'authentication_failed' })
            return reply(200, {
              user_id: 'user_1',
              email: 'agent@acme.com',
              name: null,
              organization_id: ORG,
              organization_name: 'Acme',
            })
          case `GET /organizations/${ORG}/setup/status`:
            return reply(200, {
              onboarding_completed: false,
              entitlements: claims.length > 0 ? afterClaim : NO_TRIAL,
              yc_pending: pending,
              yc: false,
              github: { connected: false, installations: [], pending_approval: [] },
              doc_collections: [],
              triggers: [],
            })
          case `POST /organizations/${ORG}/onboarding/yc-preview`:
            if (JSON.parse(raw).claim_token === 'other-workspace') {
              return reply(200, { status: 'attached', organization_id: null, organization_name: null })
            }
            if (JSON.parse(raw).claim_token === 'invalid-code') return reply(400, { error: 'claim_token_invalid' })
            return reply(200, { status: 'available', company_name: 'Acme Labs', company_id: '99', requires_workspace_choice: multiple })
          case `GET /organizations/${ORG}/onboarding/yc-terms`:
            if (!isAdmin) return reply(403, { detail: 'Admin required' })
            return reply(200, terms)
          case `POST /organizations/${ORG}/onboarding/claim-yc`:
            claims.push(JSON.parse(raw))
            return reply(200, { claimed: true })
          case 'POST /integrations/github/begin':
            return reply(200, { redirect_url: 'https://github.com/apps/promptless/installations/new?state=s' })
          default:
            return reply(404, { error: 'not_found' })
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    apiBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    configDir = mkdtempSync(join(tmpdir(), 'promptless-setup-test-'))
  })

  after(() => {
    server.closeAllConnections()
    server.close()
    rmSync(configDir, { recursive: true, force: true })
  })

  function runSetup(args: string[], input = ''): Promise<Run> {
    const env = { ...process.env }
    if (args.includes('--email')) delete env.PROMPTLESS_CLI_API_SECRET
    else env.PROMPTLESS_CLI_API_SECRET = KEY
    env.PROMPTLESS_API_BASE_URL = apiBaseUrl
    env.PROMPTLESS_APP_BASE_URL = 'https://app.example.test'
    env.PROMPTLESS_CLI_DEVELOPER_CONFIG_FILE = join(configDir, 'env')
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'setup', ...args], {
      cwd: REPO_ROOT,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stdin.end(input)
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')))
    return new Promise((resolve, reject) => {
      child.on('error', reject)
      child.on('close', (exitCode) => resolve({ exitCode, stdout, stderr }))
    })
  }

  it('sends the code, then signs in and pauses at the GitHub step', async () => {
    const flags = ['--email', 'agent@acme.com', '--docs-repo', 'acme/docs', '--source-repo', 'acme/api']

    const first = await runSetup(flags)
    assert.equal(first.exitCode, 3)
    assert.equal(nextLine(first.stdout), `${SETUP_COMMAND} ${flags.join(' ')} --code <code>`)
    assert.equal(first.stderr.includes(ERROR_LINE_PREFIX), false)
    assert.deepEqual(requests.splice(0), ['POST /v1/auth/email-code'])

    const second = await runSetup([...flags, '--code', '48291374'])
    assert.equal(second.exitCode, 3)
    assert.equal(nextLine(second.stdout), `${SETUP_COMMAND} --docs-repo acme/docs --source-repo acme/api`)
    assert.ok(second.stdout.includes('https://github.com/apps/promptless/installations/new?state=s'))
    assert.equal(second.stderr.includes(ERROR_LINE_PREFIX), false)
    assert.deepEqual(requests.splice(0), [
      'POST /v1/auth/email-code/verify',
      'GET /v1/me',
      `GET /organizations/${ORG}/setup/status`,
      'POST /integrations/github/begin',
    ])
    assert.match(readFileSync(join(configDir, 'env'), 'utf8'), new RegExp(`^PROMPTLESS_CLI_API_SECRET=${KEY}$`, 'm'))
  })

  it('applies the verified company to the signed-in workspace and proceeds directly to GitHub', async () => {
    pending = true
    const skipped = await runSetup(['--skip-yc'])
    assert.equal(skipped.exitCode, 3)
    assert.match(skipped.stdout, /GitHub App/)
    assert.deepEqual(claims, [])
    const run = await runSetup(['--no-browser'])
    assert.equal(run.exitCode, 3)
    assert.match(run.stderr, /YC deal applied[\s\S]*Free until 15 Oct 2099/)
    assert.match(run.stdout, /GitHub App/)
    assert.equal(nextLine(run.stdout), `${SETUP_COMMAND} --no-browser`)
    assert.deepEqual(claims.splice(0), [{ company_id: '99', claim_token: null }])
    pending = false
  })

  it('shows the free period that the claim really gave', async () => {
    pending = true
    const offer = { ends_at: '2099-12-30T00:00:00Z', needs_call: false }
    const cases = [
      { terms: { status: 'trial', trial_end: '2099-10-15T00:00:00Z' }, yc_trial: offer, shown: /ends 15 Oct 2099.*30 Dec 2099.*onboarding\/plan/ },
      { terms: { status: 'trial', trial_end: '2020-10-15T00:00:00Z' }, yc_trial: offer, shown: /ended 15 Oct 2020.*30 Dec 2099/ },
      { terms: { status: 'trial', trial_end: '2020-10-15T00:00:00Z' }, yc_trial: { ...offer, needs_call: true }, shown: /30 Dec 2099.*promptless\.ai\/meet/ },
      { terms: { status: 'new' }, yc_trial: null, shown: /90 days free when you add a card/ },
    ]
    try {
      for (const { shown, yc_trial, ...given } of cases) {
        terms = given.terms
        afterClaim = { trial_end: given.terms.trial_end ?? null, card_on_file: false, yc_trial }
        const run = await runSetup(['--no-browser'])
        assert.equal(run.exitCode, 3)
        assert.match(run.stderr, shown)
        claims.splice(0)
      }
    } finally {
      pending = false
      terms = TRIAL_TERMS
      afterClaim = NO_TRIAL
    }
  })

  it('needs an explicit destination before consuming a deal when several workspaces qualify', async () => {
    pending = true
    multiple = true
    try {
      for (const args of [[], ['--yc-code']]) {
        const choose = await runSetup(args, 'private-code')
        assert.equal(choose.exitCode, 3)
        assert.equal(nextLine(choose.stdout), [SETUP_COMMAND, ...args, '--org <id>'].join(' '))
        assert.ok(!(choose.stderr + choose.stdout).includes('private-code'))
        assert.deepEqual(claims, [])
      }
      const selected = await runSetup(['--org', ORG])
      assert.match(selected.stdout, /GitHub App/)
      assert.deepEqual(claims.splice(0), [{ company_id: '99', claim_token: null }])
    } finally {
      pending = false
      multiple = false
    }
  })

  it('continues to GitHub on definitive automatic denials and stops for an explicit code', async () => {
    pending = true
    try {
      for (const [route, status, code] of [
        ['yc-preview', 409, 'company_unresolved'],
        ['yc-terms', 409, 'existing_billing_terms'],
        ['yc-terms', 200, 'review'],
        ['claim-yc', 409, 'call_required'],
      ] as const) {
        failure = { route, status, code }
        const run = await runSetup([])
        assert.match(run.stderr, /YC pricing wasn't applied/)
        assert.match(run.stdout, /GitHub App/)
        const explicit = await runSetup(['--yc-code'], 'private-code')
        assert.equal(explicit.exitCode, 1)
        assert.ok(!(explicit.stderr + explicit.stdout).includes('private-code'))
      }
      assert.deepEqual(claims, [])
    } finally {
      failure = null
      pending = false
    }
  })

  it('keeps transient errors retryable before setup finishes', async () => {
    pending = true
    try {
      for (const [status, code] of [[409, 'billing_busy'], [429, 'rate_limited'], [503, 'call_required']] as const) {
        failure = { route: 'claim-yc', status, code }
        const run = await runSetup([])
        assert.equal(run.exitCode, 1)
        assert.doesNotMatch(run.stdout, /GitHub App/)
      }
      assert.deepEqual(claims, [])
    } finally {
      failure = null
      pending = false
    }
  })

  it('uses a YC code once via stdin and keeps it out of output and resume commands', async () => {
    const code = 'private-code'
    const run = await runSetup(['--yc-code'], code)
    assert.equal(nextLine(run.stdout), SETUP_COMMAND)
    assert.deepEqual(claims.splice(0), [{ company_id: '99', claim_token: code }])
    assert.ok(!(run.stderr + run.stdout).includes(code))
    const invalid = await runSetup(['--yc-code'], 'invalid-code')
    assert.equal(invalid.exitCode, 1)
    assert.ok(!(invalid.stderr + invalid.stdout).includes('invalid-code'))
    assert.deepEqual(claims, [])
  })

  it('offers a workspace switch if the company already used the deal elsewhere', async () => {
    const run = await runSetup(['--yc-code'], 'other-workspace')
    assert.equal(run.exitCode, 1)
    assert.match(run.stderr, /--org <id>.*invitation/)
    assert.deepEqual(claims, [])
  })

  it('requires admin access for automatic application', async () => {
    pending = true
    isAdmin = false
    try {
      const denied = await runSetup([])
      assert.equal(denied.exitCode, 1)
      assert.match(denied.stderr, /admin_required/)
      assert.deepEqual(claims, [])
    } finally {
      pending = false
      isAdmin = true
    }
  })

  it('exits 2 with an error line for an argument error', async () => {
    const run = await runSetup(['--code', '48291374'])
    assert.equal(run.exitCode, 2)
    assert.ok(run.stderr.includes(`${ERROR_LINE_PREFIX} {"code":"bad_arguments"`))
  })
})

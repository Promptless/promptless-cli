import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { constants as cryptoConstants, createPublicKey, publicEncrypt } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ERROR_LINE_PREFIX } from '../../lib/errors'
import { SETUP_COMMAND } from './pause'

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

function encryptTo(publicKeyB64u: string, plaintext: string): string {
  const publicKey = createPublicKey({ key: Buffer.from(publicKeyB64u, 'base64url'), format: 'der', type: 'spki' })
  const ciphertext = publicEncrypt(
    { key: publicKey, padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(plaintext, 'utf8'),
  )
  return ciphertext.toString('base64url')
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
        switch (key) {
          case 'POST /v1/auth/email-code':
            return reply(202, { email: JSON.parse(raw).email, expires_in_seconds: 600, resend_after_seconds: 60 })
          case 'POST /v1/auth/email-code/verify': {
            const body = JSON.parse(raw) as { public_key: string }
            return reply(200, {
              encrypted_key: encryptTo(body.public_key, KEY),
              key_type: 'v1',
              organization_id: ORG,
              account_created: true,
              organization_created: true,
            })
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
              billing: null,
              github: { connected: false, installations: [], pending_approval: [] },
              doc_collections: [],
              triggers: [],
            })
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

  function runSetup(args: string[]): Promise<Run> {
    const env = { ...process.env }
    delete env.PROMPTLESS_CLI_API_SECRET
    env.PROMPTLESS_API_BASE_URL = apiBaseUrl
    env.PROMPTLESS_APP_BASE_URL = 'https://app.example.test'
    env.PROMPTLESS_CLI_DEVELOPER_CONFIG_FILE = join(configDir, 'env')
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'setup', ...args], {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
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

  it('exits 2 with an error line for an argument error', async () => {
    const run = await runSetup(['--code', '48291374'])
    assert.equal(run.exitCode, 2)
    assert.ok(run.stderr.includes(`${ERROR_LINE_PREFIX} {"code":"bad_arguments"`))
  })
})

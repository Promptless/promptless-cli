import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, describe, it } from 'node:test'

import { ApiError, AuthError, NetworkError } from '../api'
import { VERIFY_TIMEOUT_MS, emailAuthFailure, normalizeEmail, sendEmailCode, verifyEmailCode } from './email-code'
import type { VerifyEmailCodeRequest } from './email-code'
import { KEY_TYPE } from './keypair'

// Contract tests: both routes against a local fake runtime that records the
// request and answers with the bodies decision (g) of the setup plan specifies.

interface Recorded {
  method: string
  path: string
  authorization: string | undefined
  body: unknown
}

interface Reply {
  status: number
  body: unknown
}

const VERIFY_BODY: VerifyEmailCodeRequest = {
  email: 'dev@acme.com',
  verification_code: '48291374',
  public_key: 'pk',
  key_type: KEY_TYPE,
  organization_name: 'Acme',
}

describe('verify timeout', () => {
  it('waits longer than the 110 seconds the runtime allows key issuance', () => {
    assert.ok(VERIFY_TIMEOUT_MS > 110_000)
  })

  it('gives up with a network error once its timeout passes', async () => {
    // A runtime that accepts the request and never answers.
    const silent = createServer(() => {})
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
    const silentUrl = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`
    try {
      await assert.rejects(
        verifyEmailCode(VERIFY_BODY, { baseUrl: silentUrl, timeoutMs: 50 }),
        (err: unknown) => err instanceof NetworkError && /timed out after 50ms/.test(err.message),
      )
    } finally {
      silent.closeAllConnections()
      silent.close()
    }
  })
})

describe('email-code API contract', () => {
  let server: Server
  let baseUrl: string
  let recorded: Recorded[] = []
  let reply: Reply = { status: 500, body: null }

  before(async () => {
    server = createServer((req, res) => {
      let raw = ''
      req.on('data', (chunk: Buffer) => (raw += chunk.toString('utf8')))
      req.on('end', () => {
        recorded.push({
          method: req.method ?? '',
          path: req.url ?? '',
          authorization: req.headers.authorization,
          body: raw.length > 0 ? JSON.parse(raw) : undefined,
        })
        res.writeHead(reply.status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(reply.body))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  after(() => {
    server.closeAllConnections()
    server.close()
  })

  beforeEach(() => {
    recorded = []
  })

  it('sends the email with no credentials', async () => {
    reply = { status: 202, body: { email: 'dev@acme.com', expires_in_seconds: 600, resend_after_seconds: 60 } }
    const sent = await sendEmailCode('dev@acme.com', { baseUrl })
    assert.deepEqual(sent, { email: 'dev@acme.com', expires_in_seconds: 600, resend_after_seconds: 60 })
    assert.deepEqual(recorded, [
      { method: 'POST', path: '/v1/auth/email-code', authorization: undefined, body: { email: 'dev@acme.com' } },
    ])
  })

  it('verifies with the code, public key, and organization name and returns the encrypted key', async () => {
    const body = {
      encrypted_key: 'ct',
      key_type: KEY_TYPE,
      organization_id: 'org_new',
      account_created: true,
      organization_created: true,
    }
    reply = { status: 200, body }
    assert.deepEqual(await verifyEmailCode(VERIFY_BODY, { baseUrl }), body)
    assert.deepEqual(recorded, [
      { method: 'POST', path: '/v1/auth/email-code/verify', authorization: undefined, body: VERIFY_BODY },
    ])
  })

  it('reads attempts_remaining from a 401 verification_code_invalid', async () => {
    reply = {
      status: 401,
      body: { error: 'verification_code_invalid', message: 'That code is not right.', attempts_remaining: 3 },
    }
    const err = await verifyEmailCode(VERIFY_BODY, { baseUrl }).catch((e: unknown) => e)
    assert.ok(err instanceof AuthError)
    assert.deepEqual(emailAuthFailure(err), { code: 'verification_code_invalid', attemptsRemaining: 3 })
  })

  it('reads the organizations from a 409 organization_choice_required', async () => {
    reply = {
      status: 409,
      body: {
        error: 'organization_choice_required',
        message: 'Choose an organization.',
        organizations: [
          { id: 'org_a', name: 'Acme' },
          { id: 'org_b', name: 'Acme Labs' },
        ],
      },
    }
    const err = await verifyEmailCode(VERIFY_BODY, { baseUrl }).catch((e: unknown) => e)
    assert.deepEqual(emailAuthFailure(err), {
      code: 'organization_choice_required',
      organizations: [
        { id: 'org_a', name: 'Acme' },
        { id: 'org_b', name: 'Acme Labs' },
      ],
    })
  })

  it('reads a 429 code_recently_sent from the send route', async () => {
    reply = { status: 429, body: { error: 'code_recently_sent', message: 'Wait.', retry_after_seconds: 42 } }
    const err = await sendEmailCode('dev@acme.com', { baseUrl }).catch((e: unknown) => e)
    assert.deepEqual(emailAuthFailure(err), { code: 'code_recently_sent' })
  })

  it('reads retry_after_seconds from a 429 too_many_codes on either route', async () => {
    reply = { status: 429, body: { error: 'too_many_codes', message: 'Locked.', retry_after_seconds: 3600 } }
    const sendErr = await sendEmailCode('dev@acme.com', { baseUrl }).catch((e: unknown) => e)
    const verifyErr = await verifyEmailCode(VERIFY_BODY, { baseUrl }).catch((e: unknown) => e)
    assert.deepEqual(emailAuthFailure(sendErr), { code: 'too_many_codes', retryAfterSeconds: 3600 })
    assert.deepEqual(emailAuthFailure(verifyErr), { code: 'too_many_codes', retryAfterSeconds: 3600 })
  })
})

describe('emailAuthFailure', () => {
  function failure(status: number, body: Record<string, unknown>) {
    return emailAuthFailure(new ApiError(status, String(body.error), 'failed', body))
  }

  it('reads the context fields of each failure', () => {
    assert.deepEqual(failure(403, { error: 'admin_required', organizations: [{ id: 'org_a', name: 'Acme' }] }), {
      code: 'admin_required',
      organizations: [{ id: 'org_a', name: 'Acme' }],
    })
    assert.deepEqual(failure(409, { error: 'organization_exists_for_domain', organization_name: 'Acme' }), {
      code: 'organization_exists_for_domain',
      organizationName: 'Acme',
    })
    assert.deepEqual(failure(410, { error: 'verification_code_expired' }), { code: 'verification_code_expired' })
    assert.deepEqual(failure(403, { error: 'browser_sign_in_required', reason: 'two_factor' }), {
      code: 'browser_sign_in_required',
    })
    assert.deepEqual(failure(429, { error: 'signups_paused' }), { code: 'signups_paused' })
    assert.deepEqual(failure(503, { error: 'signups_unavailable', setting: 'RESEND_API_KEY' }), {
      code: 'signups_unavailable',
    })
  })

  it('tolerates missing context fields', () => {
    assert.deepEqual(failure(401, { error: 'verification_code_invalid' }), {
      code: 'verification_code_invalid',
      attemptsRemaining: null,
    })
    assert.deepEqual(failure(409, { error: 'organization_choice_required', organizations: [{ name: 'no id' }] }), {
      code: 'organization_choice_required',
      organizations: [],
    })
  })

  it('returns null for other errors', () => {
    assert.equal(failure(502, { error: 'clerk_unavailable' }), null)
    assert.equal(emailAuthFailure(new Error('network')), null)
  })
})

describe('normalizeEmail', () => {
  it('trims and lowercases', () => {
    assert.equal(normalizeEmail('  Dev@Acme.COM '), 'dev@acme.com')
  })

  it('rejects what the runtime rejects', () => {
    assert.equal(normalizeEmail('dev'), null)
    assert.equal(normalizeEmail('dev@acme'), null)
    assert.equal(normalizeEmail('@acme.com'), null)
    assert.equal(normalizeEmail('a@b@acme.com'), null)
    assert.equal(normalizeEmail('dev@acme..com'), null)
    assert.equal(normalizeEmail(`${'a'.repeat(246)}@acme.com`), null)
  })
})

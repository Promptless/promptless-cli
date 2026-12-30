import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'

import { ApiError, AuthError } from '../../lib/api'
import type { WhoamiResponse } from '../../lib/api'
import type { EmailAuthOrganization, VerifyEmailCodeRequest } from '../../lib/auth/email-code'
import { KEY_TYPE, encryptApiKey } from '../../lib/auth/keypair'
import { signIn } from './login'
import type { ExpiredCodeChoice, SignInDeps, SignInOptions } from './login'
import { SetupError } from './output'
import { SetupPause } from './pause'

// Sign-in state-machine tests against a fake runtime: scripted answers for the
// two email-code routes, `/v1/me`, the browser login, and the TTY prompts.

const ORGS: EmailAuthOrganization[] = [
  { id: 'org_a', name: 'Acme' },
  { id: 'org_b', name: 'Acme Labs' },
]

/** One scripted verify answer: a key issued for an organization, or an error. */
type VerifyAnswer = { issue: string; organizationId: string; created?: boolean } | ApiError

interface Script {
  savedKey?: string
  /** True when the saved key is the one in `PROMPTLESS_CLI_API_SECRET`. */
  savedKeyFromEnvironment?: boolean
  /** `/v1/me` per key. A key missing here answers 401. */
  me?: Record<string, WhoamiResponse>
  send?: Array<ApiError | 'ok'>
  verify?: VerifyAnswer[]
  emails?: Array<string | null>
  codes?: Array<string | null>
  organizations?: Array<string | null>
  expired?: Array<ExpiredCodeChoice | null>
  gitUserEmail?: string | null
}

interface Calls {
  sent: string[]
  verified: VerifyEmailCodeRequest[]
  saved: string[]
  browser: number
  emailPromptInitial: Array<string | null>
  codePrompts: number
  organizationPrompts: EmailAuthOrganization[][]
}

function me(email: string, orgId: string, orgName: string): WhoamiResponse {
  return { user_id: 'user_1', email, name: null, organization_id: orgId, organization_name: orgName }
}

function failure(status: number, code: string, extra: Record<string, unknown> = {}): ApiError {
  const body = { error: code, message: code, ...extra }
  return status === 401 ? new AuthError(status, code, body) : new ApiError(status, code, code, body)
}

function next<T>(queue: T[] | undefined, what: string): T {
  const value = queue?.shift()
  if (value === undefined) throw new Error(`unexpected ${what}`)
  return value
}

function fake(script: Script): { deps: SignInDeps; calls: Calls } {
  const calls: Calls = {
    sent: [],
    verified: [],
    saved: [],
    browser: 0,
    emailPromptInitial: [],
    codePrompts: 0,
    organizationPrompts: [],
  }
  const whoamiFor = (key: string): WhoamiResponse => {
    const found = script.me?.[key]
    if (found === undefined) throw new AuthError(401, 'authentication_failed', null)
    return found
  }
  const deps: SignInDeps = {
    savedKey: () => script.savedKey,
    savedKeyFromEnvironment: () => script.savedKeyFromEnvironment ?? false,
    saveKey: (key) => calls.saved.push(key),
    whoami: async (key) => whoamiFor(key),
    sendCode: async (email) => {
      calls.sent.push(email)
      const answer = next(script.send, 'send')
      if (answer !== 'ok') throw answer
      return { email, expires_in_seconds: 600, resend_after_seconds: 60 }
    },
    verifyCode: async (body) => {
      calls.verified.push(body)
      const answer = next(script.verify, 'verify')
      if (answer instanceof ApiError) throw answer
      return {
        encrypted_key: await encryptApiKey(answer.issue, body.public_key),
        key_type: KEY_TYPE,
        organization_id: answer.organizationId,
        account_created: answer.created ?? false,
        organization_created: answer.created ?? false,
      }
    },
    browserSignIn: async () => {
      calls.browser++
      return 'sk-pl-browser'
    },
    gitUserEmail: () => script.gitUserEmail ?? null,
    prompts: {
      email: async (initial) => {
        calls.emailPromptInitial.push(initial)
        return next(script.emails, 'email prompt')
      },
      code: async () => {
        calls.codePrompts++
        return next(script.codes, 'code prompt')
      },
      organization: async (organizations) => {
        calls.organizationPrompts.push(organizations)
        return next(script.organizations, 'organization prompt')
      },
      expiredCode: async () => next(script.expired, 'expired-code prompt'),
    },
  }
  return { deps, calls }
}

function options(overrides: Partial<SignInOptions>): SignInOptions {
  return {
    org: null,
    email: null,
    code: null,
    orgName: null,
    browser: false,
    openBrowser: false,
    interactive: true,
    gitRemoteOwner: null,
    ...overrides,
  }
}

async function pauseOf(promise: Promise<unknown>): Promise<SetupPause> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  assert.ok(err instanceof SetupPause, `expected a pause, got ${String(err)}`)
  return err
}

async function setupErrorOf(promise: Promise<unknown>): Promise<SetupError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  assert.ok(err instanceof SetupError, `expected a SetupError, got ${String(err)}`)
  return err
}

describe('signIn', () => {
  beforeEach(() => {
    mock.method(process.stderr, 'write', () => true)
  })
  afterEach(() => {
    mock.restoreAll()
  })

  describe('in a TTY', () => {
    it('signs up a new email in one run, naming the organization from the work-email domain', async () => {
      const { deps, calls } = fake({
        gitUserEmail: 'Dev@Acme.com',
        emails: ['Dev@Acme.com'],
        send: ['ok'],
        codes: ['4829 1374'],
        verify: [{ issue: 'sk-pl-new', organizationId: 'org_new', created: true }],
        me: { 'sk-pl-new': me('dev@acme.com', 'org_new', 'Acme') },
      })
      const session = await signIn(options({ gitRemoteOwner: 'acme-inc' }), deps)

      assert.deepEqual(calls.emailPromptInitial, ['Dev@Acme.com'])
      assert.deepEqual(calls.sent, ['dev@acme.com'])
      assert.equal(calls.verified.length, 1)
      assert.equal(calls.verified[0].email, 'dev@acme.com')
      assert.equal(calls.verified[0].verification_code, '48291374')
      assert.equal(calls.verified[0].organization_name, 'Acme')
      assert.equal(calls.verified[0].organization_id, undefined)
      assert.deepEqual(calls.saved, ['sk-pl-new'])
      assert.equal(calls.browser, 0)
      assert.deepEqual(session, {
        client: { apiSecret: 'sk-pl-new' },
        email: 'dev@acme.com',
        orgId: 'org_new',
        orgName: 'Acme',
        orgSelected: false,
      })
    })

    it('issues a key for the one organization an existing admin has', async () => {
      const { deps, calls } = fake({
        send: ['ok'],
        codes: ['11111111'],
        verify: [{ issue: 'sk-pl-a', organizationId: 'org_a' }],
        me: { 'sk-pl-a': me('dev@acme.com', 'org_a', 'Acme') },
      })
      const session = await signIn(options({ email: 'dev@acme.com' }), deps)
      assert.equal(session.orgId, 'org_a')
      assert.deepEqual(calls.saved, ['sk-pl-a'])
    })

    it('lists several organizations and verifies again with the chosen one and the same code', async () => {
      const { deps, calls } = fake({
        send: ['ok'],
        codes: ['11111111'],
        verify: [
          failure(409, 'organization_choice_required', { organizations: ORGS }),
          { issue: 'sk-pl-b', organizationId: 'org_b' },
        ],
        organizations: ['org_b'],
        me: { 'sk-pl-b': me('dev@acme.com', 'org_b', 'Acme Labs') },
      })
      const session = await signIn(options({ email: 'dev@acme.com' }), deps)

      assert.deepEqual(calls.organizationPrompts, [ORGS])
      assert.deepEqual(
        calls.verified.map((body) => [body.verification_code, body.organization_id]),
        [
          ['11111111', undefined],
          ['11111111', 'org_b'],
        ],
      )
      assert.equal(calls.verified[0].public_key, calls.verified[1].public_key)
      assert.equal(session.orgId, 'org_b')
      assert.equal(session.orgSelected, true)
    })

    it('sends --org as the organization without asking', async () => {
      const { deps, calls } = fake({
        send: ['ok'],
        codes: ['11111111'],
        verify: [{ issue: 'sk-pl-b', organizationId: 'org_b' }],
        me: { 'sk-pl-b': me('dev@acme.com', 'org_b', 'Acme Labs') },
      })
      await signIn(options({ email: 'dev@acme.com', org: 'org_b' }), deps)
      assert.equal(calls.verified[0].organization_id, 'org_b')
      assert.deepEqual(calls.organizationPrompts, [])
    })

    it('asks again after a wrong code', async () => {
      const { deps, calls } = fake({
        verify: [
          failure(401, 'verification_code_invalid', { attempts_remaining: 4 }),
          { issue: 'sk-pl-a', organizationId: 'org_a' },
        ],
        codes: ['22222222'],
        me: { 'sk-pl-a': me('dev@acme.com', 'org_a', 'Acme') },
      })
      const session = await signIn(options({ email: 'dev@acme.com', code: '11111111' }), deps)

      assert.deepEqual(calls.sent, [])
      assert.deepEqual(
        calls.verified.map((body) => body.verification_code),
        ['11111111', '22222222'],
      )
      assert.equal(session.orgId, 'org_a')
    })

    it('sends a new code when the code expired and the user asks for one', async () => {
      const { deps, calls } = fake({
        verify: [failure(410, 'verification_code_expired'), { issue: 'sk-pl-a', organizationId: 'org_a' }],
        expired: ['resend'],
        send: ['ok'],
        codes: ['33333333'],
        me: { 'sk-pl-a': me('dev@acme.com', 'org_a', 'Acme') },
      })
      await signIn(options({ email: 'dev@acme.com', code: '11111111' }), deps)

      assert.deepEqual(calls.sent, ['dev@acme.com'])
      assert.deepEqual(
        calls.verified.map((body) => body.verification_code),
        ['11111111', '33333333'],
      )
    })

    it('offers a new code after a wrong code with no attempts left', async () => {
      const { deps, calls } = fake({
        verify: [
          failure(401, 'verification_code_invalid', { attempts_remaining: 0 }),
          { issue: 'sk-pl-a', organizationId: 'org_a' },
        ],
        expired: ['resend'],
        send: ['ok'],
        codes: ['33333333'],
        me: { 'sk-pl-a': me('dev@acme.com', 'org_a', 'Acme') },
      })
      await signIn(options({ email: 'dev@acme.com', code: '11111111' }), deps)

      assert.deepEqual(calls.sent, ['dev@acme.com'])
      assert.equal(calls.codePrompts, 1)
      assert.deepEqual(
        calls.verified.map((body) => body.verification_code),
        ['11111111', '33333333'],
      )
    })

    it('stops at a lockout after a wrong code, without asking again', async () => {
      const { deps, calls } = fake({
        verify: [
          failure(401, 'verification_code_invalid', { attempts_remaining: 1 }),
          failure(429, 'too_many_codes', { retry_after_seconds: 3600 }),
        ],
        codes: ['22222222'],
      })
      const err = await setupErrorOf(signIn(options({ email: 'dev@acme.com', code: '11111111' }), deps))

      assert.equal(err.code, 'login_failed')
      assert.equal(calls.codePrompts, 1)
      assert.deepEqual(calls.sent, [])
      assert.deepEqual(calls.saved, [])
    })

    it('stops when the user cancels after the code expired', async () => {
      const { deps, calls } = fake({ verify: [failure(410, 'verification_code_expired')], expired: ['cancel'] })
      const err = await setupErrorOf(signIn(options({ email: 'dev@acme.com', code: '11111111' }), deps))
      assert.equal(err.code, 'cancelled')
      assert.deepEqual(calls.saved, [])
    })

    it('uses a code sent less than a minute ago', async () => {
      const { deps, calls } = fake({
        send: [failure(429, 'code_recently_sent', { retry_after_seconds: 30 })],
        codes: ['11111111'],
        verify: [{ issue: 'sk-pl-a', organizationId: 'org_a' }],
        me: { 'sk-pl-a': me('dev@acme.com', 'org_a', 'Acme') },
      })
      await signIn(options({ email: 'dev@acme.com' }), deps)
      assert.equal(calls.codePrompts, 1)
      assert.equal(calls.verified.length, 1)
    })

    it('switches to the browser for an account that needs more than an email code', async () => {
      const { deps, calls } = fake({
        send: ['ok'],
        codes: ['11111111'],
        verify: [failure(403, 'browser_sign_in_required', { reason: 'two_factor' })],
        me: { 'sk-pl-browser': me('dev@acme.com', 'org_a', 'Acme') },
      })
      const session = await signIn(options({ email: 'dev@acme.com' }), deps)
      assert.equal(calls.browser, 1)
      assert.deepEqual(calls.saved, ['sk-pl-browser'])
      assert.equal(session.client.apiSecret, 'sk-pl-browser')
    })
  })

  describe('without a TTY', () => {
    const nonTty = (overrides: Partial<SignInOptions>) => options({ ...overrides, interactive: false })

    it('pauses for --email without sending anything', async () => {
      const { deps, calls } = fake({})
      const paused = await pauseOf(signIn(nonTty({}), deps))
      assert.deepEqual(paused.change, { add: { name: '--email', placeholder: '<email>' } })
      assert.deepEqual(calls.sent, [])
    })

    it('sends the code and pauses for --code', async () => {
      const { deps, calls } = fake({ send: ['ok'] })
      const paused = await pauseOf(signIn(nonTty({ email: 'agent@acme.com' }), deps))
      assert.deepEqual(paused.change, { add: { name: '--code', placeholder: '<code>' } })
      assert.deepEqual(calls.sent, ['agent@acme.com'])
      assert.deepEqual(calls.verified, [])
    })

    it('checks --code, saves the key, and signs in', async () => {
      const { deps, calls } = fake({
        verify: [{ issue: 'sk-pl-new', organizationId: 'org_new', created: true }],
        me: { 'sk-pl-new': me('agent@gmail.com', 'org_new', 'acme') },
      })
      const session = await signIn(
        nonTty({ email: 'agent@gmail.com', code: '48291374', gitRemoteOwner: 'acme' }),
        deps,
      )
      assert.equal(calls.verified[0].organization_name, 'acme')
      assert.deepEqual(calls.saved, ['sk-pl-new'])
      assert.equal(session.orgId, 'org_new')
    })

    it('pauses for --org with every organization listed', async () => {
      const { deps, calls } = fake({ verify: [failure(409, 'organization_choice_required', { organizations: ORGS })] })
      const paused = await pauseOf(signIn(nonTty({ email: 'dev@acme.com', code: '11111111' }), deps))
      assert.deepEqual(paused.change, { add: { name: '--org', placeholder: '<organization-id>' } })
      for (const org of ORGS) assert.ok(paused.needs.some((line) => line.includes(org.id)))
      assert.deepEqual(calls.organizationPrompts, [])
      assert.deepEqual(calls.saved, [])
    })

    it('fails on a wrong code', async () => {
      const { deps } = fake({ verify: [failure(401, 'verification_code_invalid', { attempts_remaining: 2 })] })
      const err = await setupErrorOf(signIn(nonTty({ email: 'dev@acme.com', code: '11111111' }), deps))
      assert.equal(err.code, 'verification_code_invalid')
    })

    it('pauses without --code when the code expired', async () => {
      const { deps, calls } = fake({ verify: [failure(410, 'verification_code_expired')] })
      const paused = await pauseOf(signIn(nonTty({ email: 'dev@acme.com', code: '11111111' }), deps))
      assert.deepEqual(paused.change, { drop: ['--code'] })
      assert.deepEqual(calls.sent, [])
    })

    it('pauses without --code after a wrong code with no attempts left', async () => {
      const { deps } = fake({ verify: [failure(401, 'verification_code_invalid', { attempts_remaining: 0 })] })
      const paused = await pauseOf(signIn(nonTty({ email: 'dev@acme.com', code: '11111111' }), deps))
      assert.deepEqual(paused.change, { drop: ['--code'] })
    })

    it('fails for an account that needs the browser', async () => {
      const { deps, calls } = fake({ verify: [failure(403, 'browser_sign_in_required')] })
      const err = await setupErrorOf(signIn(nonTty({ email: 'dev@acme.com', code: '11111111' }), deps))
      assert.equal(err.code, 'browser_sign_in_required')
      assert.equal(calls.browser, 0)
    })
  })

  describe('saved key and browser', () => {
    it('reuses a saved key that fits the run', async () => {
      const { deps, calls } = fake({ savedKey: 'sk-pl-saved', me: { 'sk-pl-saved': me('dev@acme.com', 'org_a', 'Acme') } })
      const session = await signIn(options({ email: 'dev@acme.com', interactive: false }), deps)
      assert.equal(session.client.apiSecret, 'sk-pl-saved')
      assert.equal(session.orgSelected, false)
      assert.deepEqual(calls.sent, [])
      assert.deepEqual(calls.saved, [])
    })

    it('ignores a saved key for another email', async () => {
      const { deps, calls } = fake({
        savedKey: 'sk-pl-saved',
        send: ['ok'],
        me: { 'sk-pl-saved': me('someone@acme.com', 'org_a', 'Acme') },
      })
      await pauseOf(signIn(options({ email: 'agent@acme.com', interactive: false }), deps))
      assert.deepEqual(calls.sent, ['agent@acme.com'])
    })

    it('ignores a saved key the runtime no longer accepts', async () => {
      const { deps, calls } = fake({ savedKey: 'sk-pl-revoked' })
      await pauseOf(signIn(options({ interactive: false }), deps))
      assert.deepEqual(calls.sent, [])
    })

    it('reuses an environment key that fits the run', async () => {
      const { deps, calls } = fake({
        savedKey: 'sk-pl-env',
        savedKeyFromEnvironment: true,
        me: { 'sk-pl-env': me('dev@acme.com', 'org_a', 'Acme') },
      })
      const session = await signIn(options({ email: 'dev@acme.com', org: 'org_a', interactive: false }), deps)
      assert.equal(session.client.apiSecret, 'sk-pl-env')
      assert.equal(session.orgSelected, true)
      assert.deepEqual(calls.saved, [])
    })

    it('stops before sending a code when the environment key belongs to another email', async () => {
      const { deps, calls } = fake({
        savedKey: 'sk-pl-env',
        savedKeyFromEnvironment: true,
        me: { 'sk-pl-env': me('bob@b.com', 'org_b', 'B Corp') },
      })
      const err = await setupErrorOf(signIn(options({ email: 'alice@a.com', interactive: false }), deps))
      assert.equal(err.code, 'api_key_in_environment')
      assert.match(err.message, /belongs to bob@b\.com, not alice@a\.com/)
      assert.match(err.message, /Unset PROMPTLESS_CLI_API_SECRET/)
      assert.deepEqual(calls.sent, [])
      assert.deepEqual(calls.saved, [])
    })

    it('stops before the browser login when the environment key belongs to another organization', async () => {
      const { deps, calls } = fake({
        savedKey: 'sk-pl-env',
        savedKeyFromEnvironment: true,
        me: { 'sk-pl-env': me('dev@acme.com', 'org_b', 'Acme Labs') },
      })
      const err = await setupErrorOf(signIn(options({ org: 'org_a', browser: true }), deps))
      assert.equal(err.code, 'api_key_in_environment')
      assert.match(err.message, /belongs to Acme Labs \(org_b\), not org_a/)
      assert.equal(calls.browser, 0)
    })

    it('stops before sending a code when the runtime rejects the environment key', async () => {
      const { deps, calls } = fake({ savedKey: 'sk-pl-revoked', savedKeyFromEnvironment: true })
      const err = await setupErrorOf(signIn(options({ email: 'dev@acme.com', interactive: false }), deps))
      assert.equal(err.code, 'api_key_in_environment')
      assert.match(err.message, /rejected the API key in PROMPTLESS_CLI_API_SECRET/)
      assert.deepEqual(calls.sent, [])
    })

    it('runs the browser login with --browser', async () => {
      const { deps, calls } = fake({ me: { 'sk-pl-browser': me('dev@acme.com', 'org_a', 'Acme') } })
      const session = await signIn(options({ browser: true }), deps)
      assert.equal(calls.browser, 1)
      assert.deepEqual(calls.sent, [])
      assert.equal(session.orgId, 'org_a')
    })
  })

  describe('failures that end sign-in', () => {
    const cases: Array<[string, ApiError, string]> = [
      ['a domain another organization enrolls by', failure(409, 'organization_exists_for_domain', { organization_name: 'Acme' }), 'organization_exists_for_domain'],
      ['a member who is not an admin', failure(403, 'admin_required', { organizations: ORGS }), 'admin_required'],
      ['an --org the account does not belong to', failure(403, 'organization_not_a_member'), 'bad_arguments'],
      ['paused sign-ups', failure(429, 'signups_paused'), 'signups_paused'],
    ]
    for (const [name, error, code] of cases) {
      it(`ends with ${code} for ${name}`, async () => {
        const { deps, calls } = fake({ verify: [error] })
        const err = await setupErrorOf(signIn(options({ email: 'dev@acme.com', code: '11111111' }), deps))
        assert.equal(err.code, code)
        assert.deepEqual(calls.saved, [])
      })
    }

    it('ends with login_failed, without a pause, when the send route refuses a locked email', async () => {
      const { deps, calls } = fake({ send: [failure(429, 'too_many_codes', { retry_after_seconds: 1200 })] })
      const err = await setupErrorOf(signIn(options({ email: 'dev@acme.com', interactive: false }), deps))
      assert.equal(err.code, 'login_failed')
      assert.deepEqual(calls.verified, [])
    })

    it('ends with signups_unavailable when the send route cannot email', async () => {
      const { deps } = fake({ send: [failure(503, 'signups_unavailable', { setting: 'RESEND_API_KEY' })] })
      const err = await setupErrorOf(signIn(options({ email: 'dev@acme.com', interactive: false }), deps))
      assert.equal(err.code, 'signups_unavailable')
    })
  })
})

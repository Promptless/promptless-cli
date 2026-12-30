import { execFileSync } from 'node:child_process'

import { APP_BASE_URL, AuthError, whoami } from '../../lib/api'
import type { WhoamiResponse } from '../../lib/api'
import {
  VERIFICATION_CODE_PATTERN,
  emailAuthFailure,
  normalizeEmail,
  sendEmailCode,
  verifyEmailCode,
} from '../../lib/auth/email-code'
import type {
  EmailAuthFailure,
  EmailAuthOrganization,
  EmailCodeSent,
  VerifyEmailCodeRequest,
  VerifyEmailCodeResponse,
} from '../../lib/auth/email-code'
import { KEY_TYPE, decryptApiKey, generateKeypair } from '../../lib/auth/keypair'
import { startLoopbackLogin } from '../../lib/auth/loopback'
import { openInBrowser } from '../../lib/browser'
import {
  API_SECRET_ENV_VAR,
  apiSecretIsFromEnvironment,
  getApiSecret,
  loadConfigFile,
  resolveConfigFilePath,
  saveConfigFile,
} from '../../lib/config'
import { defaultOrganizationName } from '../../lib/org-name'
import type { SetupClient } from '../../lib/setup-api'
import { link } from '../../lib/ui/link'
import { askText, selectOne } from '../../lib/ui/prompt'
import { SetupError, answered, done, note, step, warn } from './output'
import { SETUP_COMMAND, SetupPause } from './pause'

// Screen 1: sign in. Reuse the saved key when `/v1/me` accepts it for the
// requested email and organization. Otherwise sign in with a code the runtime
// emails, or through the `/cli/auth` page with `--browser` or when the
// account needs more than an email code. Every path saves the key to the
// config file that `promptless login` uses.

const LOGIN_TIMEOUT_MS = 15 * 60 * 1000

export interface SignInOptions {
  /** `--org`: the organization setup must run against. */
  org: string | null
  /** `--email`, normalized. */
  email: string | null
  /** `--code`. */
  code: string | null
  /** `--org-name`. */
  orgName: string | null
  /** `--browser`: sign in through the `/cli/auth` page. */
  browser: boolean
  openBrowser: boolean
  /** True when stdin and stderr are TTYs. Without one, sign-in never prompts and pauses instead. */
  interactive: boolean
  /** The owner in the current directory's github.com `origin`, for the organization-name default. */
  gitRemoteOwner: string | null
}

export interface Session {
  client: SetupClient
  email: string
  orgId: string
  orgName: string
  /** The user chose this workspace via --org or the terminal picker in this run. */
  orgSelected: boolean
}

export type ExpiredCodeChoice = 'cancel' | 'resend'

/** The questions terminal sign-up asks in a TTY. Each resolves null when the user cancels. */
export interface SignInPrompts {
  email: (initial: string | null) => Promise<string | null>
  code: () => Promise<string | null>
  organization: (organizations: EmailAuthOrganization[]) => Promise<string | null>
  expiredCode: () => Promise<ExpiredCodeChoice | null>
}

/** Everything sign-in reaches outside itself, so tests can drive it with fakes. */
export interface SignInDeps {
  savedKey: () => string | undefined
  /** True when `savedKey` returns the key in `PROMPTLESS_CLI_API_SECRET`, which overrides the config file. */
  savedKeyFromEnvironment: () => boolean
  saveKey: (apiKey: string) => void
  whoami: (apiKey: string) => Promise<WhoamiResponse>
  sendCode: (email: string) => Promise<EmailCodeSent>
  verifyCode: (body: VerifyEmailCodeRequest) => Promise<VerifyEmailCodeResponse>
  /** Run the `/cli/auth` loopback login and return the new key. */
  browserSignIn: () => Promise<string>
  /** `git config user.email`, which prefills the email prompt. */
  gitUserEmail: () => string | null
  prompts: SignInPrompts
}

/** Failures sign-in answers by asking again, choosing, or switching to the browser. */
type RecoverableCode =
  | 'verification_code_invalid'
  | 'verification_code_expired'
  | 'organization_choice_required'
  | 'browser_sign_in_required'
  | 'code_recently_sent'

/** Failures that end sign-in. */
type FinalFailure = Exclude<EmailAuthFailure, { code: RecoverableCode }>

const RECOVERABLE_CODES: ReadonlySet<string> = new Set<RecoverableCode>([
  'verification_code_invalid',
  'verification_code_expired',
  'organization_choice_required',
  'browser_sign_in_required',
  'code_recently_sent',
])

function isFinal(failure: EmailAuthFailure): failure is FinalFailure {
  return !RECOVERABLE_CODES.has(failure.code)
}

function readGitUserEmail(): string | null {
  try {
    const email = execFileSync('git', ['config', 'user.email'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return email.length > 0 ? email : null
  } catch {
    // No git, or no user.email configured.
    return null
  }
}

function digitsOnly(code: string): string {
  return code.replace(/\s/g, '')
}

const TTY_PROMPTS: SignInPrompts = {
  email: (initial) =>
    askText({
      message: 'Email',
      initial: initial ?? undefined,
      validate: (value) => (normalizeEmail(value) === null ? 'Enter an email address.' : undefined),
    }),
  code: () =>
    askText({
      message: 'Code',
      placeholder: '8 digits',
      validate: (value) =>
        VERIFICATION_CODE_PATTERN.test(digitsOnly(value)) ? undefined : 'Enter the 8 digits from the email.',
    }),
  organization: (organizations) =>
    selectOne<string>({
      message: 'Which organization should setup use?',
      choices: organizations.map((org) => ({ value: org.id, label: org.name, hint: org.id })),
    }),
  expiredCode: () =>
    selectOne<ExpiredCodeChoice>({
      message: 'The code expired.',
      choices: [
        { value: 'cancel', label: 'Cancel' },
        { value: 'resend', label: 'Send a new code' },
      ],
    }),
}

async function loopbackSignIn(opts: SignInOptions): Promise<string> {
  const login = await startLoopbackLogin({
    timeoutMs: LOGIN_TIMEOUT_MS,
    readPastedCode: opts.interactive,
    intent: 'setup',
    orgId: opts.org ?? undefined,
    onInvalidPaste: () => warn("That code didn't decrypt. Paste the full code, or wait for the browser."),
  })

  if (opts.openBrowser) {
    openInBrowser(login.authUrl)
    note(`Opened ${link(login.authUrl)} in your browser.`)
  } else {
    note(`Open ${link(login.authUrl)} in your browser.`)
  }
  note('New to Promptless? Create an account on that page.')
  if (opts.interactive) note('If the page shows a code instead of returning here, paste the code and press Enter.')

  const result = await login.result
  if (!result.ok) {
    if (result.code === 'user_cancelled') {
      throw new SetupError('cancelled', 'Sign-in was cancelled in the browser. Nothing was changed.')
    }
    throw new SetupError('login_failed', `Sign-in failed: ${result.error}`)
  }
  return result.apiKey
}

/** The dependencies a real run uses. */
export function liveSignInDeps(opts: SignInOptions): SignInDeps {
  return {
    savedKey: getApiSecret,
    savedKeyFromEnvironment: apiSecretIsFromEnvironment,
    saveKey: (apiKey) => {
      const config = loadConfigFile()
      config.PROMPTLESS_CLI_API_SECRET = apiKey
      saveConfigFile(config)
      note(`Saved the API key to ${resolveConfigFilePath()}`)
    },
    whoami: (apiKey) => whoami(apiKey),
    sendCode: (email) => sendEmailCode(email),
    verifyCode: (body) => verifyEmailCode(body),
    browserSignIn: () => loopbackSignIn(opts),
    gitUserEmail: readGitUserEmail,
    prompts: TTY_PROMPTS,
  }
}

async function whoamiOrNull(deps: SignInDeps, apiSecret: string): Promise<WhoamiResponse | null> {
  try {
    return await deps.whoami(apiSecret)
  } catch (err) {
    if (err instanceof AuthError) return null
    throw err
  }
}

/** Why the saved key does not fit this run, or null when setup can use it. */
function savedKeyMismatch(me: WhoamiResponse, opts: SignInOptions): string | null {
  if (opts.email !== null && me.email.toLowerCase() !== opts.email) {
    return `The saved key belongs to ${me.email}. Signing in as ${opts.email}.`
  }
  if (opts.org !== null && me.organization_id !== opts.org) {
    return `The saved key belongs to ${me.organization_name ?? me.organization_id}. Sign in to choose ${opts.org}.`
  }
  return null
}

/**
 * The error for an environment key setup cannot use. Signing in would save a
 * new key to the config file, but every later run would still read the
 * environment key, so the `Next:` command would loop or continue as another
 * account. Stop before a code is sent.
 */
function environmentKeyError(me: WhoamiResponse | null, opts: SignInOptions): SetupError {
  let problem: string
  if (me === null) {
    problem = `Promptless rejected the API key in ${API_SECRET_ENV_VAR}.`
  } else if (opts.email !== null && me.email.toLowerCase() !== opts.email) {
    problem = `The API key in ${API_SECRET_ENV_VAR} belongs to ${me.email}, not ${opts.email}.`
  } else {
    problem =
      `The API key in ${API_SECRET_ENV_VAR} belongs to ${me.organization_name ?? me.organization_id} ` +
      `(${me.organization_id}), not ${opts.org}.`
  }
  return new SetupError(
    'api_key_in_environment',
    `${problem} That variable overrides the key setup saves when you sign in. ` +
      `Unset ${API_SECRET_ENV_VAR}, then run setup again.`,
  )
}

function signedIn(apiSecret: string, me: WhoamiResponse, selectedOrg: string | null): Session {
  const orgName = me.organization_name ?? me.organization_id
  done(`Signed in as ${me.email}, organization ${orgName}`)
  return { client: { apiSecret }, email: me.email, orgId: me.organization_id, orgName, orgSelected: selectedOrg === me.organization_id }
}

async function browserSession(opts: SignInOptions, deps: SignInDeps): Promise<Session> {
  const apiSecret = await deps.browserSignIn()
  // Check the new key and its organization before it replaces the saved key.
  const me = await deps.whoami(apiSecret)
  if (opts.org !== null && me.organization_id !== opts.org) {
    throw new SetupError(
      'bad_arguments',
      `You signed in to ${me.organization_name ?? me.organization_id} (${me.organization_id}), not ${opts.org}. ` +
        'Run `promptless setup` again and choose that organization on the sign-in page.',
    )
  }
  deps.saveKey(apiSecret)
  return signedIn(apiSecret, me, opts.org)
}

function finalError(failure: FinalFailure, email: string, opts: SignInOptions): SetupError {
  switch (failure.code) {
    case 'admin_required': {
      const names = failure.organizations.map((org) => org.name).join(', ')
      const where = names.length > 0 ? ` of ${names}` : ''
      return new SetupError(
        'admin_required',
        `Setup needs an organization admin, and ${email} is not an admin${where}. Ask an admin to run setup.`,
      )
    }
    case 'organization_not_a_member':
      return new SetupError(
        'bad_arguments',
        `${email} is not a member of ${opts.org ?? 'that organization'}. Run setup again without --org.`,
      )
    case 'organization_exists_for_domain':
      return new SetupError(
        'organization_exists_for_domain',
        `${failure.organizationName ?? 'An organization'} already uses the email domain of ${email} on Promptless. ` +
          `Sign up at ${APP_BASE_URL}/sign-up to join it, then run setup again.`,
      )
    case 'signups_paused':
      return new SetupError('signups_paused', 'Promptless has paused new sign-ins for now. Run setup again later.')
    case 'signups_unavailable':
      return new SetupError(
        'signups_unavailable',
        'Promptless cannot send sign-in codes right now. Run setup again later, or sign in with --browser.',
      )
    case 'too_many_codes': {
      const minutes = Math.max(1, Math.ceil((failure.retryAfterSeconds ?? 3600) / 60))
      return new SetupError(
        'login_failed',
        `${email} cannot get or use a code for now: it got too many codes this hour, or 10 wrong codes in a row. ` +
          `Run setup again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
      )
    }
    case 'verification_in_progress':
      return new SetupError('login_failed', `Another sign-in for ${email} is running. Wait for it to finish, then run setup again.`)
    case 'account_unavailable':
      return new SetupError(
        'login_failed',
        `The Promptless account for ${email} cannot sign in: it is locked, banned, or has not verified this email. ` +
          `Sign in at ${APP_BASE_URL} to see why.`,
      )
    case 'email_not_allowed':
      return new SetupError('login_failed', `Promptless does not accept ${email}. Use a work email address.`)
  }
}

/** Throw the error that ends sign-in for `err`, or `err` itself when sign-in has no answer for it. */
function rethrowFinal(err: unknown, email: string, opts: SignInOptions): never {
  const failure = emailAuthFailure(err)
  if (failure !== null && isFinal(failure)) throw finalError(failure, email, opts)
  throw err
}

/** Email a code, then return it from the prompt. Without a TTY, pause for `--code`. */
async function sendAndAskForCode(email: string, opts: SignInOptions, deps: SignInDeps): Promise<string> {
  let sent: string
  try {
    const response = await deps.sendCode(email)
    const minutes = Math.round(response.expires_in_seconds / 60)
    sent = `Sent an 8-digit code to ${email}. It expires in ${minutes} minutes.`
  } catch (err) {
    if (emailAuthFailure(err)?.code !== 'code_recently_sent') rethrowFinal(err, email, opts)
    sent = `A code went to ${email} less than a minute ago. Use that code.`
  }

  if (!opts.interactive) throw new SetupPause([sent], { add: { name: '--code', placeholder: '<code>' } })
  note(sent)
  return digitsOnly(answered(await deps.prompts.code()))
}

async function emailForSignIn(opts: SignInOptions, deps: SignInDeps): Promise<string> {
  if (opts.email !== null) return opts.email
  if (!opts.interactive) {
    throw new SetupPause(['Setup signs in with a code it emails to you.'], {
      add: { name: '--email', placeholder: '<email>' },
    })
  }
  const answer = answered(await deps.prompts.email(deps.gitUserEmail()))
  const email = normalizeEmail(answer)
  if (email === null) throw new SetupError('bad_arguments', `'${answer}' is not an email address.`)
  return email
}

function organizationList(organizations: EmailAuthOrganization[]): string[] {
  return organizations.map((org) => `  ${org.id}  ${org.name}`)
}

async function emailCodeSession(opts: SignInOptions, deps: SignInDeps): Promise<Session> {
  const email = await emailForSignIn(opts, deps)
  const organizationName = defaultOrganizationName({
    flag: opts.orgName,
    email,
    gitRemoteOwner: opts.gitRemoteOwner,
  })
  const keys = await generateKeypair()
  let code = opts.code ?? (await sendAndAskForCode(email, opts, deps))
  let organizationId = opts.org

  for (;;) {
    let response: VerifyEmailCodeResponse
    try {
      response = await deps.verifyCode({
        email,
        verification_code: code,
        public_key: keys.publicKeyB64u,
        key_type: KEY_TYPE,
        organization_id: organizationId ?? undefined,
        organization_name: organizationName,
      })
    } catch (err) {
      const failure = emailAuthFailure(err)
      if (failure === null || isFinal(failure)) rethrowFinal(err, email, opts)

      // The runtime deletes the code with its last attempt, so a wrong code with none left is an expired one.
      const expired =
        failure.code === 'verification_code_expired' ||
        (failure.code === 'verification_code_invalid' && failure.attemptsRemaining === 0)

      if (failure.code === 'verification_code_invalid' && !expired) {
        const left = failure.attemptsRemaining
        const attempts = left === null ? '' : ` ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`
        if (!opts.interactive) {
          throw new SetupError(
            'verification_code_invalid',
            `That code is not the one sent to ${email}.${attempts} ` +
              'Run the command again with the code from the latest email.',
          )
        }
        warn(`That code is not right.${attempts}`)
        code = digitsOnly(answered(await deps.prompts.code()))
        continue
      }

      if (expired) {
        if (!opts.interactive) {
          throw new SetupPause([`The code for ${email} expired or ran out of attempts. Run the command again for a new one.`], {
            drop: ['--code'],
          })
        }
        if (failure.code === 'verification_code_invalid') warn('That code is not right, and no attempts are left.')
        if (answered(await deps.prompts.expiredCode()) === 'cancel') {
          throw new SetupError('cancelled', 'Sign-in was cancelled. Nothing was changed.')
        }
        code = await sendAndAskForCode(email, opts, deps)
        continue
      }

      if (failure.code === 'organization_choice_required') {
        if (!opts.interactive) {
          throw new SetupPause(
            [
              `${email} administers several organizations. Choose one with --org:`,
              ...organizationList(failure.organizations),
            ],
            { add: { name: '--org', placeholder: '<organization-id>' } },
          )
        }
        organizationId = answered(await deps.prompts.organization(failure.organizations))
        continue
      }

      if (failure.code === 'browser_sign_in_required') {
        if (!opts.interactive) {
          throw new SetupError(
            'browser_sign_in_required',
            `${email} signs in with two-factor authentication or enterprise SSO. ` +
              `Run \`${SETUP_COMMAND} --browser\` in a terminal.`,
          )
        }
        note(`${email} signs in with two-factor authentication or enterprise SSO, so setup uses the sign-in page.`)
        return browserSession(opts, deps)
      }

      // `code_recently_sent` answers only the send route.
      throw err
    }

    let apiSecret: string
    try {
      apiSecret = await decryptApiKey(response.encrypted_key, keys.privateKey)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      throw new SetupError('login_failed', `Sign-in failed: the key did not decrypt (${message}).`)
    }
    if (response.organization_created) {
      done(
        response.account_created
          ? `Created your Promptless account and the organization ${organizationName}`
          : `Created the organization ${organizationName}`,
      )
    }
    // Save before `/v1/me`, unlike `browserSession`. The code is already used,
    // so this is the only copy of the key, and the runtime has already checked
    // `--org`. Saving first keeps the key when `/v1/me` fails.
    deps.saveKey(apiSecret)
    return signedIn(apiSecret, await deps.whoami(apiSecret), organizationId)
  }
}

/**
 * Sign in and return the session every later screen uses.
 *
 * @throws SetupPause without a TTY, when the run needs `--email`, `--code`, or `--org`.
 * @throws SetupError when sign-in fails or is cancelled, when the key belongs
 *   to an organization other than `--org`, or when the key in
 *   `PROMPTLESS_CLI_API_SECRET` is rejected or does not fit `--email` or `--org`.
 */
export async function signIn(opts: SignInOptions, deps: SignInDeps = liveSignInDeps(opts)): Promise<Session> {
  step(1, 'Sign in')

  const saved = deps.savedKey()
  if (saved) {
    const me = await whoamiOrNull(deps, saved)
    const mismatch = me === null ? null : savedKeyMismatch(me, opts)
    if (me !== null && mismatch === null) return signedIn(saved, me, opts.org)
    if (deps.savedKeyFromEnvironment()) throw environmentKeyError(me, opts)
    if (mismatch !== null) note(mismatch)
  }

  return opts.browser ? browserSession(opts, deps) : emailCodeSession(opts, deps)
}

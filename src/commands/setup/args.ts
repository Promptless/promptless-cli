import { VERIFICATION_CODE_PATTERN, normalizeEmail } from '../../lib/auth/email-code'
import { PR_LIFECYCLE_EVENTS } from '../../lib/setup-api'
import type { PrLifecycleEvent } from '../../lib/setup-api'
import { SetupError } from './output'

export interface SetupFlags {
  org: string | null
  docsRepo: string | null
  sourceRepos: string[]
  triggerOn: PrLifecycleEvent[]
  /** `--email`, trimmed and lowercased. */
  email: string | null
  /** `--code`: the eight digits from the sign-in email. */
  code: string | null
  orgName: string | null
  /** `--browser`: sign in through the `/cli/auth` page instead of an emailed code. */
  browser: boolean
  openBrowser: boolean
  backfill: boolean
  ycCode: boolean
  applyYC: string | null
  skipYC: boolean
}

/** One flag as given, with `--flag=value` split into name and value. A pause rebuilds the command from these. */
export interface SetupArg {
  name: string
  /** Null for a switch such as `--backfill`. */
  value: string | null
}

export type ParsedArgs = { kind: 'help' } | { kind: 'run'; flags: SetupFlags; args: SetupArg[] }

const REPO_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/
const VALUE_FLAGS = new Set([
  '--apply-yc',
  '--org',
  '--docs-repo',
  '--source-repo',
  '--trigger-on',
  '--email',
  '--code',
  '--org-name',
])
const SWITCHES = new Set(['--yc-code', '--skip-yc', '--browser', '--no-browser', '--backfill'])

function badArguments(message: string): SetupError {
  return new SetupError('bad_arguments', message)
}

function repoValue(flag: string, value: string): string {
  if (!REPO_PATTERN.test(value)) throw badArguments(`${flag} expects owner/repo, got '${value}'`)
  return value
}

function lifecycleEvents(value: string): PrLifecycleEvent[] {
  return value.split(',').map((part) => {
    const event = PR_LIFECYCLE_EVENTS.find((candidate) => candidate === part.trim())
    if (event === undefined) {
      throw badArguments(`--trigger-on expects ${PR_LIFECYCLE_EVENTS.join(', ')}; got '${part.trim()}'`)
    }
    return event
  })
}

function emailValue(value: string): string {
  const email = normalizeEmail(value)
  if (email === null) throw badArguments(`--email expects an email address, got '${value}'`)
  return email
}

// The error leaves out the value, which can be the code with a typo or a space in it.
function codeValue(value: string): string {
  if (!VERIFICATION_CODE_PATTERN.test(value)) throw badArguments('--code expects the eight digits from the email')
  return value
}

/** The runtime's limit on an organization name. */
const MAX_ORG_NAME_LENGTH = 100

function orgNameValue(value: string): string {
  const name = value.trim()
  if (name.length === 0 || name.length > MAX_ORG_NAME_LENGTH) {
    throw badArguments(`--org-name expects 1 to ${MAX_ORG_NAME_LENGTH} characters`)
  }
  return name
}

/**
 * Parse `promptless setup` arguments. Value flags take `--flag value` or
 * `--flag=value`; `--source-repo` and `--trigger-on` repeat, and
 * `--trigger-on` also takes a comma-separated list. `args` keeps every flag
 * in the order given.
 *
 * @throws SetupError with code `bad_arguments` for an unknown flag, a bad
 *   value, `--code` without `--email`, or `--browser` with `--email` or `--code`.
 */
export function parseSetupArgs(argv: string[]): ParsedArgs {
  const flags: SetupFlags = {
    org: null,
    docsRepo: null,
    sourceRepos: [],
    triggerOn: [],
    email: null,
    code: null,
    orgName: null,
    browser: false,
    openBrowser: true,
    backfill: false,
    ycCode: false,
    applyYC: null,
    skipYC: false,
  }
  const args: SetupArg[] = []

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') return { kind: 'help' }
    if (arg.startsWith('--yc-code=')) throw badArguments('--yc-code reads the code from a hidden prompt or stdin.')
    if (SWITCHES.has(arg)) {
      if (arg === '--yc-code') {
        if (argv[i + 1] && !argv[i + 1].startsWith('--') && argv[i + 1] !== '-h') {
          throw badArguments('--yc-code reads the code from a hidden prompt or stdin.')
        }
        flags.ycCode = true
      }
      if (arg === '--skip-yc') flags.skipYC = true
      if (arg === '--browser') flags.browser = true
      if (arg === '--no-browser') flags.openBrowser = false
      if (arg === '--backfill') flags.backfill = true
      args.push({ name: arg, value: null })
      continue
    }

    const eq = arg.indexOf('=')
    const name = eq >= 0 ? arg.slice(0, eq) : arg
    if (!VALUE_FLAGS.has(name)) throw badArguments(`unknown option ${arg}`)
    let value: string
    if (eq >= 0) {
      value = arg.slice(eq + 1)
    } else {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) throw badArguments(`${name} needs a value`)
      value = next
      i++
    }
    if (value.length === 0) throw badArguments(`${name} needs a value`)
    args.push({ name, value })

    switch (name) {
      case '--apply-yc':
        if (!/^[a-zA-Z0-9_-]+:[1-9][0-9]*$/.test(value)) throw badArguments('--apply-yc needs the workspace and company IDs from the review.')
        flags.applyYC = value
        break
      case '--org':
        flags.org = value
        break
      case '--docs-repo':
        flags.docsRepo = repoValue(name, value)
        break
      case '--source-repo':
        flags.sourceRepos.push(repoValue(name, value))
        break
      case '--trigger-on':
        flags.triggerOn.push(...lifecycleEvents(value))
        break
      case '--email':
        flags.email = emailValue(value)
        break
      case '--code':
        flags.code = codeValue(value)
        break
      case '--org-name':
        flags.orgName = orgNameValue(value)
        break
    }
  }

  if (flags.skipYC && (flags.applyYC || flags.ycCode)) throw badArguments('Choose --skip-yc or review the deal.')
  if (flags.code !== null && flags.email === null) throw badArguments('--code needs --email')
  if (flags.browser && (flags.email !== null || flags.code !== null)) {
    throw badArguments('--browser signs in on the web page, so it does not take --email or --code')
  }

  flags.triggerOn = flags.triggerOn.length === 0 ? ['merge'] : [...new Set(flags.triggerOn)]
  return { kind: 'run', flags, args }
}

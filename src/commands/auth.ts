import { API_BASE_URL, ApiError, AuthError, getAccount } from '../lib/api'
import { getApiSecret } from '../lib/config'
import { formatErrorLine } from '../lib/errors'
import type { ErrorLine } from '../lib/errors'

export const HELP = `promptless auth — give other tools a credential for the Promptless API

Tools that work with Promptless, such as promptless-terms, run \`promptless auth token\`
instead of reading your stored API key themselves. Sign in once with \`promptless login\`, and
every such tool uses that sign-in.

usage:
  promptless auth <subcommand> [options]

subcommands:
  token        Print a credential for the Promptless API as JSON

run \`promptless auth <subcommand> --help\` for subcommand-specific options.
`

export const TOKEN_HELP = `promptless auth token — print a credential for the Promptless API as JSON

Prints one JSON object on stdout, for a tool or script to read:

  {"token": "...", "api_base_url": "https://api.gopromptless.ai", "org_id": "org_...", "expires_at": null}

  token          Send it as \`Authorization: Bearer <token>\` to api_base_url.
  api_base_url   The Promptless API to call.
  org_id         The organization the credential belongs to.
  expires_at     When the token stops working, in ISO 8601, or null when it lasts as long
                 as your sign-in. Get a new token when it passes.

The token is your API key: from PROMPTLESS_CLI_API_SECRET when it is set, as in CI, and
otherwise the key \`promptless login\` stored. The command checks it with Promptless before
printing it, so a printed token works. The token appears only on stdout, never in an error.

usage:
  promptless auth token

options:
  -h, --help   Show this help

exit codes:
  0   printed the credential
  1   no credential: a \`promptless-error:\` JSON line on stderr gives the reason in "code":
        not_logged_in   no API key: run \`promptless login\`, or set PROMPTLESS_CLI_API_SECRET
        auth_failed     Promptless doesn't accept the key: it was revoked, or its owner left
                        the organization. Run \`promptless login\` again.
        network_error   Promptless can't be reached. Try again.
        api_error       Promptless answered with another error.
  2   usage error
`

/** The credential `promptless auth token` prints. */
export interface Credential {
  token: string
  api_base_url: string
  org_id: string
  expires_at: string | null
}

export type ParsedAuthArgs =
  | { kind: 'help'; text: string }
  | { kind: 'token' }
  | { kind: 'usage_error'; message: string; help: string }

/** Parse the arguments after `promptless auth`. */
export function parseAuthArgs(argv: string[]): ParsedAuthArgs {
  const subcommand = argv[0]
  if (subcommand === '-h' || subcommand === '--help') return { kind: 'help', text: HELP }
  if (subcommand === undefined) return { kind: 'usage_error', message: 'missing subcommand', help: HELP }
  if (subcommand !== 'token') return { kind: 'usage_error', message: `unknown subcommand '${subcommand}'`, help: HELP }
  for (const arg of argv.slice(1)) {
    if (arg === '-h' || arg === '--help') return { kind: 'help', text: TOKEN_HELP }
    return { kind: 'usage_error', message: `unknown option ${arg}`, help: TOKEN_HELP }
  }
  return { kind: 'token' }
}

export interface CommandOutcome {
  exitCode: 0 | 1
  stdout: string
  stderr: string
}

function failure(line: ErrorLine): CommandOutcome {
  return { exitCode: 1, stdout: '', stderr: `${formatErrorLine(line)}\n` }
}

/**
 * Check the API key with Promptless and render the credential, or the error line that says why there is
 * none. Never throws for API or network failures, and never puts the key in an error.
 */
export async function runToken(
  apiSecret: string | undefined,
  opts: { baseUrl?: string } = {},
): Promise<CommandOutcome> {
  if (!apiSecret) {
    return failure({
      code: 'not_logged_in',
      message: 'No Promptless API key. Run `promptless login`, or set PROMPTLESS_CLI_API_SECRET.',
    })
  }
  const baseUrl = opts.baseUrl ?? API_BASE_URL
  let orgId: string
  try {
    orgId = (await getAccount(apiSecret, { baseUrl })).org_id
  } catch (err) {
    if (err instanceof AuthError) {
      return failure({
        code: 'auth_failed',
        message: 'Promptless did not accept the API key. Run `promptless login` again.',
      })
    }
    if (err instanceof ApiError) {
      return failure({ code: 'api_error', message: `Promptless answered ${err.status} when checking the API key.` })
    }
    return failure({ code: 'network_error', message: `Promptless could not be reached at ${baseUrl}. Try again.` })
  }
  const credential: Credential = { token: apiSecret, api_base_url: baseUrl, org_id: orgId, expires_at: null }
  return { exitCode: 0, stdout: `${JSON.stringify(credential)}\n`, stderr: '' }
}

async function _run(argv: string[]): Promise<never> {
  const parsed = parseAuthArgs(argv)
  if (parsed.kind === 'help') {
    process.stdout.write(parsed.text)
    process.exit(0)
  }
  if (parsed.kind === 'usage_error') {
    process.stderr.write(`${formatErrorLine({ code: 'bad_arguments', message: parsed.message })}\n\n${parsed.help}`)
    process.exit(2)
  }
  const outcome = await runToken(getApiSecret())
  process.stdout.write(outcome.stdout)
  process.stderr.write(outcome.stderr)
  process.exit(outcome.exitCode)
}

export function runAuth(argv: string[]): never {
  void _run(argv).catch(() => {
    process.stderr.write(`${formatErrorLine({ code: 'internal_error', message: 'promptless auth failed unexpectedly.' })}\n`)
    process.exit(1)
  })
  return undefined as never
}

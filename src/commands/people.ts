import {
  ApiError,
  AuthError,
  PEOPLE_SYSTEMS,
  findPeople,
  parseErrorBody,
} from '../lib/api'
import type { FindPeopleOptions, PeopleSystem, Person } from '../lib/api'
import { getApiSecret } from '../lib/config'

export const HELP = `promptless people — look people up in your Promptless people directory

The directory links each person's accounts across Slack, Jira, GitHub, GitLab,
email, Linear, and the Promptless dashboard, so scripts and coding agents can
use it to resolve who someone is.

usage:
  promptless people <subcommand> [options]

subcommands:
  find         Find who has an account in one system

run \`promptless people <subcommand> --help\` for subcommand-specific options.
`

export const FIND_HELP = `promptless people find — find who has an account in one system

usage:
  promptless people find --system <system> --id <account> [--json]

options:
  --system <system>  The system the account belongs to: ${PEOPLE_SYSTEMS.join(', ')}
  --id <account>     The account to look up, for example:
                       slack      a member id like U0123ABCD, or a <@U0123ABCD> mention
                       jira       an Atlassian account id
                       github     a GitHub login
                       gitlab     a GitLab username
                       email      an email address
                       dashboard  a Promptless dashboard user id like user_2abc...
                       linear     a Linear user id
                       name       a full name, like "Ada Lovelace"
  --json             Output the response as JSON: {"matches": [person, ...]}
  -h, --help         Show this help

exit codes:
  0   at least one person has the account
  1   nobody has the account, or the lookup failed
  2   usage error
`

export interface FindArgs {
  system: PeopleSystem
  id: string
  json: boolean
}

export type ParsedPeopleArgs =
  | { kind: 'help'; text: string }
  | { kind: 'find'; args: FindArgs }
  | { kind: 'usage_error'; message: string; help: string }

function isPeopleSystem(value: string): value is PeopleSystem {
  return (PEOPLE_SYSTEMS as readonly string[]).includes(value)
}

function parseFindArgs(argv: string[]): ParsedPeopleArgs {
  const usageError = (message: string): ParsedPeopleArgs => ({ kind: 'usage_error', message, help: FIND_HELP })
  let system: string | undefined
  let id: string | undefined
  let json = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') return { kind: 'help', text: FIND_HELP }
    if (arg === '--json') {
      json = true
    } else if (arg === '--system' || arg.startsWith('--system=')) {
      system = arg === '--system' ? argv[++i] : arg.slice('--system='.length)
      if (system === undefined) return usageError('--system expects a value')
    } else if (arg === '--id' || arg.startsWith('--id=')) {
      id = arg === '--id' ? argv[++i] : arg.slice('--id='.length)
      if (id === undefined) return usageError('--id expects a value')
    } else {
      return usageError(`unknown option ${arg}`)
    }
  }

  if (system === undefined) return usageError('--system is required')
  if (!isPeopleSystem(system)) {
    return usageError(`--system expects one of: ${PEOPLE_SYSTEMS.join(', ')}`)
  }
  if (id === undefined) return usageError('--id is required')
  if (id.trim().length === 0) return usageError('--id must not be empty')
  return { kind: 'find', args: { system, id, json } }
}

/** Parse the arguments after `promptless people`. */
export function parsePeopleArgs(argv: string[]): ParsedPeopleArgs {
  const subcommand = argv[0]
  if (subcommand === '-h' || subcommand === '--help') return { kind: 'help', text: HELP }
  if (subcommand === undefined) return { kind: 'usage_error', message: 'missing subcommand', help: HELP }
  if (subcommand === 'find') return parseFindArgs(argv.slice(1))
  return { kind: 'usage_error', message: `unknown subcommand '${subcommand}'`, help: HELP }
}

function formatAccountState(confirmed: boolean, active: boolean): string {
  const states = [confirmed ? null : 'unconfirmed', active ? null : 'inactive'].filter((s) => s !== null)
  return states.length > 0 ? ` [${states.join(', ')}]` : ''
}

/**
 * Format people for a terminal: the display name and person id, then one line per linked
 * account with its system, id, how the system shows it, and whether it is unconfirmed or inactive.
 */
export function formatPeople(people: Person[]): string {
  const width = Math.max(0, ...people.flatMap((p) => p.accounts.map((a) => a.system.length)))
  return people
    .map((person) => {
      const lines = [`${person.display_name} (${person.person_id})`]
      for (const account of person.accounts) {
        const shownAs = account.shown_as !== null && account.shown_as !== account.id ? ` (${account.shown_as})` : ''
        const state = formatAccountState(account.confirmed, account.active)
        lines.push(`  ${account.system.padEnd(width)}  ${account.id}${shownAs}${state}`)
      }
      if (person.accounts.length === 0) lines.push('  no linked accounts')
      return lines.join('\n') + '\n'
    })
    .join('\n')
}

export interface CommandOutcome {
  exitCode: 0 | 1
  stdout: string
  stderr: string
}

const FIND_PREFIX = 'promptless people find'

function failure(message: string): CommandOutcome {
  return { exitCode: 1, stdout: '', stderr: `${FIND_PREFIX}: ${message}\n` }
}

/** Look the account up and render the result. Never throws for API or network failures. */
export async function runFind(
  args: FindArgs,
  apiSecret: string | undefined,
  opts: FindPeopleOptions = {},
): Promise<CommandOutcome> {
  if (!apiSecret) return failure('not logged in. Run `promptless login`.')

  let matches: Person[]
  try {
    matches = (await findPeople(apiSecret, args.system, args.id, opts)).matches
  } catch (err) {
    if (err instanceof AuthError) return failure(err.message)
    if (err instanceof ApiError && err.status === 422) {
      return failure(parseErrorBody(err.body).message ?? err.message)
    }
    return failure(err instanceof Error ? err.message : String(err))
  }

  const exitCode = matches.length > 0 ? 0 : 1
  if (args.json) {
    return { exitCode, stdout: JSON.stringify({ matches }, null, 2) + '\n', stderr: '' }
  }
  if (matches.length === 0) {
    return {
      exitCode,
      stdout: '',
      stderr: `No one in the Promptless people directory has ${args.system} account ${args.id}.\n`,
    }
  }
  return { exitCode, stdout: formatPeople(matches), stderr: '' }
}

async function _run(argv: string[]): Promise<never> {
  const parsed = parsePeopleArgs(argv)
  if (parsed.kind === 'help') {
    process.stdout.write(parsed.text)
    process.exit(0)
  }
  if (parsed.kind === 'usage_error') {
    process.stderr.write(`promptless people: ${parsed.message}\n\n${parsed.help}`)
    process.exit(2)
  }

  const outcome = await runFind(parsed.args, getApiSecret())
  process.stdout.write(outcome.stdout)
  process.stderr.write(outcome.stderr)
  process.exit(outcome.exitCode)
}

export function runPeople(argv: string[]): never {
  void _run(argv).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err)
    process.stderr.write(`promptless people: ${msg}\n`)
    process.exit(1)
  })
  return undefined as never
}

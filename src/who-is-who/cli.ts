// The who-is-who command line: what each subcommand asks the Promptless API, and what it prints.
// main.ts gets the credential and runs the request. scripts/export-reference.ts publishes the help
// as the who-is-who reference on promptless.ai, so each text reads on its own.

export const WHO_IS_WHO_SUMMARY = "Look people up in your Promptless people directory, and correct it"

const SYSTEMS = ['slack', 'jira', 'github', 'gitlab', 'email', 'dashboard', 'linear', 'name'] as const

const CITED = `  --evidence-url <url>  A link to what shows the change is right, such as the message where
                        someone says the account is theirs. Whoever reviews the change opens it.
  --reason <text>       One or two sentences on why the evidence settles it. A similar name alone
                        settles nothing.`

const APPLIES = `The change applies at once. Nobody approves it first. It is logged with your evidence and
reason, and the answer names the change, which \`who-is-who undo\` reverses.`

const FAILURES = `exit codes:
  0   done
  1   failed: a \`promptless-error:\` JSON line on stderr gives the reason in "code", such as
        promptless_cli_missing   the promptless CLI isn't on PATH: run \`npm install -g @promptless/cli\`
        not_logged_in            run \`promptless login\`, or set PROMPTLESS_CLI_API_SECRET
        auth_failed              Promptless doesn't accept your API key: run \`promptless login\` again
        network_error            Promptless can't be reached
      or the error the Promptless API answered with: not_found, invalid, conflict, or forbidden
  2   usage error`

interface Flag {
  name: string
  required?: boolean
  boolean?: boolean
}

interface Subcommand {
  name: string
  summary: string
  help: string
  flags: Flag[]
  request: (flags: Record<string, string | boolean>) => ApiRequest
}

/** One call to the Promptless API, under `/v1`. */
export interface ApiRequest {
  method: 'GET' | 'POST'
  path: string
  body?: Record<string, string>
}

function query(params: Record<string, string | boolean | undefined>): string {
  const kept = Object.entries(params).filter(([, value]) => value !== undefined && value !== false)
  if (kept.length === 0) return ''
  return `?${new URLSearchParams(kept.map(([key, value]): [string, string] => [key, String(value)])).toString()}`
}

function text(flags: Record<string, string | boolean>, name: string): string {
  return String(flags[name])
}

function cited(flags: Record<string, string | boolean>): Record<string, string> {
  return { evidence_url: text(flags, 'evidence-url'), reason: text(flags, 'reason') }
}

const EVIDENCE: Flag[] = [
  { name: 'evidence-url', required: true },
  { name: 'reason', required: true },
]

function help(usage: string, about: string, options: string): string {
  return `who-is-who ${usage.split(' ')[0]} — ${about}\n\nusage:\n  who-is-who ${usage}\n\noptions:\n${options}\n  -h, --help            Show this help\n\n${FAILURES}\n`
}

/** What `find` and `get` answer with beyond the accounts themselves. */
const LOOKED_UP_FIELDS = `

\`dashboard_role\` is the person's current role in the organization's Promptless dashboard
(\`admin\`, \`editor\`, \`member\`, or \`collaborator\`; the highest when they have several accounts),
read live from their verified dashboard accounts. It is null when they have no verified dashboard
account that is a member, or when an agent or an organization API key merged records into them,
since such a merge may join someone else's account. It is \`unknown\` when the roles couldn't be
read: try again in a few minutes. It never comes from a name or title. Each account's
\`link_status\` is \`verified\` when a person, a sign-in, or an exact match such as the same email
made the link, and \`inferred\` when software or an agent guessed it. \`active\` is false for a
dashboard account whose user left the organization, and for a Slack account that is deactivated,
a bot, or missing from the workspace's member list, such as a Slack Connect guest's.`

export const WHO_IS_WHO_SUBCOMMANDS: Subcommand[] = [
  {
    name: 'find',
    summary: 'Find the person behind an account in one system',
    help: help(
      'find --system <system> --id <account>',
      `find the person behind an account in one system

Answers with every person who holds the account, each with their \`person\` handle and every other
account the people directory links to them. A login or a name can match several people. Changes
nothing.${LOOKED_UP_FIELDS}`,
      `  --system <system>     The system the account is in: ${SYSTEMS.join(', ')}
  --id <account>        The account: a Slack member id such as U0123ABCD, a Jira account id, a
                        GitHub or GitLab login, an email address, a dashboard user id, a Linear
                        user id, or, with --system name, a full name`,
    ),
    flags: [
      { name: 'system', required: true },
      { name: 'id', required: true },
    ],
    request: (flags) => ({ method: 'GET', path: `/people/find${query({ system: text(flags, 'system'), id: text(flags, 'id') })}` }),
  },
  {
    name: 'get',
    summary: 'Show the person a handle names',
    help: help(
      'get --person <handle>',
      `show the person a handle names

Shows every account the people directory links to the person, and the records merged into them.
Changes nothing.${LOOKED_UP_FIELDS}`,
      '  --person <handle>     The person\'s handle, `person-` and six words',
    ),
    flags: [{ name: 'person', required: true }],
    request: (flags) => ({ method: 'GET', path: `/people/${encodeURIComponent(text(flags, 'person'))}` }),
  },
  {
    name: 'duplicates',
    summary: 'List people who may be one human',
    help: help(
      'duplicates [--person <handle>]',
      `list people who may be one human

Lists pairs, strongest lead first, with what matched them and how far to trust it. A lead is
something to research, not a finding. Changes nothing.`,
      '  --person <handle>     Only the possible duplicates of this person',
    ),
    flags: [{ name: 'person' }],
    request: (flags) => ({ method: 'GET', path: `/people-duplicates${query({ person: flags.person })}` }),
  },
  {
    name: 'log',
    summary: 'List logged directory changes, newest first',
    help: help(
      'log [--this-session] [--person <handle>] [--limit <n>]',
      `list logged directory changes, newest first

Shows who or what made each change, its evidence and reason, and whether it is undone. Changes
nothing.`,
      `  --this-session        Only the changes you made or undid: this agent session's in a Promptless
                        session, and otherwise your API key's
  --person <handle>     Only changes naming this person
  --limit <n>           The most changes to list, 1 to 500. Default 50`,
    ),
    flags: [{ name: 'this-session', boolean: true }, { name: 'person' }, { name: 'limit' }],
    request: (flags) => ({
      method: 'GET',
      path: `/people-changes${query({ own: flags['this-session'], person: flags.person, limit: flags.limit })}`,
    }),
  },
  {
    name: 'link',
    summary: 'Link an account to a person',
    help: help(
      'link --person <handle> --system <system> --id <account> --evidence-url <url> --reason <text>',
      `link an account to a person

Link an account when what you read shows it is theirs. An account another person holds is left
with them, and the answer's \`outcome\` and \`meaning\` say so. ${APPLIES}`,
      `  --person <handle>     The person the account belongs to
  --system <system>     The system the account is in: slack, jira, github, email, or dashboard
  --id <account>        The account in that system
${CITED}`,
    ),
    flags: [{ name: 'person', required: true }, { name: 'system', required: true }, { name: 'id', required: true }, ...EVIDENCE],
    request: (flags) => ({
      method: 'POST',
      path: '/people-changes/link',
      body: { person: text(flags, 'person'), system: text(flags, 'system'), id: text(flags, 'id'), ...cited(flags) },
    }),
  },
  {
    name: 'unlink',
    summary: "Remove an account from a person who doesn't hold it",
    help: help(
      'unlink --person <handle> --system <system> --id <account> --evidence-url <url> --reason <text>',
      `remove an account from a person who doesn't hold it

Promptless's own matching won't link the account to them again. ${APPLIES}`,
      `  --person <handle>     The person who holds the account now
  --system <system>     The system the account is in
  --id <account>        The account in that system
${CITED}`,
    ),
    flags: [{ name: 'person', required: true }, { name: 'system', required: true }, { name: 'id', required: true }, ...EVIDENCE],
    request: (flags) => ({
      method: 'POST',
      path: '/people-changes/unlink',
      body: { person: text(flags, 'person'), system: text(flags, 'system'), id: text(flags, 'id'), ...cited(flags) },
    }),
  },
  {
    name: 'merge',
    summary: 'Merge two records of one human',
    help: help(
      'merge --person <handle> --into <handle> --evidence-url <url> --reason <text>',
      `merge two records of one human

--person is absorbed into --into, which keeps its name and takes every account and assignment.
Two people someone marked as different are merged only with an organization admin's own API key.
${APPLIES}`,
      `  --person <handle>     The person merged in, whose record is absorbed
  --into <handle>       The person kept
${CITED}`,
    ),
    flags: [{ name: 'person', required: true }, { name: 'into', required: true }, ...EVIDENCE],
    request: (flags) => ({
      method: 'POST',
      path: '/people-changes/merge',
      body: { person: text(flags, 'person'), into: text(flags, 'into'), ...cited(flags) },
    }),
  },
  {
    name: 'split',
    summary: 'Separate a merged record from the person it was merged into',
    help: help(
      'split --record <handle> --evidence-url <url> --reason <text>',
      `separate a merged record from the person it was merged into

The record comes back with its own accounts, and the two are marked as different people.
${APPLIES}`,
      `  --record <handle>     The merged record, one of the \`merged_records\` that \`get\` shows
${CITED}`,
    ),
    flags: [{ name: 'record', required: true }, ...EVIDENCE],
    request: (flags) => ({ method: 'POST', path: '/people-changes/split', body: { record: text(flags, 'record'), ...cited(flags) } }),
  },
  {
    name: 'not-same',
    summary: 'Mark two people as different humans',
    help: help(
      'not-same --person <handle> --other <handle> --evidence-url <url> --reason <text>',
      `mark two people as different humans

They stop being listed as duplicates, and Promptless's own matching never merges them.
${APPLIES}`,
      `  --person <handle>     One person
  --other <handle>      The other person
${CITED}`,
    ),
    flags: [{ name: 'person', required: true }, { name: 'other', required: true }, ...EVIDENCE],
    request: (flags) => ({
      method: 'POST',
      path: '/people-changes/not-same',
      body: { person: text(flags, 'person'), other: text(flags, 'other'), ...cited(flags) },
    }),
  },
  {
    name: 'undo',
    summary: 'Reverse a logged change',
    help: help(
      'undo --change <handle>',
      `reverse a logged change

Reverses a change an agent, an organization-level API key, or Promptless's own matching made. A
change a person made in the dashboard is theirs to reverse, or an organization admin's with their
own API key. Refused, with the reason, when a later change made the undo unsafe.`,
      '  --change <handle>     The change\'s handle, `change-` and six words, as a change or `log` shows it',
    ),
    flags: [{ name: 'change', required: true }],
    request: (flags) => ({ method: 'POST', path: `/people-changes/${encodeURIComponent(text(flags, 'change'))}/undo` }),
  },
  {
    name: 'redo',
    summary: 'Apply again a change you undid',
    help: help(
      'redo --change <handle>',
      `apply again a change you undid

Refused, with the reason, when someone else undid the change or a later change made the redo
unsafe. An organization admin's own API key redoes any change.`,
      '  --change <handle>     The change\'s handle, `change-` and six words',
    ),
    flags: [{ name: 'change', required: true }],
    request: (flags) => ({ method: 'POST', path: `/people-changes/${encodeURIComponent(text(flags, 'change'))}/redo` }),
  },
]

export const WHO_IS_WHO_HELP = `who-is-who — look people up in your Promptless people directory, and correct it

The people directory links each person's accounts across Slack, Jira, GitHub, GitLab, email,
Linear, and the Promptless dashboard. It decides who a Slack mention reaches and who a
documentation suggestion is assigned to. who-is-who finds the person behind an account, lists
people who may be one human, and links, merges, and separates them.

A change applies at once. Nobody approves it first. Every change is logged with the evidence and
reason you give, and \`undo\` reverses one. An organization-level API key and a Promptless agent
session leave a person's decisions in the dashboard alone. An organization admin's own API key
acts as that admin does on the dashboard's People page. Any other person's API key reads the
directory and changes nothing.

who-is-who gets its credential from \`promptless auth token\`, so sign in once with
\`promptless login\`, or set PROMPTLESS_CLI_API_SECRET in CI. Promptless's own agents run this
same program in their sessions.

usage:
  who-is-who <subcommand> [options]

subcommands:
${WHO_IS_WHO_SUBCOMMANDS.map((each) => `  ${each.name.padEnd(12)}${each.summary}`).join('\n')}

output:
  JSON on stdout. People and changes are named by handle: \`person-\` or \`change-\` and six words.

run \`who-is-who <subcommand> --help\` for subcommand-specific options.

${FAILURES}
`

export type Parsed =
  | { kind: 'help'; text: string }
  | { kind: 'usage_error'; message: string; help: string }
  | { kind: 'request'; subcommand: string; request: ApiRequest }

/** Parse the arguments after `who-is-who`. A flag takes its value as `--flag value` or `--flag=value`. */
export function parseArgs(argv: string[]): Parsed {
  const [name, ...rest] = argv
  if (name === undefined) return { kind: 'usage_error', message: 'missing subcommand', help: WHO_IS_WHO_HELP }
  if (name === '-h' || name === '--help') return { kind: 'help', text: WHO_IS_WHO_HELP }
  const subcommand = WHO_IS_WHO_SUBCOMMANDS.find((each) => each.name === name)
  if (subcommand === undefined) {
    return { kind: 'usage_error', message: `unknown subcommand '${name}'`, help: WHO_IS_WHO_HELP }
  }
  const usageError = (message: string): Parsed => ({ kind: 'usage_error', message, help: subcommand.help })
  const flags: Record<string, string | boolean> = {}
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (arg === '-h' || arg === '--help') return { kind: 'help', text: subcommand.help }
    if (!arg.startsWith('--')) return usageError(`unexpected argument ${arg}`)
    const equals = arg.indexOf('=')
    const flagName = arg.slice(2, equals === -1 ? undefined : equals)
    const flag = subcommand.flags.find((each) => each.name === flagName)
    if (flag === undefined) return usageError(`unknown option --${flagName}`)
    if (flag.boolean) {
      if (equals !== -1) return usageError(`--${flagName} takes no value`)
      flags[flagName] = true
      continue
    }
    const value = equals === -1 ? rest[++i] : arg.slice(equals + 1)
    if (value === undefined) return usageError(`--${flagName} expects a value`)
    if (value.trim().length === 0) return usageError(`--${flagName} must not be empty`)
    flags[flagName] = value
  }
  const missing = subcommand.flags.find((flag) => flag.required && flags[flag.name] === undefined)
  if (missing !== undefined) return usageError(`--${missing.name} is required`)
  if (flags.limit !== undefined && !/^[1-9][0-9]*$/.test(String(flags.limit))) {
    return usageError('--limit expects a whole number from 1 to 500')
  }
  return { kind: 'request', subcommand: name, request: subcommand.request(flags) }
}

/**
 * What a subcommand prints for the API's answer. `find` leaves out each match's `person_id` and each
 * account's `confirmed`: every who-is-who command names a person by handle and a link by its
 * `link_status`, and those two fields are for `promptless people find`.
 */
export function shape(subcommand: string, body: unknown): unknown {
  if (subcommand !== 'find' || typeof body !== 'object' || body === null) return body
  const answer = body as { matches?: Record<string, unknown>[] }
  if (!Array.isArray(answer.matches)) return body
  return {
    ...answer,
    matches: answer.matches.map(({ person_id: _personId, ...person }) =>
      Array.isArray(person.accounts)
        ? { ...person, accounts: person.accounts.map(({ confirmed: _confirmed, ...account }) => account) }
        : person,
    ),
  }
}

/** The error a response answers with: its code and message. */
export function failure(status: number, body: unknown): { code: string; message: string } {
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  if (status === 401) {
    return { code: 'auth_failed', message: "Promptless doesn't accept your API key. Run `promptless login` again." }
  }
  const detail = record.detail
  if (Array.isArray(detail) && detail.length > 0) {
    const messages = detail.map((item: { msg?: unknown }) => String(item.msg ?? '')).filter((each) => each.length > 0)
    return { code: 'invalid', message: messages.join(' ') || `Promptless answered ${status}.` }
  }
  const code = typeof record.error === 'string' && /^[a-z][a-z0-9_]*$/.test(record.error) ? record.error : 'api_error'
  const message = typeof record.message === 'string' ? record.message : `Promptless answered ${status}.`
  return { code, message }
}

/**
 * What a response means: its JSON body when Promptless answered 2xx with JSON, and otherwise the error
 * to report. A 2xx answer that is not JSON is an error, so that a proxy's HTML page never reads as a
 * change that was made.
 */
export function parseAnswer(status: number, text: string): { body: unknown } | { code: string; message: string } {
  let body: unknown
  let isJson = true
  try {
    body = JSON.parse(text)
  } catch {
    body = null
    isJson = false
  }
  if (status < 200 || status >= 300) return failure(status, body)
  if (!isJson) {
    return {
      code: 'api_error',
      message: `Promptless answered ${status} with a body that is not JSON, so the result is unknown. Check \`who-is-who log\` before you run a change again.`,
    }
  }
  return { body }
}

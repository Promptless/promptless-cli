#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const usage = {
  list: '--channel-id ID [--limit N]',
  get: '--draft-id UUID',
  suggest: '--channel-id ID --kind roundup|request_reply --window-start ISO --window-end ISO [--thread-ts TS] (--message TEXT | --message-file PATH) [--images JSON]',
  update: '--draft-id UUID --version N (--message TEXT | --message-file PATH) [--images JSON]',
  'releases list': '[--window-start ISO --window-end ISO]',
  'releases append': '--schema | --input-json @FILE|-',
}
type Command = keyof typeof usage
const descriptions: Record<Command, string> = {
  list: 'Read recent messages for an enrolled channel across all statuses. Limit is 1 to 20, default 5.',
  get: 'Read the current version, review status and reviewer note for a draft.',
  suggest: 'Propose a draft for internal review. Include timezones in both timestamps. Only request_reply requires and accepts --thread-ts. Repeating a window returns the existing draft.',
  update: 'Replace a reviewable version and post the revision in the internal review thread. Omit --images to keep images, or pass [] to clear them.',
  'releases list': 'Read deployment coverage. Supply both timestamps with timezones to include changes, excluding the end time.',
  'releases append': 'Read the batch schema or append a deployment and its changes from @FILE or stdin (-). Exclude customer information.',
}
const text = { type: 'string' } as const
const windowFlags = { 'window-start': text, 'window-end': text }
const message = { message: text, 'message-file': text, images: text }
const options = {
  list: { 'channel-id': text, limit: text },
  get: { 'draft-id': text },
  suggest: { ...message, ...windowFlags, 'channel-id': text, kind: text, 'thread-ts': text },
  update: { ...message, 'draft-id': text, version: text },
  'releases list': windowFlags,
  'releases append': { schema: { type: 'boolean' }, 'input-json': text },
} as const

class UsageError extends Error {}

function commandName(name: string): name is Command {
  return Object.hasOwn(usage, name)
}

function read(path: string): string {
  return readFileSync(path === '-' ? 0 : path, 'utf8')
}

function json(value: string, flag: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    throw new UsageError(`Invalid JSON for ${flag}.`)
  }
}

function request(command: Command, args: string[], url: URL): RequestInit {
  const flags: Record<string, { type: 'string' | 'boolean' }> = options[command]
  const { values, tokens } = parseArgs({ args, options: flags, tokens: true })
  const seen = new Set<string>()
  for (const token of tokens) {
    if (token.kind !== 'option') continue
    if (seen.has(token.name)) throw new UsageError(`Repeated --${token.name}.`)
    seen.add(token.name)
  }
  function required(name: string): string {
    const value = values[name]
    if (typeof value !== 'string' || !value.trim()) throw new UsageError(`Provide --${name}.`)
    return value
  }
  url.pathname = command.startsWith('releases ') ? '/v1/release-log' : '/v1/release-drafts'
  if (command === 'releases append') {
    if (values.schema) {
      if (values['input-json'] !== undefined) throw new UsageError('Use --schema alone.')
      url.pathname += '/schema'
      return { method: 'GET' }
    }
    const source = required('input-json')
    if (source !== '-' && !/^@.+/.test(source)) throw new UsageError('Use --input-json @FILE or --input-json -.')
    const body = read(source === '-' ? '-' : source.slice(1))
    const batch = json(body, '--input-json')
    if (!batch || typeof batch !== 'object' || Array.isArray(batch)) throw new UsageError('Expected a deployment batch object.')
    return { method: 'POST', body }
  }
  if (command === 'releases list') {
    if (values['window-start'] !== undefined || values['window-end'] !== undefined) {
      url.searchParams.set('window_start', required('window-start'))
      url.searchParams.set('window_end', required('window-end'))
    }
    return { method: 'GET' }
  }
  if (command === 'list') {
    url.searchParams.set('channel_id', required('channel-id'))
    if (values.limit !== undefined) url.searchParams.set('limit', required('limit'))
    return { method: 'GET' }
  }
  if (command === 'get' || command === 'update') {
    const id = required('draft-id')
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) throw new UsageError('Invalid --draft-id UUID.')
    url.pathname += '/' + id
    if (command === 'get') return { method: 'GET' }
  }
  if ((values.message === undefined) === (values['message-file'] === undefined)) {
    throw new UsageError('Provide exactly one of --message or --message-file.')
  }
  const body: Record<string, unknown> = {}
  if (command === 'suggest') {
    body.channel_id = required('channel-id')
    body.kind = required('kind')
    body.window_start = required('window-start')
    body.window_end = required('window-end')
    body.thread_ts = values['thread-ts']
  } else {
    const version = required('version')
    if (!/^[1-9]\d*$/.test(version) || !Number.isSafeInteger(Number(version))) throw new UsageError('Invalid --version.')
    body.version = Number(version)
  }
  if (values.images !== undefined) body.images = json(required('images'), '--images')
  body.message = values.message ?? read(required('message-file'))
  return { method: command === 'suggest' ? 'POST' : 'PATCH', body: JSON.stringify(body) }
}

async function main([group, ...args]: string[]) {
  const help = (arg?: string) => !arg || arg === '--help' || arg === '-h'
  if (help(group) || (group === 'releases' && help(args[0]))) {
    console.log('Manage the shared release log and draft customer messages for review in a release writer session.')
    for (const [name, flags] of Object.entries(usage)) {
      if (group !== 'releases' || name.startsWith('releases ')) console.log('promptless-comms', name, flags)
    }
    return
  }
  const command = group === 'releases' ? group + ' ' + args.shift() : group
  if (!commandName(command)) throw new UsageError('Unknown command. Run promptless-comms --help.')
  if (args.length === 1 && help(args[0])) {
    console.log('promptless-comms', command, usage[command])
    console.log(descriptions[command])
    if (command === 'suggest' || command === 'update') {
      console.log('Messages can contain up to 2,500 characters. Use --message-file - for stdin. Supply --images as a JSON array of {url, alt_text} objects.')
    }
    return
  }
  const { PROMPTLESS_AGENT_CONTROL_URL: base, PROMPTLESS_AGENT_CONTROL_TOKEN: token } = process.env
  if (!base || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || !token) throw new Error('Run inside a managed release writer session.')
  const url = new URL(base)
  const init = request(command, args, url)
  const headers = new Headers({ Authorization: 'Bearer ' + token })
  if (init.body) headers.set('Content-Type', 'application/json')
  const warning = init.method === 'GET' ? '' : ' The write may have succeeded. Read the current state before retrying.'
  let response: Response
  let result: unknown
  try {
    response = await fetch(url, { ...init, headers, redirect: 'error', signal: AbortSignal.timeout(60_000) })
  } catch {
    throw new Error('Could not reach the session.' + warning)
  }
  try {
    result = await response.json()
  } catch {
    throw new Error(`HTTP ${response.status} from the session without a JSON response.` + warning)
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${JSON.stringify(result)}` + (response.status >= 500 ? warning : ''))
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Unexpected session response.' + warning)
  console.log(JSON.stringify(result, null, 2))
}

main(process.argv.slice(2)).catch(error => {
  const usage = error instanceof UsageError || error.code?.startsWith('ERR_PARSE_ARGS')
  console.error('promptless-error:', JSON.stringify({ code: usage ? 'usage' : 'comms_failed', message: error.message }))
  process.exitCode = usage ? 2 : 1
})

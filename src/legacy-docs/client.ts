import { existsSync, readFileSync } from 'node:fs'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { resolve } from 'node:path'
import { text } from 'node:stream/consumers'
import { parseArgs, type ParseArgsConfig } from 'node:util'
import { helpFor } from './help'

type Command = {
  required?: string[]
  optional?: string[]
  suggestionTarget?: boolean
}

export type Commands = Record<string, Command>

type Client = {
  name: string
  route: string
  commands: Commands
}

// Flags are a static contract so help and validation work offline. The session's
// --schema describes server-side constraints and fields available via --input-json.
const booleans = new Set(['create_pr', 'customer_requested', 'hold_auto_merge', 'draft', 'resolved',
  'reply_broadcast', 'start_new_thread', 'include_suggestion_card'])
const arrays = new Set(['labels', 'assignees', 'trigger_handles', 'cross_link', 'add_citations',
  'remove_citations', 'fulfill_trigger_handles', 'mention_user_ids', 'buttons'])
const structured = new Set(['new_thread_anchor', 'suggestions', 'superseded_by'])
const files = new Set(['body', 'description', 'reason', 'claim', 'lead', 'message', 'resolution', 'no_reply_reason'])

function read(path: string) {
  return readFileSync(path === '-' ? 0 : path, 'utf8')
}

function inputs(client: Client, path: string, args: string[]) {
  const { required = [], optional = [], suggestionTarget } = client.commands[path]
  const options: NonNullable<ParseArgsConfig['options']> = {
    'input-json': { type: 'string' }, text: { type: 'boolean' },
  }
  const fields = new Map<string, string>()
  const help = [
    `${client.name} ${path.replaceAll('/', ' ')} [options]`,
    helpFor(client.name, path),
    '--input-json @FILE|-   Read a JSON object using --schema field names',
    '--text   Render as text',
    '--schema   Show this session’s input fields, descriptions and validation rules',
  ]
  if (suggestionTarget) {
    help.push('Use --suggestion-id ID or both --repo OWNER/NAME and --branch NAME.')
  }
  if (path === 'comments/post') {
    help.push('Reply with --thread-id or start a thread with --new-thread-anchor.',
      'Use --fulfill-trigger-handles in Docs and --mention-user-ids in teammate sessions.')
  }
  for (const key of [...required, ...optional]) {
    const flag = key.replaceAll('_', '-')
    const names = [flag]
    if (path === 'get' && key === 'suggestion_id') names.push('id')
    if (booleans.has(key)) names.push('no-' + flag)
    if (files.has(key)) names.push(flag + '-file')
    for (const name of names) {
      fields.set(name, key)
      options[name] = { type: booleans.has(key) ? 'boolean' : 'string', multiple: arrays.has(key) }
    }
    const value = booleans.has(key) ? '' : structured.has(key) ? ' JSON' : ' ' + key.toUpperCase()
    const flags = names.map(name => '--' + name + (name.endsWith('-file') ? ' FILE|-' : value))
    help.push([flags.join(', '), required.includes(key) && '(required)',
      arrays.has(key) && '(repeatable)'].filter(Boolean).join(' '))
  }
  if (args.includes('--help') || args.includes('-h')) {
    console.log(help.join('\n'))
    return
  }
  // Strict parseArgs rejects separate values starting with a dash. Bind Markdown
  // bullets, diff headers and negative numbers inline, leaving flags to strict validation.
  const normalized: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    const next = args[i + 1]
    if (arg.startsWith('--') && options[arg.slice(2)]?.type === 'string'
        && next?.startsWith('-') && !/^--[\w-]+=/.test(next) && (/\s/.test(next) || /^-\d/.test(next))) {
      normalized.push(arg + '=' + next)
      i++
    } else normalized.push(arg)
  }
  const { tokens } = parseArgs({ args: normalized, options, tokens: true })
  let body: Record<string, unknown> = Object.create(null)
  let text = false
  let stdin = false
  let raw = false
  for (const token of tokens) {
    if (token.kind !== 'option') throw new Error('Unexpected argument')
    const { name, value } = token
    if (name === 'text') { text = true; continue }
    if (raw || (name === 'input-json' && Object.keys(body).length)) throw new Error('Use --input-json alone or with --text')
    if (name === 'input-json') {
      if (!value || (value !== '-' && !value.startsWith('@'))) throw new Error('Expected --input-json @FILE or -')
      body = JSON.parse(read(value === '-' ? '-' : value.slice(1)))
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Expected a JSON object')
      raw = true
      continue
    }
    const key = fields.get(name)!
    if (arrays.has(key)) {
      const values = (body[key] ??= []) as string[]
      values.push(value!)
      continue
    }
    if (Object.hasOwn(body, key)) throw new Error(`Supplied ${key} more than once`)
    if (name.endsWith('-file')) {
      if (value === '-' && stdin) throw new Error('Only one input can read stdin')
      stdin ||= value === '-'
      body[key] = read(value!)
    } else if (booleans.has(key)) body[key] = !name.startsWith('no-')
    else body[key] = structured.has(key) ? JSON.parse(value!) : value
  }
  for (const key of required) {
    if (!raw && !Object.hasOwn(body, key)) throw new Error(`Missing required --${key.replaceAll('_', '-')}`)
  }
  if (suggestionTarget) {
    const repo = body.repo ?? body.docs_repo_full_name
    const branch = body.branch ?? body.branch_name
    if (body.suggestion_id ? repo !== undefined || branch !== undefined : !repo || !branch) {
      throw new Error('Pass either --suggestion-id or both --repo and --branch.')
    }
  }
  for (const key of ['body_file_path', 'file_path']) {
    const file = body[key]
    if (typeof file === 'string' && !file.startsWith('$') && existsSync(file)) body[key] = resolve(file)
  }
  return { body, text }
}

class Refused extends Error {}

function session(client: Client) {
  const baseUrl = process.env.PROMPTLESS_AGENT_CONTROL_URL
  if (!baseUrl) throw new Error(`Run ${client.name} in a managed agent session.`)
  const url = new URL(baseUrl)
  const token = process.env.PROMPTLESS_AGENT_CONTROL_TOKEN
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash || !token) throw new Error('Expected a local managed agent session')
  const timeout = Number(process.env.PROMPTLESS_AGENT_CONTROL_TIMEOUT_SECONDS ?? 1800) * 1000
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2147483647) throw new Error('Invalid session timeout')
  const base = url.href.replace(/\/$/, '') + '/v1/' + client.route
  return async (suffix = '', body?: Record<string, unknown>) => {
    // A command can wait for a slot before it starts. Use the session deadline
    // throughout the request, without fetch's independent five-minute header limit.
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = httpRequest(base + suffix, {
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        method: body ? 'POST' : 'GET',
        signal: AbortSignal.timeout(timeout),
        agent: false,
      }, resolve)
      req.on('error', reject)
      req.end(JSON.stringify(body))
    })
    const content = await text(response)
    const status = response.statusCode ?? 0
    if (status >= 400 && status < 500) {
      const reason = content.trim() || response.statusMessage || 'Request refused'
      throw new Refused(`Session API returned HTTP ${status}: ${reason}`)
    }
    if (status !== 200) throw new Error(`Session API returned HTTP ${status}`)
    return JSON.parse(content) as unknown
  }
}

async function main(client: Client, args: string[]) {
  const { name, commands } = client
  const words = []
  while (args.length && !args[0].startsWith('-')) words.push(args.shift()!)
  const path = words.join('/')
  const usage = `${name} <command> [options]    Availability depends on your managed agent session.`
  if (!Object.hasOwn(commands, path)) {
    const group = Object.keys(commands).filter(p => !path || p.startsWith(path + '/'))
    if (!group.length || args.some(a => !['-h', '--help'].includes(a))) throw new Error('Unknown command')
    return console.log([usage, ...group.map(p => p.replaceAll('/', ' '))].join('\n'))
  }
  if (args.includes('--schema')) return console.log(JSON.stringify(await session(client)('/' + path + '/schema'), null, 2))
  const parsed = inputs(client, path, args)
  if (!parsed) return
  const request = session(client)
  try {
    const result = await request('/' + path + (parsed.text ? '?text=true' : ''), parsed.body) as {
      output: string, is_error: boolean, exit_code: number, notices: string[]
    }
    if (typeof result.output !== 'string' || typeof result.is_error !== 'boolean'
        || !Number.isInteger(result.exit_code) || (result.exit_code !== 0) !== result.is_error
        || !Array.isArray(result.notices) || result.notices.some((n: unknown) => typeof n !== 'string')) {
      throw new Error('Invalid session response')
    }
    process.exitCode = result.exit_code
    if (result.is_error) console.error(result.output)
    else {
      process.stdout.once('error', () => {}) // The write callback handles broken pipes before notices.
      const failed = await new Promise(resolve => process.stdout.write(result.output + '\n', resolve))
      if (failed) {
        console.error(`${name}: the command ran, but stdout closed before all of its output was written; if the command changes state, check that state before running it again.`)
      }
    }
    for (const notice of result.notices) console.error(notice)
  } catch (error) {
    if (error instanceof Refused) throw error
    throw new Error(`${error}. The command may have completed. Check its state before retrying.`)
  }
}

export function run(client: Client) {
  main(client, process.argv.slice(2)).catch(error => {
    console.error(JSON.stringify({ code: 'cli_error', message: error.message }))
    process.exitCode = 2
  })
}

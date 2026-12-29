#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs, type ParseArgsConfig } from 'node:util'

// Each host supplies the subset of these inputs that its session accepts.
const repo = ['repo', 'docs_repo_full_name']
const branch = [...repo, 'branch', 'branch_name']
const target = [...branch, 'suggestion_id']
const discussion = [...target, 'thread_id']
const details = ['title', 'description', 'priority', 'assignees']
const publication = [...branch, ...details, 'base_branch', 'labels', 'create_pr',
  'customer_requested', 'hold_auto_merge', 'draft', 'trigger_handles']
const commands: Record<string, string[]> = {
  list: [...repo, 'status'],
  get: target,
  record: [...branch, ...details, 'pr_url', 'trigger'],
  create: [...publication, 'link_pr_url'],
  update: [...publication, 'docs_pr_url', 'cross_link', 'cross_link_reason'],
  restore: [...repo, 'suggestion_id'],
  close: ['trigger_handle', 'reason', 'suggestions', 'superseded_by'],
  merge: ['trigger_handle', 'suggestion_id'],
  'check-pr-body': ['suggestion_id', 'body_file_path'],
  'threads/list': discussion,
  'threads/set-resolved': [...discussion, 'resolved'],
  'comments/post': [...discussion, 'new_thread_anchor', 'body', 'fulfill_trigger_handles', 'mention_user_ids'],
  'citations/list': [...branch, 'file'],
  'citations/add': [...branch, 'file', 'source', 'claim', 'lines'],
  'citations/withdraw': ['id', 'reason'],
  'citations/comments/list': branch,
  'citations/comments/update': ['id', 'add_citations', 'remove_citations', 'lead'],
  'citations/comments/delete': ['id'],
}
type Schema = { properties?: Record<string, { description?: string }>, required?: string[] }
type Access = Record<string, { description: string, schema: Schema }>
const booleans = new Set(['create_pr', 'customer_requested', 'hold_auto_merge', 'draft', 'resolved'])
const arrays = new Set(['labels', 'assignees', 'trigger_handles', 'cross_link', 'add_citations',
  'remove_citations', 'fulfill_trigger_handles', 'mention_user_ids'])
const structured = new Set(['new_thread_anchor', 'suggestions', 'superseded_by'])
const files = new Set(['body', 'description', 'reason', 'claim', 'lead'])
const aliases: Record<string, string> = { docs_repo_full_name: 'repo', branch_name: 'branch' }

function read(path: string) {
  return readFileSync(path === '-' ? 0 : path, 'utf8')
}

function inputs(path: string, schema: Schema, args: string[]) {
  const options: NonNullable<ParseArgsConfig['options']> = {
    'input-json': { type: 'string' }, text: { type: 'boolean' },
  }
  const fields = new Map<string, string>()
  const help = ['--input-json @FILE|-   Read a JSON object using --schema field names', '--text   Render as text', '--schema   Show the input schema']
  for (const [key, field] of Object.entries(schema.properties ?? {})) {
    if (!commands[path].includes(key)) continue
    const flag = aliases[key] ?? key.replaceAll('_', '-')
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
    help.push([flags.join(', '), schema.required?.includes(key) && '(required)', arrays.has(key) && '(repeatable)',
      field.description, aliases[key] && `For JSON, --${flag} is \`${key}\`.`].filter(Boolean).join(' '))
  }
  if (args.includes('--help') || args.includes('-h')) {
    console.log(help.join('\n'))
    return
  }
  const { tokens } = parseArgs({ args, options, tokens: true })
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
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(body, key)) throw new Error(`Missing required --${aliases[key] ?? key.replaceAll('_', '-')}`)
  }
  const file = body.body_file_path
  if (typeof file === 'string' && !file.startsWith('$') && existsSync(file)) body.body_file_path = resolve(file)
  return { body, text }
}

function session() {
  const url = new URL(process.env.PROMPTLESS_AGENT_CONTROL_URL!)
  const token = process.env.PROMPTLESS_AGENT_CONTROL_TOKEN
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash || !token) throw new Error('Expected a local managed agent session')
  const timeout = Number(process.env.PROMPTLESS_AGENT_CONTROL_TIMEOUT_SECONDS ?? 1800) * 1000
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2147483647) throw new Error('Invalid session timeout')
  const base = url.href.replace(/\/$/, '') + '/v1/doc-suggestions'
  return async (suffix = '', body?: Record<string, unknown>) => {
    const response = await fetch(base + suffix, {
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(timeout),
    })
    if (!response.ok) throw new Error(`Session API returned HTTP ${response.status}`)
    return response.json()
  }
}

async function main(args: string[]) {
  const words = []
  while (args.length && !args[0].startsWith('-')) words.push(args.shift()!)
  const path = words.join('/')
  const usage = 'doc-suggestions <command> [options] requires a managed agent session.'
  if (!process.env.PROMPTLESS_AGENT_CONTROL_URL) {
    if (!path && (!args.length || ['--help', '-h'].includes(args[0]))) return console.log(usage)
    throw new Error(usage)
  }
  const request = session()
  const access = await request() as Access
  const available = Object.keys(commands).filter(p => Object.hasOwn(access, p))
  if (!available.includes(path)) {
    const group = available.filter(p => !path || p.startsWith(path + '/'))
    if (!group.length || args.some(a => !['-h', '--help'].includes(a))) throw new Error('Command unavailable in this session')
    return console.log([usage, ...group.map(p => p.replaceAll('/', ' '))].join('\n'))
  }
  const { schema, description } = access[path]
  if (args.includes('--schema')) return console.log(JSON.stringify(schema, null, 2))
  if (args.includes('--help') || args.includes('-h')) console.log(description)
  const parsed = inputs(path, schema, args)
  if (!parsed) return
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
        console.error('doc-suggestions: the command ran, but stdout closed before all of its output was written; if the command changes state, check that state before running it again.')
      }
    }
    for (const notice of result.notices) console.error(notice)
  } catch (error) {
    throw new Error(`${error}. The command may have completed. Check its state before retrying.`)
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify({ code: 'cli_error', message: error.message }))
  process.exitCode = 2
})

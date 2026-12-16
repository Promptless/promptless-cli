export const APP_BASE_URL =
  process.env.PROMPTLESS_APP_BASE_URL && process.env.PROMPTLESS_APP_BASE_URL.length > 0
    ? process.env.PROMPTLESS_APP_BASE_URL.replace(/\/+$/, '')
    : 'https://app.gopromptless.ai'

export const API_BASE_URL =
  process.env.PROMPTLESS_API_BASE_URL && process.env.PROMPTLESS_API_BASE_URL.length > 0
    ? process.env.PROMPTLESS_API_BASE_URL.replace(/\/+$/, '')
    : 'https://api.gopromptless.ai'

const DEFAULT_TIMEOUT_MS = 30_000

/** A non-2xx response. `code` is the machine-readable error name when the body carries one. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string | null
  readonly body: unknown

  constructor(status: number, code: string | null, message: string, body: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.body = body
  }
}

/** A 401: the API key is missing, expired, or revoked. */
export class AuthError extends ApiError {
  constructor(status: number, code: string | null, body: unknown) {
    super(
      status,
      code,
      'authentication failed — the API key may be expired or revoked. Run `promptless login` to re-authenticate.',
      body,
    )
    this.name = 'AuthError'
  }
}

/** The request never got an HTTP response: a connection failure or a timeout. */
export class NetworkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NetworkError'
  }
}

export interface ParsedErrorBody {
  code: string | null
  message: string | null
}

const ERROR_CODE_PATTERN = /^[a-z][a-z0-9_]*$/

function stringField(value: unknown, key: string): string | null {
  if (typeof value !== 'object' || value === null) return null
  const field = (value as Record<string, unknown>)[key]
  return typeof field === 'string' && field.length > 0 ? field : null
}

function codeOrNull(value: string | null): string | null {
  return value !== null && ERROR_CODE_PATTERN.test(value) ? value : null
}

function formatValidationItem(item: unknown): string | null {
  const msg = stringField(item, 'msg')
  if (msg === null) return null
  const loc = (item as Record<string, unknown>).loc
  return Array.isArray(loc) && loc.length > 0 ? `${loc.join('.')}: ${msg}` : msg
}

/**
 * Extract an error code and message from a runtime error body. Handles the
 * FastAPI shapes `{"detail": "..."}`, `{"detail": {"code", "message"}}`, and
 * `{"detail": [{"loc", "msg"}]}`, plus the runtime's `{"error", "message"}` and
 * `{"error", "detail"}`. `error` counts as a code only when it is snake_case;
 * otherwise it is the message.
 *
 * @example
 *   parseErrorBody({ detail: { code: 'doc_collection_required', message: 'Add a docs repo' } })
 *   // → { code: 'doc_collection_required', message: 'Add a docs repo' }
 *   parseErrorBody({ error: 'trigger_not_backfillable', detail: 'Only GitHub PR triggers' })
 *   // → { code: 'trigger_not_backfillable', message: 'Only GitHub PR triggers' }
 */
export function parseErrorBody(body: unknown): ParsedErrorBody {
  if (typeof body !== 'object' || body === null) return { code: null, message: null }
  const detail = (body as Record<string, unknown>).detail
  const error = stringField(body, 'error')
  const code = codeOrNull(error)

  if (typeof detail === 'string') return { code, message: detail }
  if (Array.isArray(detail)) {
    const parts = detail.map(formatValidationItem).filter((part) => part !== null)
    return { code, message: parts.length > 0 ? parts.join('; ') : null }
  }
  if (typeof detail === 'object' && detail !== null) {
    const detailCode = codeOrNull(stringField(detail, 'code') ?? stringField(detail, 'error'))
    return { code: detailCode ?? code, message: stringField(detail, 'message') }
  }

  return { code, message: stringField(body, 'message') ?? (code === null ? error : null) }
}

function parseJsonOrText(text: string): unknown {
  if (text.length === 0) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export interface RequestOptions {
  /** The `sk-pl-` key sent as a bearer token. Omit for the routes that take no credentials. */
  apiSecret?: string
  body?: unknown
  signal?: AbortSignal
  timeoutMs?: number
  /** Defaults to `API_BASE_URL`. */
  baseUrl?: string
}

/**
 * Call the Promptless API and return the parsed JSON body (`undefined` for an empty body).
 *
 * @throws AuthError on 401.
 * @throws ApiError on any other non-2xx status.
 * @throws NetworkError on a connection failure or timeout. A caller's abort rethrows its signal's reason.
 */
export async function request<T>(method: string, path: string, opts: RequestOptions): Promise<T> {
  const baseUrl = opts.baseUrl ?? API_BASE_URL
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'promptless-cli',
  }
  if (opts.apiSecret !== undefined) headers.Authorization = `Bearer ${opts.apiSecret}`
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'

  let res: Response
  let text: string
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal,
    })
    text = await res.text()
  } catch (err) {
    if (opts.signal?.aborted) throw opts.signal.reason
    if (timeoutSignal.aborted) {
      throw new NetworkError(`${method} ${path} timed out after ${timeoutMs}ms contacting ${baseUrl}`)
    }
    const msg = err instanceof Error ? err.message : String(err)
    throw new NetworkError(`network error contacting ${baseUrl}: ${msg}`)
  }

  const body = parseJsonOrText(text)
  if (res.status === 401) {
    throw new AuthError(res.status, parseErrorBody(body).code, body)
  }
  if (!res.ok) {
    const parsed = parseErrorBody(body)
    const message = parsed.message ?? parsed.code ?? `HTTP ${res.status} ${res.statusText}`
    throw new ApiError(res.status, parsed.code, `${method} ${path} failed: ${message}`, body)
  }
  return (body ?? undefined) as T
}

/** `GET /v1/me`: the key's owner and the one organization the key is bound to. */
export interface WhoamiResponse {
  user_id: string
  email: string
  name: string | null
  organization_id: string
  organization_name: string | null
}

export async function whoami(apiSecret: string, baseUrl?: string): Promise<WhoamiResponse> {
  try {
    return await request<WhoamiResponse>('GET', '/v1/me', { apiSecret, baseUrl })
  } catch (err) {
    // `/v1/me` answers 403 for a key bound to no user, which `promptless login` fixes.
    if (err instanceof ApiError && err.status === 403) {
      throw new AuthError(err.status, err.code, err.body)
    }
    throw err
  }
}

/** The organization an API key belongs to, from `GET /v1/account`. */
export interface AccountResponse {
  org_id: string
  org_name: string | null
}

/**
 * Read the organization an API key belongs to. Any key works, org-level or restricted to a person.
 *
 * @throws AuthError when the key is unknown or revoked.
 */
export async function getAccount(apiSecret: string, opts: { baseUrl?: string } = {}): Promise<AccountResponse> {
  return request<AccountResponse>('GET', '/v1/account', { apiSecret, baseUrl: opts.baseUrl })
}

/** The systems a person's account can belong to in the Promptless people directory. */
export const PEOPLE_SYSTEMS = [
  'slack',
  'jira',
  'github',
  'gitlab',
  'email',
  'dashboard',
  'linear',
  'name',
] as const

export type PeopleSystem = (typeof PEOPLE_SYSTEMS)[number]

/** One account linked to a person: a Slack member, a GitHub login, an email address, and so on. */
export interface PersonAccount {
  system: PeopleSystem
  /** The account's identifier in its system, such as `U0123ABCD` or `octocat`. */
  id: string
  /** How the system shows the account, such as a Slack display name, when the directory knows it. */
  shown_as: string | null
  /** Whether the system itself confirmed the account belongs to this person. */
  confirmed: boolean
  active: boolean
}

/** A person in the Promptless people directory. */
export interface Person {
  person_id: string
  display_name: string
  accounts: PersonAccount[]
}

export interface FindPeopleResponse {
  /** Everyone in the directory who has the account; empty when nobody does. */
  matches: Person[]
}

export interface FindPeopleOptions {
  /** Defaults to `API_BASE_URL`. */
  baseUrl?: string
}

/**
 * Look up who has an account in one system.
 *
 * @throws AuthError on 401.
 * @throws ApiError on any other non-2xx status, such as 422 for an id the system can't parse.
 */
export async function findPeople(
  apiSecret: string,
  system: PeopleSystem,
  id: string,
  opts: FindPeopleOptions = {},
): Promise<FindPeopleResponse> {
  const query = new URLSearchParams({ system, id })
  return request<FindPeopleResponse>('GET', `/v1/people/find?${query}`, { apiSecret, baseUrl: opts.baseUrl })
}

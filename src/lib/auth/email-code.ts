// Typed calls for terminal sign-up. The runtime emails an 8-digit code and,
// once the code checks, issues the same user-restricted `sk-pl-` key that the
// `/cli/auth` page does, encrypted to the CLI's one-time public key
// (`./keypair`). Neither route takes credentials. The contract is documented
// in the runtime repository at runtime/cli/README.md.

import { ApiError, request } from '../api'
import { KEY_TYPE } from './keypair'

/** `POST /v1/auth/email-code` (202). Every well-formed email gets the same body. */
export interface EmailCodeSent {
  email: string
  expires_in_seconds: number
  resend_after_seconds: number
}

export interface VerifyEmailCodeRequest {
  email: string
  verification_code: string
  public_key: string
  key_type: typeof KEY_TYPE
  device_label?: string
  /** The organization to issue the key for. Needed when the account administers several. */
  organization_id?: string
  /** The name of the organization the runtime creates when the account has none. */
  organization_name?: string
}

/** `POST /v1/auth/email-code/verify` (200). */
export interface VerifyEmailCodeResponse {
  /** The new API key, encrypted to `public_key`. */
  encrypted_key: string
  key_type: string
  organization_id: string
  account_created: boolean
  organization_created: boolean
}

export interface EmailAuthOrganization {
  id: string
  name: string
}

/** A sign-in failure the CLI acts on, read from an error response of either route. */
export type EmailAuthFailure =
  | { code: 'verification_code_invalid'; attemptsRemaining: number | null }
  | { code: 'verification_code_expired' }
  | { code: 'verification_in_progress' }
  | { code: 'code_recently_sent' }
  | { code: 'too_many_codes'; retryAfterSeconds: number | null }
  | { code: 'organization_choice_required'; organizations: EmailAuthOrganization[] }
  | { code: 'admin_required'; organizations: EmailAuthOrganization[] }
  | { code: 'organization_not_a_member' }
  | { code: 'organization_exists_for_domain'; organizationName: string | null }
  | { code: 'browser_sign_in_required' }
  | { code: 'account_unavailable' }
  | { code: 'email_not_allowed' }
  | { code: 'signups_paused' }
  | { code: 'signups_unavailable' }

export interface EmailAuthOptions {
  /** Defaults to `API_BASE_URL`. */
  baseUrl?: string
  /** How long verify waits for the runtime. Defaults to `VERIFY_TIMEOUT_MS`. */
  timeoutMs?: number
}

const MAX_EMAIL_LENGTH = 254

/** A sign-in code: exactly eight digits. */
export const VERIFICATION_CODE_PATTERN = /^\d{8}$/

/**
 * Trim and lowercase an email the way the runtime does, or return null when
 * the runtime would reject it: longer than 254 characters, not exactly one
 * `@`, or no dot in the domain.
 *
 * @example
 *   normalizeEmail(' Dev@Acme.com ') // → 'dev@acme.com'
 *   normalizeEmail('dev@localhost')  // → null
 */
export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase()
  if (email.length > MAX_EMAIL_LENGTH) return null
  const parts = email.split('@')
  if (parts.length !== 2) return null
  const [local, domain] = parts
  if (local.length === 0 || !/^[^.\s]+(\.[^.\s]+)+$/.test(domain) || /\s/.test(local)) return null
  return email
}

/** Ask the runtime to email a sign-in code to `email`. */
export function sendEmailCode(email: string, opts: EmailAuthOptions = {}): Promise<EmailCodeSent> {
  return request<EmailCodeSent>('POST', '/v1/auth/email-code', { baseUrl: opts.baseUrl, body: { email } })
}

// The runtime allows key issuance 110 seconds (`MAX_ISSUE_KEY_SECONDS`), because
// it can create the account and organization first. A verify the CLI abandons
// can still finish on the runtime, which uses up the code and issues a key
// nobody receives, so the CLI waits longer than the runtime does.
export const VERIFY_TIMEOUT_MS = 120_000

/**
 * Check the emailed code and receive an encrypted API key.
 *
 * @throws ApiError for each failure `emailAuthFailure` reads, and for any other error response.
 *   A wrong code is a 401, so it arrives as an `AuthError`, which extends `ApiError`.
 */
export function verifyEmailCode(
  body: VerifyEmailCodeRequest,
  opts: EmailAuthOptions = {},
): Promise<VerifyEmailCodeResponse> {
  return request<VerifyEmailCodeResponse>('POST', '/v1/auth/email-code/verify', {
    baseUrl: opts.baseUrl,
    body,
    timeoutMs: opts.timeoutMs ?? VERIFY_TIMEOUT_MS,
  })
}

function field(body: unknown, key: string): unknown {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined
}

function numberField(body: unknown, key: string): number | null {
  const value = field(body, key)
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function stringField(body: unknown, key: string): string | null {
  const value = field(body, key)
  return typeof value === 'string' && value.length > 0 ? value : null
}

function organizations(body: unknown): EmailAuthOrganization[] {
  const value = field(body, 'organizations')
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const id = stringField(item, 'id')
    if (id === null) return []
    return [{ id, name: stringField(item, 'name') ?? id }]
  })
}

/** Read the failure an email-code route answered with, or null for an error the CLI does not branch on. */
export function emailAuthFailure(err: unknown): EmailAuthFailure | null {
  if (!(err instanceof ApiError)) return null
  const body = err.body
  switch (err.code) {
    case 'verification_code_invalid':
      return { code: err.code, attemptsRemaining: numberField(body, 'attempts_remaining') }
    case 'organization_choice_required':
    case 'admin_required':
      return { code: err.code, organizations: organizations(body) }
    case 'organization_exists_for_domain':
      return { code: err.code, organizationName: stringField(body, 'organization_name') }
    case 'too_many_codes':
      return { code: err.code, retryAfterSeconds: numberField(body, 'retry_after_seconds') }
    case 'verification_code_expired':
    case 'code_recently_sent':
    case 'browser_sign_in_required':
    case 'verification_in_progress':
    case 'organization_not_a_member':
    case 'account_unavailable':
    case 'email_not_allowed':
    case 'signups_paused':
    case 'signups_unavailable':
      return { code: err.code }
    default:
      return null
  }
}

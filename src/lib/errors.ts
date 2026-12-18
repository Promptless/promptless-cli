// A fatal error is reported as one machine-readable line on stderr, so a
// script or coding agent driving the CLI can branch on `code` without parsing
// prose. The line shape follows PostHog's `phw-error:` emitter (MIT,
// github.com/PostHog/wizard src/shared/errors/emit.ts).

export const ERROR_LINE_PREFIX = 'promptless-error:'

/**
 * A condition that changed how a command ran without stopping it is one
 * `promptless-warning: {"code","message","next"}` line on stderr, where `next`
 * is a command that writes nothing, or null when a person decides.
 */
export const WARNING_LINE_PREFIX = 'promptless-warning:'

/** A command that reports how it ran ends stderr with one `promptless-summary: {...}` line. */
export const SUMMARY_LINE_PREFIX = 'promptless-summary:'

/**
 * Stable error codes. Scripts depend on these strings: add new codes, and
 * never rename or remove one.
 */
export const ERROR_CODES = [
  'bad_arguments',
  'interactive_terminal_required',
  'not_logged_in',
  'auth_failed',
  'login_failed',
  'network_error',
  'api_error',
  'setup_unavailable',
  'github_not_connected',
  'cancelled',
  'config_invalid',
  'internal_error',
  'admin_required',
  'repos_not_installed',
  'doc_collection_required',
  'verification_code_invalid',
  'browser_sign_in_required',
  'organization_exists_for_domain',
  'signups_paused',
  'signups_unavailable',
  'nu_unavailable',
  'promptless_cli_missing',
  'not_a_git_repo',
  'unknown_base_ref',
  'vale_unavailable',
  'manni_unavailable',
  'manni_failed',
  'vale_failed',
  'no_vale_config',
  'terms_style_name_taken',
  'terms_conflicts',
  'styles_path_outside_repo',
  'config_outside_repo',
  'shared_config_styles_path',
  'api_key_in_environment',
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

export interface ErrorLine {
  code: ErrorCode
  message: string
}

/** Format an error as `promptless-error: {"code":...,"message":...}` with no newline. */
export function formatErrorLine(line: ErrorLine): string {
  return `${ERROR_LINE_PREFIX} ${JSON.stringify({ code: line.code, message: line.message })}`
}

/** Write the error line to `stream` (stderr by default). */
export function emitError(line: ErrorLine, stream: NodeJS.WritableStream = process.stderr): void {
  stream.write(`${formatErrorLine(line)}\n`)
}

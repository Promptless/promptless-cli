// The organization name terminal sign-up sends. The runtime uses it only when
// it creates an organization. The work-email rule matches the dashboard's
// promptless-dashboard/src/utils/defaultOrganizationName.ts, so the CLI and
// the sign-in page suggest the same name.

/** Mail providers whose domain names no organization. */
const PERSONAL_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'yahoo.com',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com',
])

export interface OrganizationNameInputs {
  /** `--org-name`. */
  flag: string | null
  email: string
  /** The owner in the current directory's github.com `origin`, if any. */
  gitRemoteOwner: string | null
}

function capitalize(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1)
}

/**
 * Pick the organization name: `--org-name`; else the first label of a work
 * email's domain, capitalized; else the git remote owner; else the email's local part.
 *
 * @example
 *   defaultOrganizationName({ flag: null, email: 'ada@acme.dev', gitRemoteOwner: 'acme-inc' }) // → 'Acme'
 *   defaultOrganizationName({ flag: null, email: 'ada@gmail.com', gitRemoteOwner: 'acme-inc' }) // → 'acme-inc'
 *   defaultOrganizationName({ flag: null, email: 'ada@gmail.com', gitRemoteOwner: null }) // → 'ada'
 */
export function defaultOrganizationName(inputs: OrganizationNameInputs): string {
  if (inputs.flag !== null) return inputs.flag
  const [local, domain = ''] = inputs.email.toLowerCase().split('@')
  const label = domain.split('.')[0] ?? ''
  if (label.length > 0 && !PERSONAL_EMAIL_DOMAINS.has(domain)) return capitalize(label)
  if (inputs.gitRemoteOwner !== null) return inputs.gitRemoteOwner
  return local
}

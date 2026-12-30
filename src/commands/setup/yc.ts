import { isCancel, password } from '@clack/prompts'
import { ApiError } from '../../lib/api'
import { claimYC, getYCTerms, previewYC } from '../../lib/setup-api'
import type { SetupStatus } from '../../lib/setup-api'
import type { SetupFlags } from './args'
import { formatTrialEnd } from './exit'
import type { Session } from './login'
import { SetupError, done } from './output'

/** Never accept the bearer code in argv, a saved config, or a resume command. */
async function readYCCode(interactive: boolean): Promise<string> {
  const invalid = new SetupError('bad_arguments', 'Enter the YC code from your Promptless email or omit --yc-code.')
  let value = ''
  if (interactive) {
    // https://bomb.sh/docs/clack/packages/prompts/#password-input
    const answer = await password({ message: 'YC code from your Promptless email', output: process.stderr })
    if (isCancel(answer)) throw new SetupError('cancelled', 'Setup was cancelled.')
    value = answer
  } else {
    if (process.stdin.isTTY) throw invalid
    process.stdin.setEncoding('utf8')
    for await (const chunk of process.stdin) {
      value += chunk
      if (value.length > 260) throw invalid
      if (value.includes('\n')) break
    }
  }
  value = value.trim()
  if (!value || value.length > 256 || /\s/.test(value)) throw invalid
  return value
}

const changed = () => new SetupError('api_error', 'The workspace or YC deal changed. Run setup again or use --skip-yc to continue.')

/** Apply a verified match or supplied promo code before setup starts configuring GitHub. */
export async function applyYC(session: Session, status: SetupStatus, flags: SetupFlags, interactive: boolean): Promise<void> {
  if (flags.skipYC || (!flags.ycCode && !status.yc_pending)) return
  const { client, orgId, orgName } = session
  const code = flags.ycCode ? await readYCCode(interactive) : null
  const offer = await previewYC(client, orgId, code)
  if (offer.status === 'attached') {
    if (offer.organization_id !== orgId) {
      throw new SetupError('api_error', 'This deal belongs to another workspace. Switch to it with --org <id> or ask a teammate for an invitation.')
    }
    done(`YC deal already applied to ${orgName}.`)
    return
  }
  if (offer.status !== 'available' || typeof offer.company_id !== 'string' || !/^[1-9][0-9]*$/.test(offer.company_id)) {
    throw changed()
  }
  const terms = await getYCTerms(client, orgId).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 403) {
      throw new SetupError('admin_required', 'Ask a workspace admin to apply the YC deal in Settings → Billing.')
    }
    throw error
  })
  if (terms.status !== 'new' && terms.status !== 'trial') {
    throw new SetupError('api_error', 'Contact Promptless to review billing before applying the YC deal. Use --skip-yc to continue setup.')
  }

  const result = await claimYC(client, orgId, offer.company_id, code)
  if (result.claimed !== true) throw changed()
  const trial = terms.status === 'new' ? '90 days free' : `Free until ${formatTrialEnd(terms.trial_end)}`
  done(`YC deal applied to ${orgName}. ${trial}, then 30% off the first 12 paid months.`)
}

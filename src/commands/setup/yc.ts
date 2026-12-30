import { isCancel, password } from '@clack/prompts'
import { APP_BASE_URL, ApiError } from '../../lib/api'
import { claimYC, getSetupStatus, getYCTerms, previewYC } from '../../lib/setup-api'
import type { SetupStatus } from '../../lib/setup-api'
import type { SetupFlags } from './args'
import type { Session } from './login'
import { SetupError, done, warn } from './output'
import { SetupPause } from './pause'
import { describeAppliedDeal } from './trial'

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
  const code = flags.ycCode ? await readYCCode(interactive) : null
  try {
    await applyToWorkspace(session, code)
  } catch (error) {
    // A definitive denial must not block ordinary setup. Keep transient errors retryable before setup finishes.
    if (code === null && error instanceof ApiError && error.status === 409 &&
        ['existing_billing_terms', 'call_required', 'company_unresolved', 'benefit_claimed_elsewhere', 'org_benefit_conflict'].includes(error.code ?? '')) {
      warn(`YC pricing wasn't applied. ${error.message} Continuing setup.`)
      return
    }
    throw error
  }
}

async function applyToWorkspace(session: Session, code: string | null): Promise<void> {
  const { client, orgId, orgName } = session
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
  if (offer.requires_workspace_choice !== false && !session.orgSelected) {
    throw new SetupPause([
      `You administer multiple workspaces. Choose which one should get the YC deal with --org. The current workspace is ${orgName} (${orgId}).`,
      'Only one workspace can use the deal. You can continue without it with --skip-yc.',
      ...(code ? ['Provide the promo code again when you run setup with --org.'] : []),
    ], { add: { name: '--org', placeholder: '<id>' } })
  }
  const terms = await getYCTerms(client, orgId).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 403) {
      throw new SetupError('admin_required', 'Ask a workspace admin to apply the YC deal in Settings → Billing.')
    }
    throw error
  })
  if (terms.status === 'review') {
    const reason = 'Contact Promptless to review billing before applying the YC deal.'
    if (code !== null) throw new SetupError('api_error', reason)
    warn(`YC pricing wasn't applied. ${reason} Continuing setup.`)
    return
  }
  if (terms.status !== 'new' && terms.status !== 'trial') throw changed()

  const result = await claimYC(client, orgId, offer.company_id, code)
  if (result.claimed !== true) throw changed()
  // The deal is applied, so a failed read only costs the extra detail. A later step reports a lasting failure.
  const applied = await getSetupStatus(client, orgId).catch(() => null)
  done(`YC deal applied to ${orgName}. It takes 30% off the first 12 paid months.`)
  const trial = describeAppliedDeal(terms, applied?.entitlements ?? null, APP_BASE_URL)
  if (trial !== null) done(trial)
}

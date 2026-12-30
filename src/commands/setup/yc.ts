import { isCancel, password } from '@clack/prompts'
import { ApiError } from '../../lib/api'
import { claimYC, getYCTerms, previewYC } from '../../lib/setup-api'
import type { SetupStatus } from '../../lib/setup-api'
import { selectOne } from '../../lib/ui/prompt'
import type { SetupFlags } from './args'
import { formatTrialEnd } from './exit'
import type { Session } from './login'
import { SetupError, answered, done, note } from './output'
import { SetupPause } from './pause'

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

const changed = () => new SetupError('api_error', 'The workspace or YC deal changed. Run setup again without --apply-yc to review it.')

/** Offer a verified match or check a supplied code before setup starts configuring GitHub. */
export async function reviewYC(session: Session, status: SetupStatus, flags: SetupFlags, interactive: boolean): Promise<void> {
  if (flags.skipYC || (!flags.ycCode && !flags.applyYC && !status.yc_pending)) return
  const { client, orgId, orgName } = session
  if (flags.applyYC && !flags.applyYC.startsWith(orgId + ':')) throw changed()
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
  const confirmation = `${orgId}:${offer.company_id}`
  if (flags.applyYC && flags.applyYC !== confirmation) throw changed()

  const terms = await getYCTerms(client, orgId).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 403) {
      throw new SetupError('admin_required', 'Ask a workspace admin to apply the YC deal in Settings → Billing.')
    }
    throw error
  })
  if (terms.status !== 'new' && terms.status !== 'trial') {
    throw new SetupError('api_error', 'Contact Promptless to review billing before applying the YC deal. Use --skip-yc to continue setup.')
  }

  if (!flags.applyYC) {
    const question = `Apply the YC deal for ${offer.company_name || 'your company'} to ${orgName} (${orgId})?`
    const trial = terms.status === 'new' ? '90 days free' : `Free until ${formatTrialEnd(terms.trial_end)}`
    const detail = `${trial}, then 30% off the first 12 paid months. You can’t move the deal to another workspace.`
    if (!interactive) {
      if (!/^[A-Za-z0-9_-]+$/.test(orgId)) throw changed()
      throw new SetupPause([
        question, detail,
        'Ask the workspace admin before running the confirmation command. To continue without the deal, use --skip-yc instead of --apply-yc and --yc-code.',
        ...(code ? ['Provide the same YC code via stdin again when confirming.'] : []),
      ], { add: { name: '--apply-yc', placeholder: confirmation } })
    }
    note(detail)
    const decision = answered(await selectOne({
      message: question,
      choices: [
        { value: 'later', label: 'Decide later in Settings → Billing' },
        { value: 'apply', label: 'Apply YC deal' },
      ],
    }))
    if (decision !== 'apply') return
  }
  const result = await claimYC(client, orgId, offer.company_id, code)
  if (result.claimed !== true) throw changed()
  done(`YC deal applied to ${orgName}.`)
}

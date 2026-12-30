import type { SetupEntitlements, YCTerms } from '../../lib/setup-api'

const BOOKING_URL = 'https://promptless.ai/meet'

/** `15 Oct 2026`, in UTC so the date matches the stored trial end. */
export function formatTrialEnd(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(iso))
}

const isFuture = (iso: string | null): iso is string => iso !== null && Date.parse(iso) > Date.now()

/** When the organization's trial ends and how it can get a longer one, or null when neither applies. */
export function describeTrial({ trial_end, card_on_file, yc_trial }: SetupEntitlements, appBaseUrl: string): string | null {
  if (trial_end === null) return null
  const ends = `Free trial ${isFuture(trial_end) ? 'ends' : 'ended'} ${formatTrialEnd(trial_end)}.`
  const cardPage = `${appBaseUrl}/onboarding/plan`
  if (yc_trial) {
    const until = formatTrialEnd(yc_trial.ends_at)
    return yc_trial.needs_call
      ? `${ends} Your YC deal makes it free until ${until}. You need a larger plan, so book a call to set it up: ${BOOKING_URL}`
      : `${ends} Your YC deal makes it free until ${until} when you add a card: ${cardPage}`
  }
  if (!isFuture(trial_end)) return null
  return card_on_file ? ends : `${ends} Add a card at ${cardPage}`
}

/**
 * The free period of a YC deal that was just applied, or null when there is no date to promise.
 *
 * @param entitlements - Read after the claim, or null when that read failed.
 */
export function describeAppliedDeal(
  terms: Exclude<YCTerms, { status: 'review' }>,
  entitlements: SetupEntitlements | null,
  appBaseUrl: string,
): string | null {
  if (entitlements?.yc_trial) return describeTrial(entitlements, appBaseUrl)
  if (terms.status === 'new') return `90 days free when you add a card: ${appBaseUrl}/onboarding/plan`
  return isFuture(terms.trial_end) ? `Free until ${formatTrialEnd(terms.trial_end)}.` : null
}

import { API_BASE_URL, APP_BASE_URL, ApiError, AuthError, NetworkError } from '../../lib/api'
import { emitError } from '../../lib/errors'
import type { ErrorLine } from '../../lib/errors'
import { getSetupStatus } from '../../lib/setup-api'
import { reviewYC } from './yc'
import { readOriginGitHubRepo } from '../../lib/git-remote'
import { parseSetupArgs } from './args'
import type { SetupArg, SetupFlags } from './args'
import { offerBackfill } from './backfill'
import { completeSetup } from './complete'
import { findDocsRepo } from './docs'
import { buildExitBlock, renderExitBlock } from './exit'
import { connectGitHub } from './github'
import { signIn } from './login'
import { SetupError, done, step } from './output'
import { SetupPause, renderPause } from './pause'
import { reviewAndApply } from './review'
import { chooseSourceRepos } from './sources'

const HELP = `promptless setup — connect GitHub and keep your docs current from merged pull requests

usage:
  promptless setup [options]

options:
  --email <address>         Sign in with this email instead of asking. Setup emails
                            an 8-digit code to it.
  --code <digits>           The code from that email. Needs --email.
  --org <id>                Run against this organization. Names one when your
                            account administers several.
  --org-name <name>         Name the organization setup creates for a new account.
                            Default: the work-email domain, else the git remote
                            owner, else the email's local part.
  --browser                 Sign in on the Promptless sign-in page instead of with an
                            emailed code. Not with --email or --code.
  --yc-code                 Read a YC code at a hidden prompt or from stdin.
  --apply-yc <org:company>  Confirm the workspace and company shown during review.
  --skip-yc                 Continue without applying the YC deal.
  --docs-repo <owner/repo>  Use this documentation repository instead of asking.
  --source-repo <owner/repo>
                            Update the docs when a pull request merges here. Repeat for
                            several repositories. Skips the repository prompt.
  --trigger-on <event>      Pull request events that update the docs: opened,
                            first_approval, merge, updated. Repeat or comma-separate.
                            Default: merge.
  --backfill                Run Promptless on the last 7 days of merged pull requests
                            without asking.
  --no-browser              Print links instead of opening them.
  -h, --help                Show this help

description:
  Signs in (reusing the saved API key when it still works), waits for the
  Promptless GitHub App to be installed, finds your documentation repository,
  and adds it to your organization's promptless.yaml together with a trigger
  on the source repositories you choose. Completes onboarding and can run
  Promptless on recent merged pull requests.

  Sign-in emails an 8-digit code and creates the account and organization when
  the email has none. Ten wrong codes in a row lock the email out of codes for
  an hour. Accounts with two-factor authentication or enterprise SSO sign in on
  the Promptless sign-in page.

  promptless.yaml lives in your organization's Promptless knowledge-base
  repository and is written by Promptless. Setup writes nothing to the current
  repository; the only local file it writes is the API key in the config file
  that \`promptless login\` uses.

  If your verified email matches a YC deal, confirm the company and workspace
  before applying it. With a different address, use --yc-code. In an agent
  session, provide the code on stdin for both review and confirmation.

  Running setup again skips every step that is already done.

  Without an interactive terminal, setup never prompts. When a run needs an
  answer it cannot ask for (the email, the code, the GitHub App install, or a
  choice with more than one answer), it prints what it needs and a line
  Next: <command> on stdout with the exact command to run, and exits 3. The
  review applies without asking, and a backfill runs only with --backfill.

  Every fatal error also prints one line on stderr:
  promptless-error: {"code": "...", "message": "..."}

exit codes:
  0   setup finished
  1   setup stopped: declined, cancelled, or failed
  2   argument error
  3   setup paused: run the Next: command
`


function errorLineFor(err: unknown): ErrorLine {
  if (err instanceof SetupError) return { code: err.code, message: err.message }
  if (err instanceof AuthError) return { code: 'auth_failed', message: err.message }
  if (err instanceof ApiError && err.code === 'setup_unavailable') {
    return { code: 'setup_unavailable', message: err.message }
  }
  if (err instanceof ApiError) return { code: 'api_error', message: err.message }
  if (err instanceof NetworkError) return { code: 'network_error', message: err.message }
  return { code: 'internal_error', message: err instanceof Error ? err.message : String(err) }
}

function fail(err: unknown): never {
  const line = errorLineFor(err)
  process.stderr.write(`\n${line.message}\n`)
  emitError(line)
  process.exit(line.code === 'bad_arguments' ? 2 : 1)
}

interface RunState {
  /** True once a working key is saved, so a pause drops `--email` and `--code`. */
  signedIn: boolean
  reviewedYC: boolean
}

async function runScreens(flags: SetupFlags, interactive: boolean, state: RunState): Promise<void> {
  process.stderr.write(
    'Promptless setup\n' +
      '  Keeps your documentation current from merged pull requests. About three minutes.\n' +
      '  Nothing is written to this repository.\n',
  )
  const cwdRepo = readOriginGitHubRepo()

  const session = await signIn({
    org: flags.org,
    email: flags.email,
    code: flags.code,
    orgName: flags.orgName,
    browser: flags.browser,
    openBrowser: flags.openBrowser,
    interactive,
    gitRemoteOwner: cwdRepo?.owner ?? null,
  })
  state.signedIn = true
  const initial = await getSetupStatus(session.client, session.orgId)
  await reviewYC(session, initial, flags, interactive)
  state.reviewedYC = true
  const status = await connectGitHub(session, flags.openBrowser, interactive, initial)
  const docs = await findDocsRepo(session, status, flags.docsRepo, cwdRepo, interactive)
  const sources = await chooseSourceRepos(status, docs.repo, docs.existing, flags.sourceRepos, cwdRepo, interactive)

  let triggerKey: string
  let triggerAdded: boolean
  if (sources.kind === 'existing') {
    step(5, 'Review')
    done('promptless.yaml already has this collection and a pull request trigger. Nothing to change.')
    triggerKey = sources.triggerKey
    triggerAdded = false
  } else {
    const applied = await reviewAndApply(session, docs, sources.repos, flags.triggerOn, interactive)
    triggerKey = applied.trigger.key
    triggerAdded = applied.trigger.added
  }

  const finalStatus = await completeSetup(session, status)

  let backfillTriggerKey: string | null = null
  if (triggerAdded || flags.backfill) {
    const started = await offerBackfill(session, {
      triggerKey,
      sourceRepos: sources.repos,
      skipQuestion: flags.backfill,
      interactive,
    })
    if (started) backfillTriggerKey = triggerKey
  }

  process.stdout.write(
    renderExitBlock(
      buildExitBlock({
        appBaseUrl: APP_BASE_URL,
        apiBaseUrl: API_BASE_URL,
        docsRepo: docs.repo,
        sourceRepos: sources.repos,
        entitlements: finalStatus.entitlements,
        backfillTriggerKey,
      }),
    ),
  )
}

/** Print what the run needs and the `Next:` command on stdout, and exit 3. */
function pause(paused: SetupPause, args: SetupArg[], state: RunState): never {
  if (state.reviewedYC) args = args.filter(arg => arg.name !== '--apply-yc' && arg.name !== '--yc-code')
  process.stdout.write(`\n${renderPause(paused, args, state.signedIn)}`)
  process.exit(3)
}

export function runSetup(argv: string[]): never {
  let flags: SetupFlags
  let args: SetupArg[]
  try {
    const parsed = parseSetupArgs(argv)
    if (parsed.kind === 'help') {
      process.stdout.write(HELP)
      process.exit(0)
    }
    flags = parsed.flags
    args = parsed.args
  } catch (err) {
    fail(err)
  }

  const interactive = process.stdin.isTTY === true && process.stderr.isTTY === true
  const state: RunState = { signedIn: false, reviewedYC: false }
  void runScreens(flags, interactive, state).then(
    () => process.exit(0),
    (err: unknown) => (err instanceof SetupPause ? pause(err, args, state) : fail(err)),
  )
  return undefined as never
}

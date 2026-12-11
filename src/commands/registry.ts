import { HELP as SLOP_COP_HELP, runSlopCop } from './slop-cop'
import { USAGE as COMPLETION_HELP, runCompletion } from './completion'
import { HELP as AGENTVIEW_HELP, runAgentView } from './agentview'
import { HELP as LOGIN_HELP, runLogin } from './login'
import { HELP as LOGOUT_HELP, runLogout } from './logout'
import { HELP as WHOAMI_HELP, runWhoami } from './whoami'
import { HELP as AUTH_HELP, TOKEN_HELP, runAuth } from './auth'
import { FIND_HELP, HELP as PEOPLE_HELP, runPeople } from './people'
import { runSetup } from './setup/index'

export interface SubcommandEntry {
  name: string
  summary: string
  /** The text `promptless <command> <subcommand> --help` prints. */
  help: string
}

export interface CommandEntry {
  name: string
  summary: string
  /**
   * The text `promptless <command> --help` prints. A command without it has no help to
   * show yet, and scripts/export-reference.ts leaves it out of the promptless.ai reference.
   */
  help?: string
  subcommands?: SubcommandEntry[]
  run: (argv: string[]) => never
}

export const COMMANDS: CommandEntry[] = [
  {
    name: 'setup',
    summary: 'Connect GitHub and start keeping your docs current (not available yet)',
    run: runSetup,
  },
  {
    name: 'login',
    summary: 'Sign in and cache a long-lived API key for the CLI',
    help: LOGIN_HELP,
    run: runLogin,
  },
  {
    name: 'logout',
    summary: 'Remove the cached API key',
    help: LOGOUT_HELP,
    run: runLogout,
  },
  {
    name: 'whoami',
    summary: 'Show the currently authenticated user',
    help: WHOAMI_HELP,
    run: runWhoami,
  },
  {
    name: 'auth',
    summary: 'Give other tools a credential for the Promptless API',
    help: AUTH_HELP,
    subcommands: [
      {
        name: 'token',
        summary: 'Print a credential for the Promptless API as JSON',
        help: TOKEN_HELP,
      },
    ],
    run: runAuth,
  },
  {
    name: 'people',
    summary: 'Look up who someone is across Slack, Jira, GitHub, email, and more',
    help: PEOPLE_HELP,
    subcommands: [
      {
        name: 'find',
        summary: 'Find who has an account in one system',
        help: FIND_HELP,
      },
    ],
    run: runPeople,
  },
  {
    name: 'slop-cop',
    summary: 'Detect LLM prose tells in text files',
    help: SLOP_COP_HELP,
    run: runSlopCop,
  },
  {
    name: 'agentview',
    summary: 'Fetch a docs page and show the markdown a coding agent sees',
    help: AGENTVIEW_HELP,
    run: runAgentView,
  },
  {
    name: 'completion',
    summary: 'Print a shell completion script (zsh, bash, fish)',
    // A getter, because completion.ts imports COMMANDS: reading its help here, while this
    // module loads, would fail whenever completion.ts loads first.
    get help() {
      return COMPLETION_HELP
    },
    run: runCompletion,
  },
]

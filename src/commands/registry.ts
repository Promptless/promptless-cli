import { runSlopCop } from './slop-cop'
import { runCompletion } from './completion'
import { runAgentView } from './agentview'
import { runLogin } from './login'
import { runLogout } from './logout'
import { runWhoami } from './whoami'
import { runPeople } from './people'
import { runSetup } from './setup/index'

export interface CommandEntry {
  name: string
  summary: string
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
    run: runLogin,
  },
  {
    name: 'logout',
    summary: 'Remove the cached API key',
    run: runLogout,
  },
  {
    name: 'whoami',
    summary: 'Show the currently authenticated user',
    run: runWhoami,
  },
  {
    name: 'people',
    summary: 'Look up who someone is across Slack, Jira, GitHub, email, and more',
    run: runPeople,
  },
  {
    name: 'slop-cop',
    summary: 'Detect LLM prose tells in text files',
    run: runSlopCop,
  },
  {
    name: 'agentview',
    summary: 'Fetch a docs page and show the markdown a coding agent sees',
    run: runAgentView,
  },
  {
    name: 'completion',
    summary: 'Print a shell completion script (zsh, bash, fish)',
    run: runCompletion,
  },
]

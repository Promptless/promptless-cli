// Writes the help of each command `promptless --help` lists, and of each other executable the
// package installs, such as promptless-terms, to JSON, for the CLI reference on promptless.ai. promptless.ai renders the JSON into its reference pages, so the docs
// show the same text as `promptless <command> --help`. Not part of the published package.
//
//   npm run export:reference -- --output <file>
//
// Without --output, it prints the JSON. A command with no help text, such as a stub for a
// command that isn't available yet, is left out.

import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

import pkg from '../package.json' with { type: 'json' }

// login's help names the web app's URL, which PROMPTLESS_APP_BASE_URL overrides. Drop the
// overrides before loading the commands, so the export documents the public service.
delete process.env.PROMPTLESS_APP_BASE_URL
delete process.env.PROMPTLESS_API_BASE_URL
const { COMMANDS } = await import('../src/commands/registry')
const terms = await import('../src/terms/help')
const whoIsWho = await import('../src/who-is-who/cli')

const { values } = parseArgs({ options: { output: { type: 'string', short: 'o' } } })

const reference = {
  package: pkg.name,
  version: pkg.version,
  commands: COMMANDS.filter((command) => command.help !== undefined).map((command) => ({
    name: command.name,
    summary: command.summary,
    help: command.help,
    subcommands: command.subcommands ?? [],
  })),
  // The package's other executables, each documented like a command, with its own subcommands.
  executables: [
    {
      name: 'promptless-terms',
      summary: terms.TERMS_SUMMARY,
      help: terms.TERMS_HELP,
      subcommands: terms.TERMS_SUBCOMMANDS.map(({ name, summary, help }) => ({ name, summary, help })),
    },
    {
      name: 'who-is-who',
      summary: whoIsWho.WHO_IS_WHO_SUMMARY,
      help: whoIsWho.WHO_IS_WHO_HELP,
      subcommands: whoIsWho.WHO_IS_WHO_SUBCOMMANDS.map(({ name, summary, help }) => ({ name, summary, help })),
    },
  ],
}

const json = `${JSON.stringify(reference, null, 2)}\n`
if (values.output) {
  writeFileSync(values.output, json)
} else {
  process.stdout.write(json)
}

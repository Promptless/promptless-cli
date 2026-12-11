import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { describe, it } from 'node:test'

import { LIST_HELP, TERMS_HELP } from './help'
import { nuDirectory, nushellUsageError, parseTermsArgs } from './launcher'

describe('parseTermsArgs', () => {
  it('runs a known subcommand with its arguments, reading stdin only for propose', () => {
    assert.deepEqual(parseTermsArgs(['list', '--status', 'proposed']), {
      kind: 'run',
      argv: ['list', '--status', 'proposed'],
      readsStdin: false,
    })
    assert.deepEqual(parseTermsArgs(['propose', '--dry-run']), { kind: 'run', argv: ['propose', '--dry-run'], readsStdin: true })
  })

  it('answers help itself', () => {
    assert.deepEqual(parseTermsArgs(['--help']), { kind: 'help', text: TERMS_HELP })
    assert.deepEqual(parseTermsArgs(['list', '--status', 'x', '-h']), { kind: 'help', text: LIST_HELP })
    assert.deepEqual(parseTermsArgs(['module-path']), { kind: 'module-path' })
  })

  it('refuses a missing or unknown subcommand', () => {
    assert.equal(parseTermsArgs([]).kind, 'usage_error')
    const unknown = parseTermsArgs(['approve'])
    assert.equal(unknown.kind === 'usage_error' ? unknown.message : '', "unknown subcommand 'approve'")
  })
})

describe('nuDirectory', () => {
  it('finds the module and the CLI script', () => {
    assert.ok(existsSync(`${nuDirectory()}promptless-terms.nu`))
    assert.ok(existsSync(`${nuDirectory()}promptless-terms-cli.nu`))
  })
})

describe('nushellUsageError', () => {
  it('states a nushell parse failure in the words of promptless-terms, and ignores other failures', () => {
    const report = [
      'Error: nu::parser::unknown_flag',
      '',
      "  x The `promptless-terms-cli.nu list` command doesn't have flag `bogus`.",
      '   ,-[<commandline>:1:11]',
    ].join('\n')
    assert.equal(
      nushellUsageError(report, 'list'),
      "The `promptless-terms list` command doesn't have flag `bogus`. Run `promptless-terms list --help`.",
    )
    assert.equal(nushellUsageError('promptless-error: {"code":"term_not_found","message":"No entry."}', 'get'), null)
  })
})

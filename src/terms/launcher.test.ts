import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { describe, it } from 'node:test'

import { LIST_HELP, TERMS_HELP } from './help'
import { nuDirectory, parseTermsArgs } from './launcher'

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

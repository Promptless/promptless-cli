import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { describe, it } from 'node:test'

import { LIST_HELP, TERMS_HELP } from './help'
import { mayBeErrorReport, nuDirectory, nushellParseFailure, parseTermsArgs } from './launcher'

describe('parseTermsArgs', () => {
  it('runs a known subcommand with its arguments, reading stdin only for propose and revise and finding Vale and manni only for lint and vale-sync', () => {
    assert.deepEqual(parseTermsArgs(['list', '--status', 'proposed']), {
      kind: 'run',
      argv: ['list', '--status', 'proposed'],
      readsStdin: false,
      needsVale: false,
    })
    assert.deepEqual(parseTermsArgs(['propose', '--dry-run']), {
      kind: 'run',
      argv: ['propose', '--dry-run'],
      readsStdin: true,
      needsVale: false,
    })
    assert.deepEqual(parseTermsArgs(['lint', '--base', 'main']), {
      kind: 'run',
      argv: ['lint', '--base', 'main'],
      readsStdin: false,
      needsVale: true,
    })
    assert.deepEqual(parseTermsArgs(['vale-sync', '--yes']), {
      kind: 'run',
      argv: ['vale-sync', '--yes'],
      readsStdin: false,
      needsVale: true,
    })
    assert.deepEqual(parseTermsArgs(['revise', 'api-key']), {
      kind: 'run',
      argv: ['revise', 'api-key'],
      readsStdin: true,
      needsVale: false,
    })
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

describe('mayBeErrorReport', () => {
  it("holds stderr only while it could be the start of nushell's error report", () => {
    assert.equal(mayBeErrorReport(''), true)
    assert.equal(mayBeErrorReport('Err'), true)
    assert.equal(mayBeErrorReport('Error: nu::parser::unknown_flag'), true)
    assert.equal(mayBeErrorReport('Error: \x1b[31mnu::parser::unknown_flag\x1b[0m'), true)
    assert.equal(mayBeErrorReport('promptless-terms lint: checked 1 file'), false)
    assert.equal(mayBeErrorReport('promptless-error: {"code":"not_logged_in"}'), false)
  })
})

describe('nushellParseFailure', () => {
  it('states an argument error on the command line in the words of promptless-terms', () => {
    const report = [
      'Error: nu::parser::unknown_flag',
      '',
      "  x The `promptless-terms-cli.nu list` command doesn't have flag `bogus`.",
      '   ,-[<commandline>:1:11]',
    ].join('\n')
    assert.deepEqual(nushellParseFailure(report, 'list'), {
      kind: 'arguments',
      message: "The `promptless-terms list` command doesn't have flag `bogus`. Run `promptless-terms list --help`.",
    })
  })

  it('reads the colored report with Unicode frames that nushell writes under FORCE_COLOR', () => {
    const report = [
      'Error: \x1b[31mnu::parser::unknown_flag\x1b[0m',
      '',
      "  \x1b[31m×\x1b[0m The `promptless-terms-cli.nu list` command doesn't have flag `bogus`.",
      '   ╭─[\x1b[36;1;4m<commandline>:1:11\x1b[0m]',
    ].join('\n')
    assert.deepEqual(nushellParseFailure(report, 'list'), {
      kind: 'arguments',
      message: "The `promptless-terms list` command doesn't have flag `bogus`. Run `promptless-terms list --help`.",
    })
    const scripts = [
      'Error: \x1b[31mnu::parser::unknown_flag\x1b[0m',
      '',
      "  \x1b[31m×\x1b[0m The `str trim` command doesn't have flag `no-such-flag`.",
      '     ╭─[\x1b[36;1;4m/usr/lib/node_modules/@promptless/cli/nu/promptless-terms.nu:137:42\x1b[0m]',
    ].join('\n')
    assert.equal(nushellParseFailure(scripts, 'list')?.kind, 'scripts')
  })

  it("tells a parse failure in the package's own scripts apart, and ignores other failures", () => {
    // What nushell 0.115.0 reports when a command the module uses doesn't take a flag.
    const report = [
      'Error: nu::parser::unknown_flag',
      '',
      "  x The `str trim` command doesn't have flag `no-such-flag`.",
      '     ,-[/usr/lib/node_modules/@promptless/cli/nu/promptless-terms.nu:137:42]',
    ].join('\n')
    const failure = nushellParseFailure(report, 'list')
    assert.equal(failure?.kind, 'scripts')
    assert.match(failure?.message ?? '', /PROMPTLESS_NU/)
    assert.equal(nushellParseFailure('promptless-error: {"code":"term_not_found","message":"No entry."}', 'get'), null)
  })
})

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { parseSetupArgs } from './args'
import type { SetupArg } from './args'
import { SETUP_COMMAND, SetupPause, buildNextCommand, renderPause, shellQuote } from './pause'

function argsOf(argv: string[]): SetupArg[] {
  const parsed = parseSetupArgs(argv)
  assert.equal(parsed.kind, 'run')
  return parsed.kind === 'run' ? parsed.args : []
}

function nextLine(output: string): string {
  const line = output.split('\n').find((l) => l.startsWith('Next: '))
  assert.ok(line, 'no Next: line')
  return line.slice('Next: '.length)
}

describe('shellQuote', () => {
  it('leaves safe words alone and single-quotes the rest', () => {
    assert.equal(shellQuote('agent@acme.com'), 'agent@acme.com')
    assert.equal(shellQuote('acme/api'), 'acme/api')
    assert.equal(shellQuote('Acme Labs'), "'Acme Labs'")
    assert.equal(shellQuote("O'Brien & Co"), `'O'\\''Brien & Co'`)
  })
})

describe('buildNextCommand', () => {
  it('keeps flag order and appends the missing flag with its placeholder', () => {
    const args = argsOf(['--email', 'agent@acme.com', '--docs-repo=acme/docs', '--source-repo', 'acme/api'])
    assert.equal(
      buildNextCommand(args, { add: { name: '--code', placeholder: '<code>' } }),
      `${SETUP_COMMAND} --email agent@acme.com --docs-repo acme/docs --source-repo acme/api --code <code>`,
    )
  })

  it('quotes values and keeps switches', () => {
    const args = argsOf(['--org-name', 'Acme Labs', '--backfill', '--no-browser'])
    assert.equal(buildNextCommand(args, {}), `${SETUP_COMMAND} --org-name 'Acme Labs' --backfill --no-browser`)
  })

  it('replaces an existing value of the added flag', () => {
    const args = argsOf(['--email', 'a@acme.com', '--code', '11111111', '--backfill'])
    assert.equal(
      buildNextCommand(args, { add: { name: '--code', placeholder: '<code>' } }),
      `${SETUP_COMMAND} --email a@acme.com --backfill --code <code>`,
    )
  })

  it('drops the flags it is told to', () => {
    const args = argsOf(['--email', 'a@acme.com', '--code', '11111111', '--docs-repo', 'acme/docs'])
    assert.equal(buildNextCommand(args, { drop: ['--code'] }), `${SETUP_COMMAND} --email a@acme.com --docs-repo acme/docs`)
  })
})

describe('renderPause', () => {
  const args = argsOf(['--email', 'a@acme.com', '--code', '11111111', '--docs-repo', 'acme/docs'])

  it('prints the needs and then the Next: line last', () => {
    const output = renderPause(new SetupPause(['first', 'second']), args, false)
    const lines = output.trimEnd().split('\n')
    assert.deepEqual(lines.slice(0, 2), ['first', 'second'])
    assert.equal(lines.length, 3)
    assert.ok(lines[2].startsWith('Next: '))
  })

  it('keeps --email and --code before the key is saved', () => {
    assert.equal(
      nextLine(renderPause(new SetupPause(['x']), args, false)),
      `${SETUP_COMMAND} --email a@acme.com --code 11111111 --docs-repo acme/docs`,
    )
  })

  it('drops --email and --code once the key is saved', () => {
    const paused = new SetupPause(['x'], { add: { name: '--source-repo', placeholder: '<owner/repo>' } })
    assert.equal(
      nextLine(renderPause(paused, args, true)),
      `${SETUP_COMMAND} --docs-repo acme/docs --source-repo <owner/repo>`,
    )
  })
})

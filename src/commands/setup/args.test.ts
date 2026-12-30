import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { parseSetupArgs } from './args'
import { SetupError } from './output'

function flags(argv: string[]) {
  const parsed = parseSetupArgs(argv)
  assert.equal(parsed.kind, 'run')
  return parsed.kind === 'run' ? parsed.flags : null
}

function args(argv: string[]) {
  const parsed = parseSetupArgs(argv)
  return parsed.kind === 'run' ? parsed.args : null
}

function rejects(argv: string[]): void {
  assert.throws(
    () => parseSetupArgs(argv),
    (err) => err instanceof SetupError && err.code === 'bad_arguments',
  )
}

describe('parseSetupArgs', () => {
  it('defaults to merge triggers, an opened browser, and no overrides', () => {
    assert.deepEqual(flags([]), {
      org: null,
      docsRepo: null,
      sourceRepos: [],
      triggerOn: ['merge'],
      email: null,
      code: null,
      orgName: null,
      browser: false,
      openBrowser: true,
      backfill: false,
      ycCode: false,
      applyYC: null,
      skipYC: false,
    })
  })

  it('reads every flag in both value forms and repeats --source-repo', () => {
    assert.deepEqual(
      flags([
        '--org=org_1',
        '--docs-repo',
        'acme/docs',
        '--source-repo',
        'acme/api',
        '--source-repo=acme/web',
        '--trigger-on',
        'opened,merge',
        '--trigger-on=merge',
        '--email',
        ' Dev@Acme.com ',
        '--code=48291374',
        '--org-name',
        'Acme Labs',
        '--no-browser',
        '--backfill',
      ]),
      {
        org: 'org_1',
        docsRepo: 'acme/docs',
        sourceRepos: ['acme/api', 'acme/web'],
        triggerOn: ['opened', 'merge'],
        email: 'dev@acme.com',
        code: '48291374',
        orgName: 'Acme Labs',
        browser: false,
        openBrowser: false,
        backfill: true,
        ycCode: false,
        applyYC: null,
        skipYC: false,
      },
    )
  })

  it('keeps the YC proof out of command arguments', () => {
    for (const argv of [['--yc-code', 'private'], ['--yc-code=private'], ['--apply-yc', 'private']]) {
      assert.throws(() => parseSetupArgs(argv), (err) => err instanceof SetupError && !err.message.includes('private'))
    }
    rejects(['--skip-yc', '--yc-code'])
    rejects(['--skip-yc', '--apply-yc', 'org_a:99'])
  })

  it('reads --browser', () => {
    assert.equal(flags(['--browser'])?.browser, true)
  })

  it('keeps every flag in order with values as given', () => {
    assert.deepEqual(args(['--email=Dev@Acme.com', '--backfill', '--source-repo', 'acme/api', '--source-repo=acme/web']), [
      { name: '--email', value: 'Dev@Acme.com' },
      { name: '--backfill', value: null },
      { name: '--source-repo', value: 'acme/api' },
      { name: '--source-repo', value: 'acme/web' },
    ])
  })

  it('returns help for -h and --help', () => {
    assert.deepEqual(parseSetupArgs(['--org', 'x', '-h']), { kind: 'help' })
    assert.deepEqual(parseSetupArgs(['--help']), { kind: 'help' })
  })

  it('rejects unknown flags, missing values, bad repositories, and bad events', () => {
    rejects(['--ci'])
    rejects(['--org'])
    rejects(['--org', '--backfill'])
    rejects(['--docs-repo='])
    rejects(['--docs-repo', 'not-a-repo'])
    rejects(['--source-repo', 'https://github.com/acme/api'])
    rejects(['--trigger-on', 'closed'])
    rejects(['--new-account'])
  })

  it('rejects a malformed email and a code that is not eight digits', () => {
    rejects(['--email', 'dev'])
    rejects(['--email', 'dev@localhost'])
    rejects(['--email', 'a@b@acme.com'])
    rejects(['--email', `${'a'.repeat(250)}@acme.com`])
    rejects(['--email', 'dev@acme.com', '--code', '482913'])
    rejects(['--email', 'dev@acme.com', '--code', '4829137'])
    rejects(['--email', 'dev@acme.com', '--code', '482913745'])
    rejects(['--email', 'dev@acme.com', '--code', '4829137a'])
  })

  it('leaves a bad --code value out of the error', () => {
    assert.throws(
      () => parseSetupArgs(['--email', 'dev@acme.com', '--code', '4829 1374']),
      (err) => err instanceof SetupError && !err.message.includes('4829'),
    )
  })

  it('trims --org-name and rejects a blank or over-long one', () => {
    assert.equal(flags(['--org-name', '  Acme Docs  '])?.orgName, 'Acme Docs')
    rejects(['--org-name', '   '])
    rejects(['--org-name', 'a'.repeat(101)])
  })

  it('rejects --code without --email', () => {
    rejects(['--code', '48291374'])
  })

  it('rejects --browser with --email or --code', () => {
    rejects(['--browser', '--email', 'dev@acme.com'])
    rejects(['--email', 'dev@acme.com', '--code', '48291374', '--browser'])
  })
})

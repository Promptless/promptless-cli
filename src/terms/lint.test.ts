// promptless-terms lint end to end: the launcher runs the nushell CLI in a real Git repository,
// against a local fake of the Promptless API that serves a TBX term base. Vale and manni are
// real. See test-support.ts.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { ERROR_LINE_PREFIX } from '../lib/errors'
import { resolveNu } from '../lib/nu'
import { nuDirectory } from './launcher'
import {
  FakePromptless,
  entry,
  errorCode,
  git,
  jsonLines,
  repository,
  runSummary,
  summary,
  tbx,
  warnings,
  write,
} from './test-support'
import type { Alert } from './test-support'

/** sign in for every collection, API key for acme/docs only, and webhook for another collection. */
const TERM_BASE = tbx(
  entry('sign-in', 'sign in', ['login']),
  entry('api-key', 'API key', [], { collections: ['acme/docs'] }),
  entry('webhook', 'webhook', ['web hook'], { collections: ['acme/other'] }),
)

const alerts = (stdout: string): Alert[] => jsonLines<Alert>(stdout)

/**
 * A docs repository whose `main` has docs/guide.md and docs/notes.txt, with a `change` branch
 * checked out that commits an edit to the guide, stages none, leaves an unstaged edit, and adds
 * an untracked page.
 */
function docsRepository(origin: string | null): string {
  const repo = mkdtempSync(join(tmpdir(), 'docs-repo-'))
  git(repo, 'init', '--quiet', '--initial-branch=main')
  if (origin !== null) git(repo, 'remote', 'add', 'origin', origin)
  write(repo, 'docs/guide.md', '# Guide\n\nAn old login line stays as it is.\n\nThe api key goes here.\n\nThird.\n')
  write(repo, 'docs/notes.txt', 'plain text\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '--quiet', '-m', 'Start')
  git(repo, 'switch', '--quiet', '-c', 'change')
  write(repo, 'docs/guide.md', '# Guide\n\nAn old login line stays as it is.\n\nThe api key goes here.\n\nPlease login first.\n')
  write(repo, 'docs/notes.txt', 'plain text with a login\n')
  git(repo, 'commit', '--quiet', '-am', 'Change')
  // Unstaged: the branch also changes the line after the title.
  write(
    repo,
    'docs/guide.md',
    '# Guide\n\nAdd a web hook.\nAn old login line stays as it is.\n\nThe api key goes here.\n\nPlease login first.\n',
  )
  write(repo, 'docs/new.mdx', '# New\n\nSet the api key.\n')
  return repo
}

describe('promptless-terms lint', () => {
  const api = new FakePromptless(TERM_BASE)
  const run = (argv: string[], cwd: string, env: NodeJS.ProcessEnv = {}) => api.run(['lint', ...argv], cwd, env)

  before(() => api.start())
  after(() => api.stop())

  it("reports the alerts on the branch's changed lines, for the collection origin names", async () => {
    const repo = docsRepository('git@github.com:Acme/Docs.git')
    const result = await run(['--base', 'main'], join(repo, 'docs'))

    assert.equal(result.code, 3, result.stderr)
    assert.equal(api.exports.at(-1), '?format=tbx3&review_status=approved')
    // The unchanged login and api key lines, the .txt file, and acme/other's web hook are left out.
    assert.deepEqual(summary(alerts(result.stdout)), [
      'docs/guide.md:8 Terms.Deprecated login',
      'docs/new.mdx:3 Terms.Casing api key',
    ])
    assert.deepEqual(alerts(result.stdout)[1], {
      file: 'docs/new.mdx',
      line: 3,
      column: 9,
      severity: 'error',
      check: 'Terms.Casing',
      message: "Use 'API key' instead of 'api key'.",
      match: 'api key',
    })
    assert.deepEqual(runSummary(result.stderr), {
      mode: 'standalone',
      config: null,
      terms: 'standalone',
      collection: 'acme/docs',
      entries: 2,
      files: 2,
      lines: 5,
      alerts: 2,
      errors: 1,
      next: 'promptless-terms vale-sync --help',
      configs: [{ config: null, mode: 'standalone', terms: 'standalone', files: 2 }],
    })
  })

  it('reports every line with --all-lines, and every entry with --collection ""', async () => {
    const repo = docsRepository('https://github.com/acme/docs.git')
    const allLines = await run(['--base', 'main', '--all-lines'], repo)
    const everyEntry = await run(['--base', 'main', '--collection', ''], repo)

    assert.deepEqual(summary(alerts(allLines.stdout)), [
      'docs/guide.md:4 Terms.Deprecated login',
      'docs/guide.md:6 Terms.Casing api key',
      'docs/guide.md:8 Terms.Deprecated login',
      'docs/new.mdx:3 Terms.Casing api key',
    ])
    assert.deepEqual(summary(alerts(everyEntry.stdout)), [
      'docs/guide.md:3 Terms.Deprecated web hook',
      'docs/guide.md:8 Terms.Deprecated login',
      'docs/new.mdx:3 Terms.Casing api key',
    ])
  })

  it('checks the files it is given whole, and leaves out entries for a collection without an origin', async () => {
    const repo = docsRepository(null)
    const result = await run(['docs/guide.md', 'docs/notes.txt'], repo)

    assert.equal(result.code, 3, result.stderr)
    assert.deepEqual(summary(alerts(result.stdout)), [
      'docs/guide.md:3 Terms.Deprecated web hook',
      'docs/guide.md:4 Terms.Deprecated login',
      'docs/guide.md:6 Terms.Casing api key',
      'docs/guide.md:8 Terms.Deprecated login',
    ])
    assert.match(result.stderr, /skipped docs\/notes\.txt/)
    assert.deepEqual(
      [runSummary(result.stderr).collection, runSummary(result.stderr).entries, runSummary(result.stderr).lines],
      [null, 3, null],
    )
  })

  it('looks for neither tool when the term base has no approved entries, no file changed, or the arguments are wrong', async () => {
    const repo = docsRepository('git@github.com:acme/docs.git')
    const { env, cache } = api.withoutTools()
    api.termBase = tbx()
    const empty = await run(['--base', 'main'], repo, env)
    api.termBase = TERM_BASE
    const usage = await run([], repo, env)
    git(repo, 'add', '.')
    git(repo, 'commit', '--quiet', '-m', 'Commit the rest')
    const unchanged = await run(['--base', 'HEAD'], repo, env)

    assert.deepEqual([empty.code, empty.stdout], [0, ''])
    assert.match(empty.stderr, /no approved entries/)
    assert.deepEqual([unchanged.code, unchanged.stdout], [0, ''])
    assert.match(unchanged.stderr, /no changed files/)
    assert.deepEqual([usage.code, errorCode(usage.stderr)], [2, 'bad_arguments'])
    assert.deepEqual(readdirSync(cache), [])
  })

  it('reports each failure as its error line and exit code', async () => {
    const repo = docsRepository('git@github.com:acme/docs.git')
    const outside = mkdtempSync(join(tmpdir(), 'not-a-repo-'))
    const results = await Promise.all([
      run(['--base', 'main'], outside),
      run(['--base', 'no-such-branch'], repo),
      run([], repo),
      run(['--base', 'main', 'docs/guide.md'], repo),
      run(['docs'], repo),
      run(['--base', 'main', '--format', 'yaml'], repo),
      run(['--base', 'main', '--format', 'github'], repo),
      run(['--base', 'main', '--bogus'], repo),
      run(['--base', 'main'], repo, { PROMPTLESS_VALE: '/nonexistent/vale' }),
      run(['--base', 'main'], repo, api.withoutTools().env),
      run(['--base', 'main'], repo, { FAKE_SIGNED_OUT: '1' }),
    ])

    assert.deepEqual(
      results.map((result) => [result.code, errorCode(result.stderr)]),
      [
        [1, 'not_a_git_repo'],
        [1, 'unknown_base_ref'],
        [2, 'bad_arguments'],
        [2, 'bad_arguments'],
        [2, 'bad_arguments'],
        [2, 'bad_arguments'],
        [2, 'bad_arguments'],
        [2, 'bad_arguments'],
        [1, 'vale_unavailable'],
        [1, 'manni_unavailable'],
        [1, 'not_logged_in'],
      ],
    )
    for (const result of results) {
      assert.equal(result.stderr.split('\n').filter((line) => line.startsWith(`${ERROR_LINE_PREFIX} `)).length, 1, result.stderr)
    }
  })
})

/**
 * A docs repository with its own Vale config, whose style Acme flags "simply" and whose
 * CHANGELOG.md section opts out, on a `change` branch that adds lines with a term to avoid, a
 * miscased term, and "simply", to docs/guide.md and to CHANGELOG.md.
 */
function valeRepository(): string {
  const repo = repository({
    '.vale.ini': 'StylesPath = styles\n\n[*.md]\nBasedOnStyles = Acme\n\n[CHANGELOG.md]\nBasedOnStyles =\n',
    'styles/Acme/Simply.yml': 'extends: existence\nmessage: "Don\'t write \'%s\'."\nlevel: error\ntokens:\n  - simply\n',
    'docs/guide.md': '# Guide\n\nAn old login line stays as it is.\n',
    'CHANGELOG.md': '# Changes\n',
  })
  git(repo, 'switch', '--quiet', '-c', 'change')
  write(repo, 'docs/guide.md', '# Guide\n\nAn old login line stays as it is.\n\nSimply login with your api key.\n')
  write(repo, 'CHANGELOG.md', '# Changes\n\nSimply login with your api key.\n')
  return repo
}

describe('promptless-terms lint with your Vale setup', () => {
  const api = new FakePromptless(TERM_BASE)
  const run = (argv: string[], cwd: string, env: NodeJS.ProcessEnv = {}) => api.run(['lint', ...argv], cwd, env)

  before(() => api.start())
  after(() => api.stop())

  it('checks the term base alone without a synced Terms style, and names the vale-sync command to run next', async () => {
    const repo = valeRepository()
    const result = await run(['--base', 'main'], repo)

    assert.equal(result.code, 3, result.stderr)
    // Without your config, Vale checks CHANGELOG.md too, and your Acme rule doesn't run.
    assert.deepEqual(summary(alerts(result.stdout)), [
      'CHANGELOG.md:3 Terms.Deprecated login',
      'CHANGELOG.md:3 Terms.Casing api key',
      'docs/guide.md:5 Terms.Deprecated login',
      'docs/guide.md:5 Terms.Casing api key',
    ])
    assert.deepEqual(
      warnings(result.stderr).map((warning) => [warning.code, warning.next]),
      [['terms_style_not_synced', 'promptless-terms vale-sync --dry-run']],
    )
    assert.deepEqual(
      [runSummary(result.stderr).mode, runSummary(result.stderr).config, runSummary(result.stderr).next],
      ['standalone', '.vale.ini', 'promptless-terms vale-sync --dry-run'],
    )
    assert.equal(git(repo, 'status', '--porcelain'), ' M CHANGELOG.md\n M docs/guide.md\n')
  })

  it("runs Vale with your config once vale-sync wrote the Terms style, and keeps only the Terms alerts", async () => {
    const repo = valeRepository()
    const synced = await api.run(['vale-sync', '--yes'], repo)
    const result = await run(['--base', 'main'], repo)
    const config = readFileSync(join(repo, '.vale.ini'), 'utf8')
    write(repo, '.vale.ini', config.replace('BasedOnStyles = Acme, Terms\n', 'BasedOnStyles = Acme, Terms\nTerms.Deprecated = error\n'))
    const leveled = await run(['docs/guide.md', '--format', 'json'], repo)

    assert.equal(synced.code, 0, synced.stderr)
    assert.equal(result.code, 3, result.stderr)
    // Your config opts CHANGELOG.md out, and lint leaves out your own Acme.Simply alerts.
    assert.deepEqual(summary(alerts(result.stdout)), ['docs/guide.md:5 Terms.Deprecated login', 'docs/guide.md:5 Terms.Casing api key'])
    assert.deepEqual(warnings(result.stderr), [])
    assert.deepEqual(
      [runSummary(result.stderr).mode, runSummary(result.stderr).terms, runSummary(result.stderr).next],
      ['vale_config', 'synced', 'vale .'],
    )
    // A Terms level in your config applies.
    assert.equal(leveled.code, 3, leveled.stderr)
    assert.deepEqual(
      alerts(leveled.stdout).map((alert) => [alert.line, alert.check, alert.severity]),
      [
        [3, 'Terms.Deprecated', 'error'],
        [5, 'Terms.Deprecated', 'error'],
        [5, 'Terms.Casing', 'error'],
      ],
    )
  })

  it('checks with the current term base when the synced Terms style is out of date, and says so', async () => {
    const repo = valeRepository()
    await api.run(['vale-sync', '--yes'], repo)
    api.termBase = tbx(entry('sign-in', 'sign in', ['login', 'log in']), entry('key', 'key', ['api key']))
    const result = await run(['--base', 'main'], repo)
    api.termBase = TERM_BASE

    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(summary(alerts(result.stdout)), ['docs/guide.md:5 Terms.Deprecated login', 'docs/guide.md:5 Terms.Deprecated api key'])
    assert.deepEqual(
      warnings(result.stderr).map((warning) => [warning.code, warning.next]),
      [['terms_style_stale', 'promptless-terms vale-sync --dry-run']],
    )
    assert.equal(runSummary(result.stderr).terms, 'fresh_render')
    assert.match(readFileSync(join(repo, 'styles/Terms/Casing.yml'), 'utf8'), /API key/)
  })

  it('checks the term base alone when your own style is named Terms, and says why', async () => {
    const repo = valeRepository()
    write(repo, 'styles/Terms/Jargon.yml', 'extends: existence\nmessage: x\ntokens: [synergy]\n')
    const result = await run(['--base', 'main'], repo)

    assert.equal(result.code, 3, result.stderr)
    assert.deepEqual(
      warnings(result.stderr).map((warning) => [warning.code, warning.next]),
      [['terms_style_name_taken', null]],
    )
    assert.equal(runSummary(result.stderr).mode, 'standalone')
  })

  it('needs a credential even with a synced Terms style', async () => {
    const repo = valeRepository()
    await api.run(['vale-sync', '--yes'], repo)
    const result = await run(['--base', 'main'], repo, { FAKE_SIGNED_OUT: '1' })

    assert.deepEqual([result.code, errorCode(result.stderr)], [1, 'not_logged_in'])
  })

  it('checks every changed file with the Vale config found from the working directory, as vale run from there does', async () => {
    const config = (level: string) => `StylesPath = styles\n\n[*.md]\nBasedOnStyles = Vale\nTerms.Deprecated = ${level}\n`
    const repo = repository({
      '.vale.ini': config('error'),
      'styles/.gitkeep': '',
      'docs/.vale.ini': config('suggestion'),
      'docs/styles/.gitkeep': '',
    })
    const top = await api.run(['vale-sync', '--execute'], repo)
    const docs = await api.run(['vale-sync', '--execute'], join(repo, 'docs'))
    git(repo, 'add', '.')
    git(repo, 'commit', '--quiet', '-m', 'Sync')
    git(repo, 'switch', '--quiet', '-c', 'change')
    for (const page of ['docs/guide.md', 'notes/todo.md']) write(repo, page, '# Page\n\nPlease login first.\n')
    const fromTop = await run(['--base', 'main'], repo)
    const fromDocs = await run(['--base', 'main'], join(repo, 'docs'))

    assert.deepEqual([top.code, docs.code], [0, 0], top.stderr + docs.stderr)
    assert.deepEqual([fromTop.code, fromDocs.code], [3, 0], fromTop.stderr + fromDocs.stderr)
    // The working directory's config sets the level for every file, docs/guide.md included from the top.
    assert.deepEqual(
      [fromTop, fromDocs].map((result) => alerts(result.stdout).map((alert) => [alert.file, alert.severity])),
      [
        [
          ['docs/guide.md', 'error'],
          ['notes/todo.md', 'error'],
        ],
        [
          ['docs/guide.md', 'suggestion'],
          ['notes/todo.md', 'suggestion'],
        ],
      ],
    )
    assert.deepEqual(
      [fromTop, fromDocs].map((result) => {
        const { configs, next } = runSummary(result.stderr)
        return { configs, next }
      }),
      [
        { configs: [{ config: '.vale.ini', mode: 'vale_config', terms: 'synced', files: 2 }], next: 'vale .' },
        { configs: [{ config: 'docs/.vale.ini', mode: 'vale_config', terms: 'synced', files: 2 }], next: 'vale .' },
      ],
    )
  })

  it("checks each changed file with its nearest Vale config when the working directory has none, and a file under none with the term base alone", async () => {
    const config = (level: string) => `StylesPath = styles\n\n[*.md]\nBasedOnStyles = Vale\nTerms.Deprecated = ${level}\n`
    const repo = repository({
      'docs/.vale.ini': config('error'),
      'docs/styles/.gitkeep': '',
      'site/.vale.ini': config('suggestion'),
      'site/styles/.gitkeep': '',
    })
    const docs = await api.run(['vale-sync', '--execute'], join(repo, 'docs'))
    const site = await api.run(['vale-sync', '--execute'], join(repo, 'site'))
    git(repo, 'add', '.')
    git(repo, 'commit', '--quiet', '-m', 'Sync')
    git(repo, 'switch', '--quiet', '-c', 'change')
    for (const page of ['docs/guide.md', 'site/index.md', 'notes/todo.md']) write(repo, page, '# Page\n\nPlease login first.\n')
    const result = await run(['--base', 'main'], repo)

    assert.deepEqual([docs.code, site.code], [0, 0], docs.stderr + site.stderr)
    assert.equal(result.code, 3, result.stderr)
    // Each config's level for Terms.Deprecated applies to its own files, and Terms' own level to the rest.
    assert.deepEqual(
      alerts(result.stdout).map((alert) => [alert.file, alert.check, alert.severity]),
      [
        ['docs/guide.md', 'Terms.Deprecated', 'error'],
        ['notes/todo.md', 'Terms.Deprecated', 'warning'],
        ['site/index.md', 'Terms.Deprecated', 'suggestion'],
      ],
    )
    assert.deepEqual(warnings(result.stderr), [])
    const { mode, config: shown, terms, configs, next } = runSummary(result.stderr)
    assert.deepEqual(
      { mode, config: shown, terms, configs, next },
      {
        mode: 'mixed',
        config: null,
        terms: 'mixed',
        configs: [
          { config: 'docs/.vale.ini', mode: 'vale_config', terms: 'synced', files: 1 },
          { config: 'site/.vale.ini', mode: 'vale_config', terms: 'synced', files: 1 },
          { config: null, mode: 'standalone', terms: 'standalone', files: 1 },
        ],
        next: 'cd docs && vale .',
      },
    )
  })

  it('warns for each Vale config without the Terms style, naming it in the vale-sync command to run', async () => {
    const config = 'StylesPath = styles\n\n[*.md]\nBasedOnStyles = Vale\n'
    const repo = repository({ 'docs/.vale.ini': config, 'docs/styles/.gitkeep': '', 'site/.vale.ini': config, 'site/styles/.gitkeep': '' })
    const synced = await api.run(['vale-sync', '--execute'], join(repo, 'docs'))
    git(repo, 'switch', '--quiet', '-c', 'change')
    write(repo, 'docs/guide.md', '# Guide\n\nPlease login first.\n')
    write(repo, 'site/index.md', '# Site\n\nPlease login first.\n')
    const result = await run(['--base', 'main'], repo)

    assert.equal(synced.code, 0, synced.stderr)
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(summary(alerts(result.stdout)), ['docs/guide.md:3 Terms.Deprecated login', 'site/index.md:3 Terms.Deprecated login'])
    assert.deepEqual(
      warnings(result.stderr).map((warning) => [warning.code, warning.next]),
      [['terms_style_not_synced', 'promptless-terms vale-sync --config site/.vale.ini --dry-run']],
    )
    const found = runSummary(result.stderr)
    assert.deepEqual(
      [found.mode, found.terms, found.next, (found.configs as { mode: string }[]).map((group) => group.mode)],
      ['mixed', 'mixed', 'promptless-terms vale-sync --config site/.vale.ini --dry-run', ['vale_config', 'standalone']],
    )
  })

  it('leaves out the note to set up Vale when other changed files have a Vale config', async () => {
    const repo = repository({ 'docs/.vale.ini': 'StylesPath = styles\n\n[*.md]\nBasedOnStyles = Vale\n', 'docs/styles/.gitkeep': '' })
    const synced = await api.run(['vale-sync', '--execute'], join(repo, 'docs'))
    git(repo, 'add', '.')
    git(repo, 'commit', '--quiet', '-m', 'Sync')
    git(repo, 'switch', '--quiet', '-c', 'change')
    write(repo, 'notes/todo.md', '# To do\n\nPlease login first.\n')
    const alone = await run(['--base', 'main'], repo)
    write(repo, 'docs/guide.md', '# Guide\n\nPlease login first.\n')
    const mixed = await run(['--base', 'main'], repo)
    const notes = (stderr: string) => stderr.split('\n').filter((line) => line.startsWith('promptless-terms lint: '))

    assert.equal(synced.code, 0, synced.stderr)
    // Each report is the line that says what lint checked and one note on what to do next.
    assert.deepEqual([notes(alone.stderr).length, notes(mixed.stderr).length], [2, 2], alone.stderr + mixed.stderr)
    assert.notDeepEqual(notes(alone.stderr)[1], notes(mixed.stderr)[1])
  })

  it('quotes a Vale config path with a space in the commands it names', async () => {
    const repo = repository({ "user's guide/.vale.ini": 'StylesPath = styles\n\n[*.md]\nBasedOnStyles = Vale\n', "user's guide/styles/.gitkeep": '' })
    git(repo, 'switch', '--quiet', '-c', 'change')
    write(repo, "user's guide/intro.md", '# Intro\n\nPlease login first.\n')
    const unsynced = await run(['--base', 'main'], repo)
    const synced = await api.run(['vale-sync', '--execute', '--config', "user's guide/.vale.ini"], repo)
    const checked = await run(['--base', 'main'], repo)

    assert.equal(synced.code, 0, synced.stderr)
    assert.deepEqual(
      [warnings(unsynced.stderr).map((warning) => warning.next), runSummary(unsynced.stderr).next],
      [["promptless-terms vale-sync --config 'user'\\''s guide/.vale.ini' --dry-run"], "promptless-terms vale-sync --config 'user'\\''s guide/.vale.ini' --dry-run"],
    )
    assert.equal(runSummary(checked.stderr).next, "cd 'user'\\''s guide' && vale .")
  })

  it("warns when your vocabulary accepts a term to avoid, which Vale then never reports", async () => {
    const repo = repository({
      '.vale.ini': 'StylesPath = styles\nVocab = Acme\n\n[*.md]\nBasedOnStyles = Vale\n',
      'styles/config/vocabularies/Acme/accept.txt': 'Acme\nlogin\n',
    })
    const synced = await api.run(['vale-sync', '--execute'], repo)
    git(repo, 'switch', '--quiet', '-c', 'change')
    write(repo, 'docs/guide.md', '# Guide\n\nPlease login with your api key.\n')
    const result = await run(['--base', 'main'], repo)

    assert.equal(synced.code, 0, synced.stderr)
    assert.equal(result.code, 3, result.stderr)
    assert.deepEqual(summary(alerts(result.stdout)), ['docs/guide.md:3 Terms.Casing api key'])
    assert.deepEqual(
      warnings(result.stderr).map((warning) => [warning.code, warning.next]),
      [['vocab_accepts_avoided_term', 'promptless-terms vale-sync --dry-run']],
    )
    assert.equal(runSummary(result.stderr).mode, 'vale_config')
  })

  it('warns once for each Vale config whose vocabulary accepts a term to avoid, when configs share that vocabulary', async () => {
    const config = 'StylesPath = ../styles\nVocab = Acme\n\n[*.md]\nBasedOnStyles = Vale\n'
    const repo = repository({ 'docs/.vale.ini': config, 'site/.vale.ini': config, 'styles/config/vocabularies/Acme/accept.txt': 'login\n' })
    const docs = await api.run(['vale-sync', '--execute'], join(repo, 'docs'))
    const site = await api.run(['vale-sync', '--execute'], join(repo, 'site'))
    git(repo, 'add', '.')
    git(repo, 'commit', '--quiet', '-m', 'Sync')
    git(repo, 'switch', '--quiet', '-c', 'change')
    write(repo, 'docs/guide.md', '# Guide\n\nPlease login first.\n')
    write(repo, 'site/index.md', '# Site\n\nPlease login first.\n')
    const result = await run(['--base', 'main'], repo)

    assert.deepEqual([docs.code, site.code, result.code], [0, 0, 0], docs.stderr + site.stderr + result.stderr)
    const found = warnings(result.stderr)
    assert.deepEqual(
      [found.map((warning) => [warning.code, warning.next]), new Set(found.map((warning) => warning.message)).size],
      [
        [
          ['vocab_accepts_avoided_term', 'promptless-terms vale-sync --config docs/.vale.ini --dry-run'],
          ['vocab_accepts_avoided_term', 'promptless-terms vale-sync --config site/.vale.ini --dry-run'],
        ],
        2,
      ],
    )
  })

  it('makes the vale-sync preview the next step when your vocabulary accepts a term to avoid, rather than a vale run that hides it', async () => {
    const config = 'StylesPath = styles\nVocab = Acme\n\n[*.md]\nBasedOnStyles = Vale\n'
    const repo = repository({
      'docs/.vale.ini': config,
      'docs/styles/config/vocabularies/Acme/accept.txt': 'login\n',
      'site/.vale.ini': config,
      'site/styles/config/vocabularies/Acme/accept.txt': 'Acme\n',
    })
    const docs = await api.run(['vale-sync', '--execute'], join(repo, 'docs'))
    const site = await api.run(['vale-sync', '--execute'], join(repo, 'site'))
    git(repo, 'switch', '--quiet', '-c', 'change')
    write(repo, 'docs/guide.md', '# Guide\n\nPlease login first.\n')
    const alone = await run(['--base', 'main'], repo)
    write(repo, 'site/index.md', '# Site\n\nPlease login first.\n')
    const both = await run(['--base', 'main'], repo)

    assert.deepEqual([docs.code, site.code], [0, 0], docs.stderr + site.stderr)
    assert.deepEqual(
      [runSummary(alone.stderr).next, runSummary(both.stderr).next],
      ['promptless-terms vale-sync --config docs/.vale.ini --dry-run', 'promptless-terms vale-sync --config docs/.vale.ini --dry-run'],
    )
  })

  it('suggests vale-sync without asking to write on a terminal', async () => {
    const repo = valeRepository()
    const result = await api.runInTerminal(['lint', '--base', 'main'], repo, [['[y/N]', 'n']])
    assert.equal(result.code, 3, result.stdout)
    assert.match(result.stdout, /vale-sync --execute/)
    assert.doesNotMatch(result.stdout, /\[y\/N\]/)
    assert.equal(git(repo, 'status', '--porcelain'), ' M CHANGELOG.md\n M docs/guide.md\n')
  })
})

describe('lint.nu', () => {
  let nu: string

  before(async () => {
    nu = await resolveNu()
  })

  /** Evaluate `expression` with lint.nu imported and return its value, written as JSON. */
  function evaluate(expression: string): unknown {
    const stdout = execFileSync(nu, ['--no-config-file', '-c', `use ${nuDirectory()}lint.nu; ${expression} | to json --raw`], {
      encoding: 'utf8',
    })
    return JSON.parse(stdout)
  }

  it("reads the lines each file's hunks add or change from git diff -U0", () => {
    const diff = [
      'diff --git a/docs/a.md b/docs/a.md',
      '--- a/docs/a.md',
      '+++ b/docs/a.md',
      '@@ -3 +3 @@ title',
      '-old',
      '+new',
      '@@ -10,0 +11,3 @@',
      '+++ an added line that reads like a header',
      '+b',
      '+c',
      '@@ -20,2 +22,0 @@',
      '-gone',
      '-gone',
      'diff --git "a/we\\"ird.md" "b/we\\"ird.md"',
      '--- "a/we\\"ird.md"',
      '+++ "b/we\\"ird.md"',
      '@@ -1 +1,2 @@',
      '-x',
      '+y',
      '+z',
      'diff --git a/my doc.md b/my doc.md',
      '--- a/my doc.md\t',
      '+++ b/my doc.md\t',
      '@@ -2,0 +3 @@',
      '+w',
      'diff --git "a/sp \\"q.md" "b/sp \\"q.md"',
      '--- "a/sp \\"q.md"\t',
      '+++ "b/sp \\"q.md"\t',
      '@@ -1 +1 @@',
      '-v',
      '+u',
      '',
    ].join('\n')
    writeFileSync(join(tmpdir(), 'lint-test.diff'), diff)

    assert.deepEqual(evaluate(`open --raw ${join(tmpdir(), 'lint-test.diff')} | lint diff-ranges`), [
      {
        file: 'docs/a.md',
        ranges: [
          { start: 3, end: 3 },
          { start: 11, end: 13 },
        ],
      },
      { file: 'we"ird.md', ranges: [{ start: 1, end: 2 }] },
      { file: 'my doc.md', ranges: [{ start: 3, end: 3 }] },
      { file: 'sp "q.md', ranges: [{ start: 1, end: 1 }] },
    ])
  })

  it("maps Vale's JSON output to rows, keeping the alerts on changed lines and every alert of a new file", () => {
    const vale = {
      'a.md': [
        { Line: 40, Span: [1, 7], Severity: 'error', Check: 'Terms.Lowercase', Message: 'Lowercase.', Match: 'Sign In' },
        { Line: 3, Span: [8, 12], Severity: 'warning', Check: 'Terms.Deprecated', Message: 'Use sign in.', Match: 'login' },
      ],
      'new.md': [{ Line: 9, Span: [2, 4], Severity: 'suggestion', Check: 'Terms.X', Message: 'Hm.', Match: 'abc' }],
    }
    const changed = "[[file ranges]; ['a.md' [{start: 1, end: 3}]] ['new.md' null]]"

    assert.deepEqual(evaluate(`'${JSON.stringify(vale)}' | from json | lint alerts ${changed}`), [
      { file: 'a.md', line: 3, column: 8, severity: 'warning', check: 'Terms.Deprecated', message: 'Use sign in.', match: 'login' },
      { file: 'new.md', line: 9, column: 2, severity: 'suggestion', check: 'Terms.X', message: 'Hm.', match: 'abc' },
    ])
    assert.equal((evaluate(`'${JSON.stringify(vale)}' | from json | lint alerts null`) as unknown[]).length, 3)
    assert.deepEqual(evaluate('{} | lint alerts null'), [])
  })

  it('names the collection a remote URL names, as Promptless names collections', () => {
    const remotes = [
      'git@github.com:acme/docs.git',
      'https://token@gitlab.com/group/sub/project.git/',
      'ssh://git@github.com:22/acme/docs',
      '/srv/git/docs.git',
      'file:///srv/git/acme/docs',
    ]
    assert.deepEqual(
      remotes.map((url) => evaluate(`{name: (lint remote-collection '${url}')}`)),
      [{ name: 'acme/docs' }, { name: 'group/sub/project' }, { name: 'acme/docs' }, { name: null }, { name: null }],
    )
  })
})

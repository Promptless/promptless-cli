// promptless-terms vale-sync end to end: the launcher runs the nushell CLI in temporary Git
// repositories with their own Vale configs, against a local fake of the Promptless API that
// serves a TBX term base. Vale and manni are real. See test-support.ts.

import assert from 'node:assert/strict'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { FakePromptless, entry, errorCode, git, repository, tbx, warnings, write } from './test-support'

/** allowlist (also safelist) avoids whitelist, sign in avoids login, GitHub, and single sign-on with its acronym SSO. */
const TERM_BASE = tbx(
  entry('allowlist', 'allowlist', ['whitelist'], { admitted: ['safelist'] }),
  entry('sign-in', 'sign in', ['login']),
  entry('github', 'GitHub', []),
  entry('sso', 'single sign-on', [], { admitted: ['SSO'] }),
)

const CONFIG = 'StylesPath = styles\nVocab = Acme\n\n[*.md]\nBasedOnStyles = Vale, Acme\n\n[CHANGELOG.md]\nBasedOnStyles =\n'

/**
 * A rule for each case of the conflict table: a pair that contradicts an entry, one that
 * duplicates one, one whose suggestion an entry avoids, one that only differs in case from an
 * entry, a pair no entry names, a pattern, and an existence rule that flags an approved term.
 */
const RULES = {
  'styles/Acme/Words.yml': [
    'extends: substitution',
    'message: "Use %s instead of %s."',
    'level: error',
    'swap:',
    '  allowlist: whitelist',
    '  login: sign in',
    '  blocklist: denylist',
    '  github: Github',
    '  dropdown: drop-down list',
    "  '(?:foo|bar)': baz",
    '',
  ].join('\n'),
  'styles/Acme/Banned.yml': ['extends: existence', 'message: "Don\'t use %s."', 'level: error', 'tokens:', '  - safelist', ''].join('\n'),
  'styles/config/vocabularies/Acme/accept.txt': 'Github\nwhitelist\nAcme\n',
  'styles/config/vocabularies/Acme/reject.txt': 'allowlist\n',
}

/** Rules and a vocabulary with nothing that overlaps the term base but a duplicate pair. */
const NO_CONFLICTS = {
  'styles/Acme/Words.yml': 'extends: substitution\nmessage: "Use %s."\nswap:\n  login: sign in\n',
  'styles/config/vocabularies/Acme/accept.txt': 'Acme\n',
}

interface Plan {
  entry_changes: { added: unknown[]; removed: unknown[]; changed: unknown[] }
  current: boolean
  rules_current: boolean
  would_write: string[]
  would_remove: string[]
  config_changes: unknown[]
  tracked_by_git: boolean
  conflicts: { code: string; blocks: boolean; file: string; line: number; message: string }[]
  warnings: { code: string; message: string; next: string | null }[]
  blocked: boolean
  applied: boolean
}

/** The paths Git reports as changed or untracked, which is what a command wrote. */
function changed(repo: string): string[] {
  return git(repo, 'status', '--porcelain', '--untracked-files=all')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => line.slice(3))
}

describe('promptless-terms vale-sync', () => {
  const api = new FakePromptless(TERM_BASE)
  const sync = (argv: string[], cwd: string, env: NodeJS.ProcessEnv = {}) => api.run(['vale-sync', ...argv], cwd, env)
  const plan = async (repo: string, ...argv: string[]): Promise<Plan> => {
    const result = await sync(['--dry-run', '--format', 'json', ...argv], repo)
    assert.equal(result.code, 0, result.stderr)
    return JSON.parse(result.stdout) as Plan
  }

  before(() => api.start())
  after(() => api.stop())

  it('plans the files, the config change, and every overlap with your rules as one JSON object, and writes nothing', async () => {
    const repo = repository({ '.vale.ini': CONFIG, ...RULES })
    const result = await sync(['--dry-run', '--format', 'json'], repo)

    assert.equal(result.code, 0, result.stderr)
    const found = JSON.parse(result.stdout)
    assert.deepEqual(
      { ...found, conflicts: found.conflicts.map((conflict: Plan['conflicts'][number]) => ({ ...conflict, message: typeof conflict.message })) },
      {
        config: '.vale.ini',
        styles_path: 'styles',
        collection: 'acme/docs',
        entries: 4,
        current: false,
        rules_current: false,
        would_write: [
          'styles/Terms/Casing.yml',
          'styles/Terms/Deprecated.yml',
          'styles/Terms/Lowercase.yml',
          'styles/Terms/SSO.yml',
          'styles/Terms/.promptless-terms.json',
        ],
        would_remove: [],
        config_changes: [{ section: '*.md', key: 'BasedOnStyles', from: 'Vale, Acme', to: 'Vale, Acme, Terms', line: 5 }],
        applied: false,
        tracked_by_git: false,
        conflicts: [
          {
            code: 'contradicting_rule',
            blocks: true,
            rule: 'Acme.Banned',
            file: 'styles/Acme/Banned.yml',
            line: 5,
            theirs: { avoid: 'safelist', use: null },
            term_base: { term_id: 'allowlist', use: 'allowlist', avoid: null },
            message: 'string',
          },
          {
            code: 'contradicting_rule',
            blocks: true,
            rule: 'Acme.Words',
            file: 'styles/Acme/Words.yml',
            line: 5,
            theirs: { avoid: 'allowlist', use: 'whitelist' },
            term_base: { term_id: 'allowlist', use: 'allowlist', avoid: null },
            message: 'string',
          },
          {
            code: 'duplicate_rule',
            blocks: false,
            rule: 'Acme.Words',
            file: 'styles/Acme/Words.yml',
            line: 6,
            theirs: { avoid: 'login', use: 'sign in' },
            term_base: { term_id: 'sign-in', use: 'sign in', avoid: 'login' },
            message: 'string',
          },
          {
            code: 'contradicting_rule',
            blocks: true,
            rule: 'Acme.Words',
            file: 'styles/Acme/Words.yml',
            line: 8,
            theirs: { avoid: 'github', use: 'Github' },
            term_base: { term_id: 'github', use: 'GitHub', avoid: null },
            message: 'string',
          },
          {
            code: 'vocab_casing_differs',
            blocks: false,
            rule: null,
            file: 'styles/config/vocabularies/Acme/accept.txt',
            line: 1,
            term: 'Github',
            term_base: { term_id: 'github', use: 'GitHub', avoid: null },
            message: 'string',
          },
          {
            code: 'vocab_accepts_avoided_term',
            blocks: false,
            rule: null,
            file: 'styles/config/vocabularies/Acme/accept.txt',
            line: 2,
            term: 'whitelist',
            term_base: { term_id: 'allowlist', use: 'allowlist', avoid: 'whitelist' },
            message: 'string',
          },
          {
            code: 'contradicting_rule',
            blocks: true,
            rule: 'Vale.Avoid',
            file: 'styles/config/vocabularies/Acme/reject.txt',
            line: 1,
            term: 'allowlist',
            term_base: { term_id: 'allowlist', use: 'allowlist', avoid: null },
            message: 'string',
          },
        ],
        // blocklist → denylist and dropdown → drop-down list name no entry.
        entry_changes: { added: found.entry_changes.added, changed: [], removed: [] },
        deleted: [],
        proposable: {
          pairs: 2,
          rules: [
            { file: 'styles/Acme/Words.yml', line: 7, avoid: 'blocklist', use: 'denylist', exact: true },
            { file: 'styles/Acme/Words.yml', line: 9, avoid: 'dropdown', use: 'drop-down list', exact: true },
          ],
        },
        not_compared: { rules: 1, files: ['styles/Acme/Words.yml'] },
        warnings: [
          { code: 'section_opted_out', message: found.warnings[0].message, next: null },
          { code: 'terms_style_untracked', message: found.warnings[1].message, next: null },
        ],
        blocked: true,
      },
    )
    assert.deepEqual(changed(repo), [])
  })

  it('refuses to write with --yes while a rule contradicts an entry, and writes with --allow-conflicts', async () => {
    const repo = repository({ '.vale.ini': CONFIG, ...RULES })
    const refused = await sync(['--yes'], repo)
    const refusedChanges = changed(repo)
    const allowed = await sync(['--yes', '--allow-conflicts'], repo)

    assert.deepEqual([refused.code, errorCode(refused.stderr), refusedChanges], [1, 'terms_conflicts', []])
    assert.match(JSON.parse(refused.stderr.split('promptless-error: ')[1]).message, /Acme\.Banned.*Acme\.Words.*Vale\.Avoid/s)
    assert.equal(allowed.code, 0, allowed.stderr)
    assert.equal(allowed.stdout, '')
    assert.deepEqual(changed(repo).sort(), [
      '.vale.ini',
      'styles/Terms/.promptless-terms.json',
      'styles/Terms/Casing.yml',
      'styles/Terms/Deprecated.yml',
      'styles/Terms/Lowercase.yml',
      'styles/Terms/SSO.yml',
    ])
    assert.equal(readFileSync(join(repo, '.vale.ini'), 'utf8'), CONFIG.replace('BasedOnStyles = Vale, Acme\n', 'BasedOnStyles = Vale, Acme, Terms\n'))
    assert.deepEqual(
      warnings(allowed.stderr).map((warning) => warning.code),
      [
        'contradicting_rule',
        'contradicting_rule',
        'duplicate_rule',
        'contradicting_rule',
        'vocab_casing_differs',
        'vocab_accepts_avoided_term',
        'contradicting_rule',
        'section_opted_out',
        'terms_style_untracked',
      ],
    )
  })

  it('marks the style as its own, so --check and a second sync see it as current until the term base changes', async () => {
    const repo = repository({ '.vale.ini': CONFIG, ...NO_CONFLICTS })
    const written = await sync(['--yes'], repo)
    const marker = JSON.parse(readFileSync(join(repo, 'styles/Terms/.promptless-terms.json'), 'utf8'))
    git(repo, 'add', '.')
    git(repo, 'commit', '--quiet', '-m', 'Sync')
    const check = await sync(['--check'], repo)
    const again = await sync(['--yes', '--format', 'json'], repo)
    api.termBase = tbx(entry('allowlist', 'allowlist', ['whitelist']), entry('sign-in', 'sign in', ['log in']))
    const stale = await sync(['--check'], repo)
    const stalePlan = await plan(repo)
    const updated = await sync(['--yes'], repo)
    const current = await sync(['--check'], repo)
    api.termBase = TERM_BASE

    assert.equal(written.code, 0, written.stderr)
    assert.deepEqual(Object.keys(marker), ['generated_by', 'manni', 'collection', 'entries', 'rules_sha256', 'rule_hashes', 'snapshot', 'synced_at'])
    assert.deepEqual([marker.generated_by, marker.collection, marker.entries], ['promptless-terms vale-sync', 'acme/docs', 4])
    assert.deepEqual([check.code, again.code, JSON.parse(again.stdout).current, JSON.parse(again.stdout).applied], [0, 0, true, false])
    assert.equal(stalePlan.entry_changes.changed.length, 2)
    assert.equal(stalePlan.entry_changes.removed.length, 2)
    assert.equal(stale.code, 3, stale.stderr)
    assert.deepEqual([stalePlan.current, stalePlan.rules_current, stalePlan.would_remove], [false, false, ['styles/Terms/Casing.yml', 'styles/Terms/SSO.yml']])
    assert.equal(updated.code, 0, updated.stderr)
    assert.deepEqual(readdirSync(join(repo, 'styles/Terms')).sort(), ['.promptless-terms.json', 'Deprecated.yml', 'Lowercase.yml'])
    assert.equal(current.code, 0, current.stderr)
  })

  it('--check exits 3 when a section that names styles lacks Terms, and needs a credential', async () => {
    const repo = repository({ '.vale.ini': CONFIG, ...NO_CONFLICTS })
    await sync(['--yes'], repo)
    write(repo, '.vale.ini', `${CONFIG}\n[docs/*.md]\nBasedOnStyles = Acme\n`)
    const check = await sync(['--check'], repo)
    const signedOut = await sync(['--check'], repo, { FAKE_SIGNED_OUT: '1' })

    assert.equal(check.code, 3, check.stderr)
    assert.deepEqual([signedOut.code, errorCode(signedOut.stderr)], [1, 'not_logged_in'])
  })

  it('reports and protects a generated file someone edited', async () => {
    const repo = repository({ '.vale.ini': CONFIG, ...NO_CONFLICTS })
    await sync(['--yes'], repo)
    const generated = readFileSync(join(repo, 'styles/Terms/Deprecated.yml'), 'utf8')
    write(repo, 'styles/Terms/Deprecated.yml', `${generated}  extra: words\n`)
    const edited = await plan(repo)
    const overwritten = await sync(['--yes'], repo)

    assert.deepEqual([edited.current, edited.warnings.map((warning) => warning.code)], [false, ['section_opted_out', 'terms_style_edited', 'terms_style_untracked']])
    assert.equal(errorCode(overwritten.stderr), 'terms_style_name_taken')
    assert.equal(readFileSync(join(repo, 'styles/Terms/Deprecated.yml'), 'utf8'), `${generated}  extra: words\n`)
  })

  it('compares a team-owned Terms style without taking it over', async () => {
    const repo = repository({
      '.vale.ini': CONFIG.replace('Vale, Acme', 'Vale, Acme, Terms'),
      ...NO_CONFLICTS,
      'styles/Terms/Custom.yml': RULES['styles/Acme/Words.yml'],
      'styles/Terms/.promptless-terms.json': '{}',
    })
    const deletion = { label: 'denylist', avoided_terms: ['blocklist'], actor_kind: 'user', actor_id: 'u1', deleted_at: '2026-12-12T00:00:00Z' }
    api.deleted = [{ ...deletion, collections: ['another'] }, { ...deletion, collections: [], actor_id: 'u2' }]
    try {
      const result = await plan(repo)
      assert.deepEqual([result.would_write, result.config_changes, result.blocked], [[], [], true])
      const output = await sync(['--dry-run', '--format', 'table'], repo)
      assert.match(output.stdout, /Terms\/Custom.yml:7 still enforces blocklist → denylist, deleted by user u2 on 2026-12-12/)
      assert.match(output.stdout, /dropdown → drop-down list is missing/)
      assert.doesNotMatch(output.stdout, /blocklist → denylist is missing/)
      const proposal = await api.run(['propose', '--from-vale', '--dry-run'], repo)
      assert.equal(proposal.code, 0, proposal.stderr)
      assert.deepEqual(JSON.parse(proposal.stdout), { label: 'drop-down list', hidden_labels: ['dropdown'], write_id: null })
      assert.deepEqual(changed(repo), [])
    } finally {
      api.deleted = []
    }
  })

  it('removes the final generated rules while preserving a team file in the same directory', async () => {
    const repo = repository({ '.vale.ini': CONFIG, ...NO_CONFLICTS })
    assert.equal((await sync(['--yes'], repo)).code, 0)
    write(repo, 'styles/Terms/Local.yml', NO_CONFLICTS['styles/Acme/Words.yml'])
    api.termBase = tbx()
    try {
      const preview = await sync(['--dry-run', '--format', 'table'], repo)
      assert.match(preview.stdout, /Remove login → sign in/, preview.stderr)
      const result = await sync(['--yes'], repo)
      assert.equal(result.code, 0, result.stderr)
      assert.deepEqual(readdirSync(join(repo, 'styles/Terms')).sort(), ['.promptless-terms.json', 'Local.yml'])
      assert.equal((await plan(repo)).current, true)
    } finally {
      api.termBase = TERM_BASE
    }
  })

  it('refuses a style or package of your own named Terms, and writes nothing', async () => {
    const own = repository({ '.vale.ini': CONFIG, 'styles/Terms/Jargon.yml': 'extends: existence\nmessage: x\ntokens: [synergy]\n' })
    const packaged = repository({ '.vale.ini': `Packages = Google, https://example.com/Terms.zip\n${CONFIG}` })
    const results = await Promise.all([sync(['--yes'], own), sync(['--dry-run'], packaged)])

    assert.deepEqual(
      results.map((result) => [result.code, errorCode(result.stderr)]),
      [
        [1, 'terms_style_name_taken'],
        [1, 'terms_style_name_taken'],
      ],
    )
    assert.match(JSON.parse(results[0].stderr.split('promptless-error: ')[1]).message, /styles\/Terms/)
    assert.deepEqual([changed(own), changed(packaged)], [[], []])
  })

  it('adds a StylesPath to a config without one, and writes into the --styles-path you name', async () => {
    const config = '[*.md]\nBasedOnStyles = Vale\n'
    const defaulted = repository({ '.vale.ini': config })
    const named = repository({ 'docs/.vale.ini': config, 'docs/guide.md': '# Guide\n' })
    const defaultedRun = await sync(['--yes'], defaulted)
    const namedRun = await sync(['--yes', '--styles-path', 'vale'], join(named, 'docs'))

    assert.equal(defaultedRun.code, 0, defaultedRun.stderr)
    assert.equal(readFileSync(join(defaulted, '.vale.ini'), 'utf8'), 'StylesPath = .vale/styles\n\n[*.md]\nBasedOnStyles = Vale, Terms\n')
    assert.ok(existsSync(join(defaulted, '.vale/styles/Terms/Casing.yml')))
    assert.equal(namedRun.code, 0, namedRun.stderr)
    assert.ok(existsSync(join(named, 'docs/vale/Terms/Casing.yml')))
  })

  it('adds Terms to every section that names styles, and leaves sections that opt files out', async () => {
    const repo = repository({ '.vale.ini': '[*]\nBasedOnStyles = Vale\n\n[docs/api/*.md]\nBasedOnStyles = Vale, Terms\n\n[*.txt]\nBasedOnStyles = \n' })
    const found = await plan(repo, '--styles-path', 'styles')

    assert.deepEqual(found.config_changes, [
      { section: null, key: 'StylesPath', from: null, to: 'styles', line: null },
      { section: '*', key: 'BasedOnStyles', from: 'Vale', to: 'Vale, Terms', line: 2 },
    ])
    assert.deepEqual(
      found.warnings.map((warning) => warning.code),
      ['section_opted_out', 'terms_style_untracked'],
    )
  })

  it('says when Git ignores the styles, and leaves .gitignore alone', async () => {
    const repo = repository({ '.vale.ini': CONFIG, '.gitignore': 'styles/*\n!styles/Acme/\n', ...NO_CONFLICTS })
    const found = await plan(repo)
    const written = await sync(['--yes'], repo)

    assert.deepEqual([found.tracked_by_git, found.warnings.map((warning) => warning.code)], [false, ['section_opted_out', 'terms_style_gitignored']])
    assert.equal(written.code, 0, written.stderr)
    assert.ok(existsSync(join(repo, 'styles/Terms/Casing.yml')))
    assert.deepEqual(changed(repo), ['.vale.ini'])
    assert.equal(readFileSync(join(repo, '.gitignore'), 'utf8'), 'styles/*\n!styles/Acme/\n')
  })

  it('acts on the config Vale finds from the working directory, or --config, and names the others', async () => {
    const sdk = Object.fromEntries(Object.entries(NO_CONFLICTS).map(([path, content]) => [`sdk/${path}`, content]))
    const repo = repository({ '.vale.ini': CONFIG, ...NO_CONFLICTS, 'sdk/.vale.ini': CONFIG, ...sdk })
    const fromTop = await plan(repo)
    const fromSdk = await plan(join(repo, 'sdk'))
    const named = await plan(repo, '--config', 'sdk/.vale.ini')

    const others = (found: Plan) => found.warnings.find((warning) => warning.code === 'several_vale_configs')
    assert.deepEqual(
      [fromTop, fromSdk, named].map((found) => [(found as unknown as { config: string }).config, others(found)?.next]),
      [
        ['.vale.ini', 'promptless-terms vale-sync --config sdk/.vale.ini --dry-run'],
        ['sdk/.vale.ini', 'promptless-terms vale-sync --config .vale.ini --dry-run'],
        ['sdk/.vale.ini', 'promptless-terms vale-sync --config .vale.ini --dry-run'],
      ],
    )
  })

  it('refuses to write a config that links outside the repository, warns in every preview, and leaves its target alone', async () => {
    const shared = mkdtempSync(join(tmpdir(), 'shared-vale-'))
    write(shared, '.vale.ini', CONFIG)
    const repo = repository(NO_CONFLICTS)
    symlinkSync(join(shared, '.vale.ini'), join(repo, '.vale.ini'))
    git(repo, 'add', '.vale.ini')
    git(repo, 'commit', '--quiet', '-m', 'Link the shared config')
    const refused = await Promise.all([sync(['--execute'], repo), sync(['--yes', '--config', '.vale.ini'], repo)])
    const previews = await Promise.all([sync(['--dry-run'], repo), sync([], repo), sync(['--check'], repo)])
    const proposal = await api.run(['propose', '--from-vale', '--dry-run'], repo)

    assert.deepEqual(
      refused.map((result) => [result.code, errorCode(result.stderr)]),
      Array(2).fill([1, 'config_outside_repo']),
    )
    // --check exits 3 for a plan that isn't current, as for any blocked plan.
    assert.deepEqual(
      previews.map((result) => [result.code, warnings(result.stderr).map((warning) => warning.code)]),
      [
        [0, ['config_outside_repo']],
        [0, ['config_outside_repo']],
        [3, ['config_outside_repo']],
      ],
    )
    const preview = JSON.parse(previews[0].stdout) as Plan
    assert.deepEqual([preview.blocked, preview.warnings[0].code, preview.config_changes.length], [true, 'config_outside_repo', 1])
    assert.deepEqual([proposal.code, warnings(proposal.stderr).map((warning) => warning.code)], [0, ['config_outside_repo']])
    assert.equal(readFileSync(join(shared, '.vale.ini'), 'utf8'), CONFIG)
    assert.deepEqual(readdirSync(shared), ['.vale.ini'])
    assert.deepEqual(changed(repo), [])
  })

  it('refuses to write a config that reaches outside the repository through a chain of links or a linked directory, and warns in a preview', async () => {
    const shared = mkdtempSync(join(tmpdir(), 'shared-vale-'))
    write(shared, '.vale.ini', CONFIG)
    const chained = repository(NO_CONFLICTS)
    mkdirSync(join(chained, 'vale'))
    symlinkSync(join(shared, '.vale.ini'), join(chained, 'vale/acme.ini'))
    symlinkSync('vale/acme.ini', join(chained, '.vale.ini'))
    const linked = repository(NO_CONFLICTS)
    symlinkSync(shared, join(linked, 'linked'))
    const results = await Promise.all([sync(['--execute'], chained), sync(['--execute', '--config', 'linked/.vale.ini'], linked)])
    // The config's StylesPath leads to the folder beside it, outside the repository too.
    const previews = await Promise.all([
      sync(['--dry-run', '--format', 'json', '--config', 'linked/.vale.ini'], linked),
      sync(['--check', '--config', 'linked/.vale.ini'], linked),
    ])

    assert.deepEqual(
      results.map((result) => [result.code, errorCode(result.stderr)]),
      Array(2).fill([1, 'config_outside_repo']),
    )
    assert.deepEqual(
      previews.map((result) => [result.code, warnings(result.stderr).map((warning) => warning.code)]),
      [
        [0, ['config_outside_repo', 'styles_path_outside_repo']],
        [3, ['config_outside_repo', 'styles_path_outside_repo']],
      ],
    )
    const preview = JSON.parse(previews[0].stdout) as Plan
    assert.deepEqual([preview.blocked, preview.conflicts], [true, []])
    assert.equal(readFileSync(join(shared, '.vale.ini'), 'utf8'), CONFIG)
    assert.deepEqual(readdirSync(shared), ['.vale.ini'])
  })

  it('edits the target of a config that links inside the repository, and resolves StylesPath from the link as Vale does', async () => {
    const repo = repository({ 'vale/acme.ini': CONFIG, ...NO_CONFLICTS })
    symlinkSync('vale/acme.ini', join(repo, '.vale.ini'))
    const preview = await plan(repo)
    const written = await sync(['--execute'], repo)

    assert.deepEqual([(preview as unknown as { config: string }).config, preview.config_changes.length], ['.vale.ini', 1])
    assert.equal(written.code, 0, written.stderr)
    assert.ok(lstatSync(join(repo, '.vale.ini')).isSymbolicLink())
    assert.equal(readFileSync(join(repo, 'vale/acme.ini'), 'utf8'), CONFIG.replace('BasedOnStyles = Vale, Acme\n', 'BasedOnStyles = Vale, Acme, Terms\n'))
    assert.ok(existsSync(join(repo, 'styles/Terms/Casing.yml')))
    assert.equal((await plan(repo)).current, true)
  })

  it('refuses to write a config that paths in different directories read, when its StylesPath leads them to different folders', async () => {
    const config = '[*.md]\nBasedOnStyles = Vale\n'
    const repo = repository({ '.vale.ini': config, 'docs/a.md': '# A\n' })
    symlinkSync('../.vale.ini', join(repo, 'docs/.vale.ini'))
    git(repo, 'add', 'docs/.vale.ini')
    git(repo, 'commit', '--quiet', '-m', 'Share the config with docs')
    const refused = await Promise.all([sync(['--execute', '--config', 'docs/.vale.ini'], repo), sync(['--execute'], repo)])
    const previews = await Promise.all([sync(['--dry-run', '--format', 'json', '--config', 'docs/.vale.ini'], repo), sync(['--check'], join(repo, 'docs'))])

    assert.deepEqual(
      refused.map((result) => [result.code, errorCode(result.stderr)]),
      Array(2).fill([1, 'shared_config_styles_path']),
    )
    assert.deepEqual(
      previews.map((result) => [result.code, warnings(result.stderr).map((warning) => warning.code)]),
      [
        [0, ['shared_config_styles_path']],
        [3, ['shared_config_styles_path']],
      ],
    )
    const preview = JSON.parse(previews[0].stdout) as Plan
    assert.deepEqual([preview.blocked, preview.warnings[0].code], [true, 'shared_config_styles_path'])
    assert.equal(readFileSync(join(repo, '.vale.ini'), 'utf8'), config)
    assert.deepEqual([existsSync(join(repo, '.vale')), existsSync(join(repo, 'docs/.vale'))], [false, false])
    assert.deepEqual(changed(repo), [])
  })

  it('writes a config that paths in different directories read, when its StylesPath leads each to the same folder', async () => {
    const repo = repository({ '.vale.ini': CONFIG, ...NO_CONFLICTS, 'docs/a.md': '# A\n' })
    symlinkSync('../.vale.ini', join(repo, 'docs/.vale.ini'))
    symlinkSync('../styles', join(repo, 'docs/styles'))
    git(repo, 'add', 'docs')
    git(repo, 'commit', '--quiet', '-m', 'Share the config and styles with docs')
    const written = await sync(['--execute', '--config', 'docs/.vale.ini'], repo)

    assert.equal(written.code, 0, written.stderr)
    assert.equal(readFileSync(join(repo, '.vale.ini'), 'utf8'), CONFIG.replace('BasedOnStyles = Vale, Acme\n', 'BasedOnStyles = Vale, Acme, Terms\n'))
    assert.ok(existsSync(join(repo, 'styles/Terms/Casing.yml')))
    assert.deepEqual([(await plan(repo)).current, (await plan(join(repo, 'docs'))).current], [true, true])
  })

  it('keeps the comments, order, and repeated keys of your config, and edits it once', async () => {
    const config = [
      '# Acme Vale setup',
      'StylesPath = styles ; shared with the site',
      'Vocab = Acme',
      '',
      '[*.md]',
      'BasedOnStyles = Vale',
      'BasedOnStyles = Acme # house style',
      'Acme.Words = warning',
      '',
      '; release notes',
      '[CHANGELOG.md]',
      'BasedOnStyles =',
      '',
    ].join('\n')
    const repo = repository({ '.vale.ini': config, ...NO_CONFLICTS })
    const first = await sync(['--yes'], repo)
    const again = await plan(repo)

    assert.equal(first.code, 0, first.stderr)
    assert.equal(readFileSync(join(repo, '.vale.ini'), 'utf8'), config.replace('Acme # house style', 'Acme, Terms # house style'))
    assert.deepEqual([again.current, again.config_changes], [true, []])
    assert.deepEqual(readdirSync(join(repo, 'styles')).sort(), ['Acme', 'Terms', 'config'])
  })

  it('matches case as Vale does: by case unless a rule sets ignorecase', async () => {
    const byCase = {
      'styles/Acme/Banned.yml': 'extends: existence\nmessage: "%s"\ntokens:\n  - github\n',
      'styles/config/vocabularies/Acme/reject.txt': 'github\n',
    }
    const anyCase = {
      'styles/Acme/Banned.yml': 'extends: existence\nmessage: "%s"\nignorecase: true\ntokens:\n  - github\n',
      'styles/config/vocabularies/Acme/accept.txt': 'Acme\n',
    }
    const found = await Promise.all([repository({ '.vale.ini': CONFIG, ...byCase }), repository({ '.vale.ini': CONFIG, ...anyCase })].map((repo) => plan(repo)))

    assert.deepEqual(
      found.map((each) => each.conflicts.map((conflict) => `${conflict.code} ${conflict.file}`)),
      [[], ['contradicting_rule styles/Acme/Banned.yml']],
    )
  })

  it('refuses a Terms directory of your own in the --styles-path you name, and writes nothing', async () => {
    const repo = repository({ '.vale.ini': '[*.md]\nBasedOnStyles = Vale\n', '.vale/styles/Terms/Jargon.yml': 'extends: existence\nmessage: x\ntokens: [synergy]\n' })
    const result = await sync(['--yes'], repo)

    assert.deepEqual([result.code, errorCode(result.stderr)], [1, 'terms_style_name_taken'])
    assert.deepEqual(changed(repo), [])
  })

  it('leaves the Terms style and the config as they were when a write fails', async () => {
    const repo = repository({ '.vale.ini': CONFIG, ...NO_CONFLICTS })
    await sync(['--yes'], repo)
    write(repo, '.vale.ini', `${CONFIG}\n[docs/*.md]\nBasedOnStyles = Acme\n`)
    const before = readdirSync(join(repo, 'styles/Terms')).map((file) => [file, readFileSync(join(repo, 'styles/Terms', file), 'utf8')])
    api.termBase = tbx(entry('allowlist', 'allowlist', ['whitelist']), entry('sign-in', 'sign in', ['log in']))
    // The config is written beside itself first, which a read-only repository directory refuses.
    chmodSync(repo, 0o555)
    const failed = await sync(['--yes'], repo).finally(() => chmodSync(repo, 0o755))
    api.termBase = TERM_BASE

    assert.deepEqual([failed.code, errorCode(failed.stderr)], [1, 'internal_error'])
    assert.deepEqual(readdirSync(join(repo, 'styles/Terms')).map((file) => [file, readFileSync(join(repo, 'styles/Terms', file), 'utf8')]), before)
    assert.deepEqual(readdirSync(join(repo, 'styles')).sort(), ['Acme', 'Terms', 'config'])
    assert.equal(readFileSync(join(repo, '.vale.ini'), 'utf8'), `${CONFIG}\n[docs/*.md]\nBasedOnStyles = Acme\n`)
  })

  it('previews by default on a terminal and in a pipe, and writes only on explicit execution', async () => {
    const repo = repository({ '.vale.ini': CONFIG, ...NO_CONFLICTS })
    const terminal = await api.runInTerminal(['vale-sync'], repo, [['[y/N]', 'n']])
    assert.equal(terminal.code, 0, terminal.stdout)
    assert.match(terminal.stdout, /No files changed.*vale-sync --execute/)
    assert.doesNotMatch(terminal.stdout, /\[y\/N\]/)
    const preview = await sync([], repo)
    assert.equal(preview.code, 0, preview.stderr)
    assert.equal(JSON.parse(preview.stdout).applied, false)
    assert.deepEqual(JSON.parse(preview.stdout), await plan(repo))
    assert.deepEqual(changed(repo), [])

    const applied = await sync(['--execute', '--format', 'json'], repo)
    assert.equal(applied.code, 0, applied.stderr)
    assert.equal(JSON.parse(applied.stdout).applied, true)
    assert.ok(existsSync(join(repo, 'styles/Terms/.promptless-terms.json')))
    assert.equal((await plan(repo)).tracked_by_git, false)
    git(repo, 'add', 'styles/Terms')
    const tracked = await plan(repo)
    assert.equal(tracked.tracked_by_git, true)
    assert.ok(tracked.warnings.some((warning) => warning.code === 'terms_style_tracked'))
  })

  it('reports each failure as its error line and exit code', async () => {
    const repo = repository({ '.vale.ini': CONFIG, ...NO_CONFLICTS })
    const unsynced = repository({ '.vale.ini': CONFIG })
    const bare = repository({ 'docs/guide.md': '# Guide\n' })
    const outside = repository({ '.vale.ini': 'StylesPath = ../shared-styles\n\n[*.md]\nBasedOnStyles = Vale\n' })
    const notRepo = mkdtempSync(join(tmpdir(), 'not-a-repo-'))
    const results = await Promise.all([
      sync(['--execute', '--check'], repo),
      sync(['--dry-run'], bare),
      sync(['--execute'], outside),
      sync(['--dry-run'], notRepo),
      sync(['--dry-run', '--yes'], repo),
      sync(['--dry-run', '--format', 'csv'], repo),
      sync(['--dry-run', '--styles-path', 'elsewhere'], repo),
      sync(['--dry-run', '--config', 'missing.ini'], repo),
      sync(['--dry-run'], repo, { FAKE_SIGNED_OUT: '1' }),
      sync(['--dry-run'], unsynced),
    ])

    assert.deepEqual(
      results.map((result) => [result.code, errorCode(result.stderr)]),
      [
        [2, 'bad_arguments'],
        [1, 'no_vale_config'],
        [1, 'styles_path_outside_repo'],
        [1, 'not_a_git_repo'],
        [2, 'bad_arguments'],
        [2, 'bad_arguments'],
        [2, 'bad_arguments'],
        [2, 'bad_arguments'],
        [1, 'not_logged_in'],
        [1, 'vale_failed'],
      ],
    )
    assert.deepEqual(readdirSync(repo).sort(), ['.git', '.vale.ini', 'styles'])
    assert.deepEqual(changed(repo), [])
    // A preview warns instead, and only --execute refuses.
    const outsidePreview = await sync(['--dry-run', '--format', 'json'], outside)
    assert.deepEqual(
      [outsidePreview.code, warnings(outsidePreview.stderr).map((warning) => warning.code), (JSON.parse(outsidePreview.stdout) as Plan).blocked],
      [0, ['styles_path_outside_repo'], true],
    )
  })
})

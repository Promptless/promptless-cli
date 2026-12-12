// promptless-terms lint end to end: the launcher runs the nushell CLI in a real Git repository,
// against a local fake of the Promptless API that serves a TBX term base, with a fake
// `promptless` on PATH that prints its credential. Vale and manni are real: the launcher uses
// them from PATH, or downloads them into a cache this suite shares, as it does on first use.

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ERROR_LINE_PREFIX } from '../lib/errors'
import { resolveManni } from '../lib/manni'
import { resolveNu } from '../lib/nu'
import { resolveVale } from '../lib/vale'
import { nuDirectory } from './launcher'

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url))
// The launcher runs in the docs repository, where `--import tsx` would not resolve.
const TSX = import.meta.resolve('tsx')

/** A term base as the runtime writes it: TBX-Basic v3, with each limited entry's collection as a projectSubset. */
function tbx(...entries: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<tbx xmlns="urn:iso:std:iso:30042:ed-2" type="TBX-Basic" style="dca" xml:lang="en">
  <tbxHeader><fileDesc><sourceDesc><p>Acme term base</p></sourceDesc></fileDesc></tbxHeader>
  <text>${entries.length > 0 ? `<body>${entries.join('')}</body>` : ''}</text>
</tbx>
`
}

function entry(id: string, preferred: string, deprecated: string[], collections: string[] = []): string {
  const term = (label: string, status: string): string =>
    `<termSec><term>${label}</term><termNote type="administrativeStatus">${status}-admn-sts</termNote></termSec>`
  return `<conceptEntry id="${id}">${collections.map((name) => `<admin type="projectSubset">${name}</admin>`).join('')}
    <langSec xml:lang="en">${term(preferred, 'preferredTerm')}${deprecated.map((label) => term(label, 'deprecatedTerm')).join('')}</langSec>
  </conceptEntry>`
}

/** sign in for every collection, API key for acme/docs only, and webhook for another collection. */
const TERM_BASE = tbx(
  entry('sign-in', 'sign in', ['login']),
  entry('api-key', 'API key', [], ['acme/docs']),
  entry('webhook', 'webhook', ['web hook'], ['acme/other']),
)

interface Run {
  code: number | null
  stdout: string
  stderr: string
}

interface Alert {
  file: string
  line: number
  column: number
  severity: string
  check: string
  message: string
  match: string
}

function alerts(stdout: string): Alert[] {
  return stdout
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line))
}

/** Each alert as `file:line check match`, to compare in one assertion. */
function summary(found: Alert[]): string[] {
  return found.map((alert) => `${alert.file}:${alert.line} ${alert.check} ${alert.match}`)
}

function errorCode(stderr: string): string {
  const line = stderr.split('\n').find((candidate) => candidate.startsWith(`${ERROR_LINE_PREFIX} `))
  assert.ok(line, stderr)
  return JSON.parse(line.slice(ERROR_LINE_PREFIX.length + 1)).code
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Writer', '-c', 'user.email=writer@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8' },
  )
}

function write(repo: string, path: string, content: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), content)
}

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
  let server: Server
  let baseUrl: string
  let bin: string
  let cache: string
  let termBase = TERM_BASE
  const exports: string[] = []

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    for await (const _ of req);
    if (req.headers.authorization !== 'Bearer sk-pl-good') {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      return void res.end(JSON.stringify({ error: 'authentication_failed', message: 'Authentication failed.' }))
    }
    const url = new URL(req.url ?? '/', baseUrl)
    if (req.method === 'GET' && url.pathname === '/v1/term-export') {
      exports.push(url.search)
      res.writeHead(200, { 'Content-Type': 'application/x-tbx+xml' })
      return void res.end(termBase)
    }
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'not_found', message: 'No such route.' }))
  }

  function run(argv: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<Run> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', TSX, MAIN, 'lint', ...argv], {
        cwd,
        env: {
          ...process.env,
          PATH: [bin, process.env.PATH ?? ''].join(delimiter),
          XDG_CACHE_HOME: cache,
          FAKE_API: baseUrl,
          ...env,
        },
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => (stdout += chunk))
      child.stderr.on('data', (chunk) => (stderr += chunk))
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, stdout, stderr }))
      child.stdin.end()
    })
  }

  before(async () => {
    server = createServer((req, res) => void handle(req, res))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    bin = mkdtempSync(join(tmpdir(), 'promptless-bin-'))
    cache = mkdtempSync(join(tmpdir(), 'promptless-cache-'))
    writeFileSync(
      join(bin, 'promptless'),
      `#!/bin/sh
echo "{\\"token\\":\\"sk-pl-good\\",\\"api_base_url\\":\\"$FAKE_API\\",\\"org_id\\":\\"org_1\\",\\"expires_at\\":null}"
`,
    )
    chmodSync(join(bin, 'promptless'), 0o755)
    // Download what isn't on PATH once here, rather than inside the first test's time.
    const env = { ...process.env, XDG_CACHE_HOME: cache }
    await resolveNu({ env })
    await resolveVale({ env })
    resolveManni({ env })
  })

  after(() => {
    server.close()
  })

  it("reports the alerts on the branch's changed lines, for the collection origin names", async () => {
    const repo = docsRepository('git@github.com:Acme/Docs.git')
    const result = await run(['--base', 'main'], join(repo, 'docs'))

    assert.equal(result.code, 3, result.stderr)
    assert.equal(exports.at(-1), '?format=tbx3&review_status=approved')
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
    assert.match(result.stderr, /checked 2 files with the approved entries for the collection acme\/docs\./)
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
    assert.match(result.stderr, /for every collection\./)
  })

  it('writes GitHub Actions annotations', async () => {
    const repo = docsRepository('git@github.com:acme/docs.git')
    const result = await run(['--base', 'main', '--format', 'github'], repo)

    assert.equal(result.code, 3, result.stderr)
    assert.deepEqual(result.stdout.trim().split('\n'), [
      "::warning file=docs/guide.md,line=8,col=8,title=Terms.Deprecated::Use 'sign in' instead of 'login'.",
      "::error file=docs/new.mdx,line=3,col=9,title=Terms.Casing::Use 'API key' instead of 'api key'.",
    ])
  })

  it('exits 0 with a note and runs neither tool when the term base has no approved entries, or no file changed', async () => {
    const repo = docsRepository('git@github.com:acme/docs.git')
    const missing = { PROMPTLESS_VALE: '/nonexistent/vale', PROMPTLESS_MANNI: '/nonexistent/manni' }
    termBase = tbx()
    const empty = await run(['--base', 'main'], repo, missing)
    termBase = TERM_BASE
    git(repo, 'add', '.')
    git(repo, 'commit', '--quiet', '-m', 'Commit the rest')
    const unchanged = await run(['--base', 'HEAD'], repo, missing)

    assert.deepEqual([empty.code, empty.stdout], [0, ''])
    assert.match(empty.stderr, /no approved entries/)
    assert.deepEqual([unchanged.code, unchanged.stdout], [0, ''])
    assert.match(unchanged.stderr, /no changed files/)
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
      run(['--base', 'main', '--bogus'], repo),
      run(['--base', 'main'], repo, { PROMPTLESS_VALE: '/nonexistent/vale' }),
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
        [1, 'vale_unavailable'],
      ],
    )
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

  it('escapes GitHub workflow command data and properties', () => {
    const alert = "[{file: 'a,b.md', line: 1, column: 2, severity: suggestion, check: 'Terms.X', message: \"100%\\nsure: yes\", match: x}]"
    assert.deepEqual(evaluate(`${alert} | lint github-annotations`), [
      '::notice file=a%2Cb.md,line=1,col=2,title=Terms.X::100%25%0Asure: yes',
    ])
  })
})

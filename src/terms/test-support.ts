// What the promptless-terms end-to-end tests share: a TBX term base as the runtime writes it,
// temporary Git repositories, a local fake of the Promptless API that serves the term base, a
// fake `promptless` on PATH that prints its credential, and a way to run the launcher, with
// pipes or in a pseudo-terminal. Vale and manni are real: the launcher uses them from PATH, or
// downloads them into a cache the suite shares, as it does on first use. A run can also go
// without them, to show when it looks for them.

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ERROR_LINE_PREFIX, SUMMARY_LINE_PREFIX, WARNING_LINE_PREFIX } from '../lib/errors'
import { resolveManni } from '../lib/manni'
import { resolveNu } from '../lib/nu'
import { resolveVale } from '../lib/vale'

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url))
// The launcher runs in a docs repository, where `--import tsx` would not resolve.
const TSX = import.meta.resolve('tsx')

/** A term base as the runtime writes it: TBX-Basic v3, with each limited entry's collection as a projectSubset. */
export function tbx(...entries: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<tbx xmlns="urn:iso:std:iso:30042:ed-2" type="TBX-Basic" style="dca" xml:lang="en">
  <tbxHeader><fileDesc><sourceDesc><p>Acme term base</p></sourceDesc></fileDesc></tbxHeader>
  <text>${entries.length > 0 ? `<body>${entries.join('')}</body>` : ''}</text>
</tbx>
`
}

/** One entry: its preferred term, its terms to avoid, its allowed terms, and the collections it is limited to. */
export function entry(
  id: string,
  preferred: string,
  deprecated: string[],
  opts: { collections?: string[]; admitted?: string[] } = {},
): string {
  const term = (label: string, status: string): string =>
    `<termSec><term>${label}</term><termNote type="administrativeStatus">${status}-admn-sts</termNote></termSec>`
  const collections = (opts.collections ?? []).map((name) => `<admin type="projectSubset">${name}</admin>`).join('')
  const admitted = (opts.admitted ?? []).map((label) => term(label, 'admittedTerm')).join('')
  return `<conceptEntry id="${id}">${collections}
    <langSec xml:lang="en">${term(preferred, 'preferredTerm')}${admitted}${deprecated.map((label) => term(label, 'deprecatedTerm')).join('')}</langSec>
  </conceptEntry>`
}

export interface Run {
  code: number | null
  stdout: string
  stderr: string
}

export interface Alert {
  file: string
  line: number
  column: number
  severity: string
  check: string
  message: string
  match: string
}

/** The JSON objects of stdout, one per line. */
export function jsonLines<T>(stdout: string): T[] {
  return stdout
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as T)
}

/** Each alert as `file:line check match`, to compare in one assertion. */
export function summary(found: Alert[]): string[] {
  return found.map((alert) => `${alert.file}:${alert.line} ${alert.check} ${alert.match}`)
}

/** The JSON of each stderr line that starts with `prefix`. */
function prefixed<T>(stderr: string, prefix: string): T[] {
  return stderr
    .split('\n')
    .filter((line) => line.startsWith(`${prefix} `))
    .map((line) => JSON.parse(line.slice(prefix.length + 1)) as T)
}

export function errorCode(stderr: string): string {
  const [line] = prefixed<{ code: string }>(stderr, ERROR_LINE_PREFIX)
  assert.ok(line, stderr)
  return line.code
}

export interface Warning {
  code: string
  message: string
  next: string | null
}

export function warnings(stderr: string): Warning[] {
  return prefixed<Warning>(stderr, WARNING_LINE_PREFIX)
}

/** The `promptless-summary:` line, which must be the last line of stderr. */
export function runSummary(stderr: string): Record<string, unknown> {
  const last = stderr.trimEnd().split('\n').at(-1) ?? ''
  assert.ok(last.startsWith(`${SUMMARY_LINE_PREFIX} `), stderr)
  return JSON.parse(last.slice(SUMMARY_LINE_PREFIX.length + 1))
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=Writer', '-c', 'user.email=writer@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8' },
  )
}

export function write(repo: string, path: string, content: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), content)
}

/** A new Git repository on `main` with `files` committed, and `origin` as its origin remote. */
export function repository(files: Record<string, string>, origin: string | null = 'git@github.com:acme/docs.git'): string {
  const repo = mkdtempSync(join(tmpdir(), 'docs-repo-'))
  git(repo, 'init', '--quiet', '--initial-branch=main')
  if (origin !== null) git(repo, 'remote', 'add', 'origin', origin)
  for (const [path, content] of Object.entries(files)) write(repo, path, content)
  git(repo, 'add', '.')
  git(repo, 'commit', '--quiet', '--allow-empty', '-m', 'Start')
  return repo
}

// Run argv in a pseudo-terminal and answer each prompt: once the output so far shows a prompt's
// text, type its answer. Print the output, and exit with the program's exit code.
const PTY = `
import fcntl, json, os, pty, select, struct, sys, termios
answers, argv = json.loads(sys.argv[1]), sys.argv[2:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 160, 0, 0))
out, seen = b'', 0
while True:
    try:
        ready, _, _ = select.select([fd], [], [], 60)
        if not ready:
            break
        data = os.read(fd, 4096)
    except OSError:
        break
    if not data:
        break
    out += data
    if answers and answers[0][0].encode() in out[seen:]:
        seen = len(out)
        os.write(fd, answers.pop(0)[1].encode() + b'\\r')
_, status = os.waitpid(pid, 0)
sys.stdout.write(out.decode(errors='replace'))
sys.exit(os.waitstatus_to_exitcode(status))
`

/** A fake Promptless API that serves `termBase` as the approved entries, and the launcher to run against it. */
export class FakePromptless {
  termBase: string
  deleted: unknown[] = []
  readonly exports: string[] = []
  private baseUrl = ''
  private bin = ''
  private cache = ''
  private nu = ''
  private stubs = ''
  private server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8').on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      if (req.headers.authorization !== 'Bearer sk-pl-good') {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        return void res.end(JSON.stringify({ error: 'authentication_failed', message: 'Authentication failed.' }))
      }
      const url = new URL(req.url ?? '/', this.baseUrl)
      if (req.method === 'POST' && url.pathname === '/v1/term-proposals' && url.searchParams.get('dry_run') === 'true') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return void res.end(JSON.stringify({ rows: JSON.parse(body), write_id: null }))
      }
      if (req.method === 'GET' && url.pathname === '/v1/term-deletions') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return void res.end(JSON.stringify({ deleted: this.deleted }))
      }
      if (req.method === 'GET' && url.pathname === '/v1/term-export') {
        this.exports.push(url.search)
        res.writeHead(200, { 'Content-Type': 'application/x-tbx+xml' })
        return void res.end(this.termBase)
      }
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'not_found', message: 'No such route.' }))
    })
  })

  constructor(termBase: string) {
    this.termBase = termBase
  }

  /** Listen, and download what isn't on PATH once here, rather than inside the first test's time. */
  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    this.bin = mkdtempSync(join(tmpdir(), 'promptless-bin-'))
    this.cache = mkdtempSync(join(tmpdir(), 'promptless-cache-'))
    // A stand-in for `promptless auth token`: the credential, or the error line of a missing sign-in.
    writeFileSync(
      join(this.bin, 'promptless'),
      `#!/bin/sh
if [ -n "$FAKE_SIGNED_OUT" ]; then
  echo 'promptless-error: {"code":"not_logged_in","message":"No Promptless API key."}' >&2
  exit 1
fi
echo "{\\"token\\":\\"sk-pl-good\\",\\"api_base_url\\":\\"$FAKE_API\\",\\"org_id\\":\\"org_1\\",\\"expires_at\\":null}"
`,
    )
    chmodSync(join(this.bin, 'promptless'), 0o755)
    // Stand-ins for a vale and a manni too old to use and an npm that can't install.
    this.stubs = mkdtempSync(join(tmpdir(), 'promptless-stubs-'))
    for (const name of ['vale', 'manni', 'npm']) {
      writeFileSync(join(this.stubs, name), '#!/bin/sh\nexit 1\n')
      chmodSync(join(this.stubs, name), 0o755)
    }
    const env = { ...process.env, XDG_CACHE_HOME: this.cache }
    this.nu = await resolveNu({ env })
    await resolveVale({ env })
    resolveManni({ env })
  }

  /**
   * The environment of a run on a machine with nushell but no usable Vale, manni, or npm, and the
   * empty cache directory it uses: finding manni fails, and finding either tool writes into the
   * cache.
   */
  withoutTools(): { env: NodeJS.ProcessEnv; cache: string } {
    const cache = mkdtempSync(join(tmpdir(), 'promptless-empty-cache-'))
    return {
      cache,
      env: { PATH: [this.stubs, this.bin, process.env.PATH ?? ''].join(delimiter), XDG_CACHE_HOME: cache, PROMPTLESS_NU: this.nu },
    }
  }

  stop(): void {
    this.server.close()
  }

  private env(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return {
      ...process.env,
      PATH: [this.bin, process.env.PATH ?? ''].join(delimiter),
      XDG_CACHE_HOME: this.cache,
      FAKE_API: this.baseUrl,
      ...env,
    }
  }

  /** Run `promptless-terms <argv>` in `cwd` with pipes for stdin, stdout, and stderr. */
  run(argv: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<Run> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', TSX, MAIN, ...argv], { cwd, env: this.env(env) })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => (stdout += chunk))
      child.stderr.on('data', (chunk) => (stderr += chunk))
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, stdout, stderr }))
      child.stdin.end()
    })
  }

  /**
   * Run `promptless-terms <argv>` in `cwd` in a pseudo-terminal, as a person at a terminal would,
   * answering each prompt in turn: [the prompt's text, the answer]. stdout holds everything the
   * terminal shows, stderr included.
   */
  runInTerminal(argv: string[], cwd: string, answers: [string, string][]): Promise<Run> {
    return new Promise((resolve, reject) => {
      const child = spawn(
        'python3',
        ['-c', PTY, JSON.stringify(answers), process.execPath, '--import', TSX, MAIN, ...argv],
        { cwd, env: this.env({ NO_COLOR: '1' }) },
      )
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => (stdout += chunk))
      child.stderr.on('data', (chunk) => (stderr += chunk))
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, stdout: stdout.replace(/\r\n/g, '\n'), stderr }))
      child.stdin.end()
    })
  }
}

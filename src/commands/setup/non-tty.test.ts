import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test'

import type { DocsCandidate, SetupStatus } from '../../lib/setup-api'
import { offerBackfill } from './backfill'
import { findDocsRepo } from './docs'
import { connectGitHub } from './github'
import type { Session } from './login'
import { SetupPause } from './pause'
import { reviewAndApply } from './review'
import { chooseSourceRepos } from './sources'

// Each screen without a TTY, against a local fake runtime that records the
// requests. A screen either finishes from flags and the only possible answer,
// or pauses naming the flag the next run needs.

const ORG = 'org_abc'

interface Recorded {
  method: string
  path: string
  body: unknown
}

function status(overrides: Partial<SetupStatus> = {}, repos: string[] = ['acme/docs', 'acme/api']): SetupStatus {
  return {
    onboarding_completed: false,
    entitlements: { trial_end: null, card_on_file: false, yc_trial: null },
    yc_pending: false,
    yc: false,
    github: {
      connected: true,
      installations: [
        {
          owner: 'acme',
          repository_selection: 'selected',
          repos: repos.map((full_name) => ({ full_name, default_branch: 'main' })),
        },
      ],
      pending_approval: [],
    },
    doc_collections: [],
    triggers: [],
    ...overrides,
  }
}

const DISCONNECTED: SetupStatus['github'] = { connected: false, installations: [], pending_approval: [] }

function candidate(fullName: string): DocsCandidate {
  return {
    full_name: fullName,
    default_branch: 'main',
    framework: 'mintlify',
    config_path: 'docs.json',
    doc_count: 12,
    proposed_filter: [],
    reason: 'name_match',
  }
}

async function pauseOf(promise: Promise<unknown>): Promise<SetupPause> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  assert.ok(err instanceof SetupPause, `expected a pause, got ${String(err)}`)
  return err
}

describe('setup screens without a TTY', () => {
  let server: Server
  let session: Session
  let recorded: Recorded[] = []
  /** Replies per `METHOD path`, each a queue consumed in order; the last one repeats. */
  let replies: Record<string, unknown[]> = {}

  before(async () => {
    server = createServer((req, res) => {
      let raw = ''
      req.on('data', (chunk: Buffer) => (raw += chunk.toString('utf8')))
      req.on('end', () => {
        const key = `${req.method} ${req.url}`
        recorded.push({ method: req.method ?? '', path: req.url ?? '', body: raw.length > 0 ? JSON.parse(raw) : undefined })
        const queue = replies[key]
        if (queue === undefined || queue.length === 0) {
          res.writeHead(404, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'not_found' }))
          return
        }
        const body = queue.length > 1 ? queue.shift() : queue[0]
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(body))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    session = {
      client: { apiSecret: 'sk-pl-test', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
      email: 'agent@acme.com',
      orgId: ORG,
      orgName: 'Acme',
      orgSelected: false,
    }
  })

  after(() => {
    server.closeAllConnections()
    server.close()
  })

  beforeEach(() => {
    recorded = []
    replies = {}
    mock.method(process.stderr, 'write', () => true)
  })

  afterEach(() => {
    mock.restoreAll()
  })

  const requests = (): string[] => recorded.map((r) => `${r.method} ${r.path}`)

  describe('connectGitHub', () => {
    const statusPath = `GET /organizations/${ORG}/setup/status`

    it('continues when the App is installed', async () => {
      replies[statusPath] = [status()]
      const result = await connectGitHub(session, true, false)
      assert.equal(result.github.connected, true)
      assert.deepEqual(requests(), [statusPath])
    })

    it('prints the install link and pauses for the same command', async () => {
      replies[statusPath] = [status({ github: DISCONNECTED })]
      replies['POST /integrations/github/begin'] = [{ redirect_url: 'https://github.com/apps/promptless/installations/new' }]
      const paused = await pauseOf(connectGitHub(session, true, false))

      assert.deepEqual(paused.change, {})
      assert.ok(paused.needs.some((line) => line.includes('https://github.com/apps/promptless/installations/new')))
      assert.deepEqual(requests(), [statusPath, 'POST /integrations/github/begin'])
    })

    it('re-reads installations from GitHub while an install waits for approval', async () => {
      const pending = { ...DISCONNECTED, pending_approval: [{ github_org_login: 'acme', requested_at: '2026-10-01T00:00:00Z' }] }
      replies[statusPath] = [status({ github: pending }), status()]
      replies['POST /integrations/github/pull'] = [{}]
      const result = await connectGitHub(session, true, false)

      assert.equal(result.github.connected, true)
      assert.deepEqual(requests(), [statusPath, 'POST /integrations/github/pull', statusPath])
    })
  })

  describe('findDocsRepo', () => {
    const candidatesPath = `POST /organizations/${ORG}/setup/docs-candidates`
    const collection = (repo: string) => ({
      repo,
      platform: 'github',
      docs_framework: 'mintlify',
      config_file_path: 'docs.json',
      filter: [],
    })

    it('uses the one existing collection', async () => {
      const choice = await findDocsRepo(session, status({ doc_collections: [collection('acme/docs')] }), null, null, false)
      assert.equal(choice.repo, 'acme/docs')
      assert.equal(choice.existing, true)
      assert.deepEqual(requests(), [])
    })

    it('pauses for --docs-repo with several existing collections', async () => {
      const current = status({ doc_collections: [collection('acme/docs'), collection('acme/handbook')] })
      const paused = await pauseOf(findDocsRepo(session, current, null, null, false))
      assert.deepEqual(paused.change, { add: { name: '--docs-repo', placeholder: '<owner/repo>' } })
      assert.deepEqual(requests(), [])
    })

    it('pauses for --docs-repo when several repositories are installed', async () => {
      replies[candidatesPath] = [{ cwd_repo_installed: true, candidates: [candidate('acme/docs')], analysis_failures: [] }]
      const paused = await pauseOf(findDocsRepo(session, status(), null, null, false))
      assert.deepEqual(paused.change, { add: { name: '--docs-repo', placeholder: '<owner/repo>' } })
      assert.ok(paused.needs.some((line) => line.trim().startsWith('acme/docs')))
      assert.ok(paused.needs.some((line) => line.trim() === 'acme/api'))
    })

    it('uses the only installed repository', async () => {
      replies[candidatesPath] = [{ cwd_repo_installed: true, candidates: [candidate('acme/docs')], analysis_failures: [] }]
      const choice = await findDocsRepo(session, status({}, ['acme/docs']), null, null, false)
      assert.equal(choice.repo, 'acme/docs')
      assert.equal(choice.framework, 'mintlify')
    })

    it('uses --docs-repo', async () => {
      replies[candidatesPath] = [
        { cwd_repo_installed: true, candidates: [candidate('acme/docs'), candidate('acme/handbook')], analysis_failures: [] },
      ]
      const choice = await findDocsRepo(session, status(), 'acme/handbook', null, false)
      assert.equal(choice.repo, 'acme/handbook')
    })
  })

  describe('chooseSourceRepos', () => {
    it('pauses for --source-repo when several repositories are installed', async () => {
      const paused = await pauseOf(chooseSourceRepos(status(), 'acme/docs', false, [], null, false))
      assert.deepEqual(paused.change, { add: { name: '--source-repo', placeholder: '<owner/repo>' } })
    })

    it('uses the only installed repository', async () => {
      assert.deepEqual(await chooseSourceRepos(status({}, ['acme/docs']), 'acme/docs', false, [], null, false), {
        kind: 'new',
        repos: ['acme/docs'],
      })
    })

    it('keeps the one existing trigger', async () => {
      const current = status({ triggers: [{ key: 'source-merges', trigger_type: 'github_pr', repos: ['acme/api'] }] })
      assert.deepEqual(await chooseSourceRepos(current, 'acme/docs', true, [], null, false), {
        kind: 'existing',
        triggerKey: 'source-merges',
        repos: ['acme/api'],
      })
    })
  })

  describe('reviewAndApply', () => {
    it('applies after the dry run without asking', async () => {
      const applyPath = `POST /organizations/${ORG}/setup/apply`
      const result = (dryRun: boolean) => ({
        dry_run: dryRun,
        changed: true,
        yaml: 'doc_collections: {}\n',
        kb_commit_sha: dryRun ? null : 'ab12cd34',
        doc_collection: { key: 'acme/docs', added: true },
        trigger: { key: 'source-merges', added: true },
      })
      replies[applyPath] = [result(true), result(false)]
      const docs = { repo: 'acme/docs', framework: 'mintlify', configPath: 'docs.json', filter: [], existing: false }
      const applied = await reviewAndApply(session, docs, ['acme/api'], ['merge'], false)

      assert.equal(applied.kb_commit_sha, 'ab12cd34')
      assert.deepEqual(
        recorded.map((r) => (r.body as { dry_run: boolean }).dry_run),
        [true, false],
      )
    })
  })

  describe('offerBackfill', () => {
    it('runs nothing without --backfill', async () => {
      const started = await offerBackfill(session, {
        triggerKey: 'source-merges',
        sourceRepos: ['acme/api'],
        skipQuestion: false,
        interactive: false,
      })
      assert.equal(started, false)
      assert.deepEqual(requests(), [])
    })
  })
})

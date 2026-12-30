import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { resolve } from 'node:path'
import pkg from '../../package.json' with { type: 'json' }

test('the doc-suggestions alias installs the same executable', () => {
  assert.equal(pkg.bin['doc-suggestions'], pkg.bin['legacy-doc-suggestions'])
})

test('help is local and each invocation sends one authorized request', async t => {
  const posts: unknown[] = []
  const schema = { properties: { suggestion_id: {} } }
  let reads = 0
  let status = 200
  let timeout = '1800'
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer local')
    if (req.method === 'GET') {
      reads++
      assert.equal(req.url, '/v1/doc-suggestions/get/schema')
      return res.end(JSON.stringify(schema))
    }
    let input = ''
    for await (const chunk of req) input += chunk
    posts.push([req.url, JSON.parse(input)])
    if (status === 0) return // Leave the request pending until the session deadline.
    if (status === 307) return res.writeHead(307, { Location: '/unexpected' }).end()
    if (status !== 200) return res.writeHead(status).end(JSON.stringify({ detail: 'Requires Dispatch' }))
    res.end(JSON.stringify({ output: 'saved', is_error: false, exit_code: 0, notices: ['doc-suggestions: notice'] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const address = server.address()
  assert(address && typeof address === 'object')
  const base = 'http://127.0.0.1:' + address.port

  async function run(args: string[], expected = 0, input = '', url = base, client = 'suggestions') {
    const child = spawn(process.execPath, ['--import', 'tsx', `src/legacy-docs/${client}.ts`, ...args], {
      env: {
        ...process.env, PROMPTLESS_AGENT_CONTROL_URL: url, PROMPTLESS_AGENT_CONTROL_TOKEN: 'local',
        PROMPTLESS_AGENT_CONTROL_TIMEOUT_SECONDS: timeout,
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.stdin.end(input)
    const [code] = await once(child, 'close')
    assert.equal(code, expected, stderr)
    return { stdout, stderr }
  }

  assert.match((await run(['--help'], 0, '', '')).stdout, /create/)
  const help = (await run(['update', '--help'])).stdout
  assert.match(help, /--repo/)
  assert.match(help, /--schema/)
  assert.equal((await run(['citations', 'add', '--help'])).stdout.split('\n').slice(1).join('\n'),
    (await run(['add', '--help'], 0, '', base, 'citations')).stdout.split('\n').slice(1).join('\n'))
  assert.deepEqual(JSON.parse((await run(['get', '--schema'])).stdout), schema)
  await run(['create'], 2)
  await run(['unknown'], 2)
  await run(['get', '--id', 'one', '--suggestion-id', 'two'], 2)
  await run(['comments', 'post', '--bogus'], 2)
  await run(['list', '--bogus'], 2)
  await run(['list', '--repo'], 2)
  await run(['list', '--repo', '--status', 'all'], 2)
  await run(['get', '--id', 's'], 2, '', 'https://example.com')
  await run(['threads', 'list', '--repo', 'acme/docs'], 2)
  await run(['threads', 'list', '--repo', 'acme/docs', '--branch', 'a', '--suggestion-id', 's'], 2)
  await run(['set-labels', '--suggestion-id', 's'], 2)
  await run(['set-labels', '--labels', 'x'], 2)
  assert.deepEqual(posts, [])

  assert.deepEqual(await run(['update', '--repo', 'acme/docs', '--branch', 'a', '--labels', 'x', '--labels', 'y',
    '--no-draft', '--description-file', '-', '--text'], 0, 'text\n'), { stdout: 'saved\n', stderr: 'doc-suggestions: notice\n' })
  await run(['comments', 'post', '--suggestion-id', 's', '--new-thread-anchor', '{"line":1}', '--body', 'hi', '--mention-user-ids', 'u'])
  await run(['update', '--input-json', '-'], 0, '{"description":null,"labels":[]}')
  await run(['threads', 'list', '--repo', 'acme/docs', '--branch', 'a'])
  await run(['threads', 'list', '--suggestion-id', 's'])
  await run(['set-labels', '--suggestion-id', 's', '--labels', 'x', '--labels', 'y'])
  await run(['set-labels', '--repo', 'acme/docs', '--branch', 'a', '--labels', 'x'])
  assert.deepEqual(posts, [
    ['/v1/doc-suggestions/update?text=true', { repo: 'acme/docs', branch: 'a', labels: ['x', 'y'], draft: false, description: 'text\n' }],
    ['/v1/doc-suggestions/comments/post', { suggestion_id: 's', new_thread_anchor: { line: 1 }, body: 'hi', mention_user_ids: ['u'] }],
    ['/v1/doc-suggestions/update', { description: null, labels: [] }],
    ['/v1/doc-suggestions/threads/list', { repo: 'acme/docs', branch: 'a' }],
    ['/v1/doc-suggestions/threads/list', { suggestion_id: 's' }],
    ['/v1/doc-suggestions/set-labels', { suggestion_id: 's', labels: ['x', 'y'] }],
    ['/v1/doc-suggestions/set-labels', { repo: 'acme/docs', branch: 'a', labels: ['x'] }],
  ])
  posts.length = 0
  const reply = ['comments', 'post', '--suggestion-id', 's', '--thread-id', 't', '--body']
  for (const body of ['- first item\n- second item', '--- a/x', '-1']) {
    await run([...reply, body])
    assert.deepEqual(posts.shift(), ['/v1/doc-suggestions/comments/post', { suggestion_id: 's', thread_id: 't', body }])
  }
  const cite = ['add', '--repo', 'a/b', '--branch', 'a', '--claim-file', '-', '--file', 'README.md', '--source', 'https://example.com']
  await run(['citations', ...cite], 0, 'claim')
  await run(cite, 0, 'claim', base, 'citations')
  assert.deepEqual(posts[0], ['/v1/doc-suggestions/citations/add',
    { repo: 'a/b', branch: 'a', claim: 'claim', file: 'README.md', source: 'https://example.com' }])
  assert.deepEqual(posts[0], posts[1])
  posts.length = 0
  await run(['history'], 0, '', base, 'triggers')
  await run(['set-status', '--trigger-handle', 't', '--status', 'completed', '--no-reply-reason-file', '-'],
    0, 'Handled elsewhere', base, 'triggers')
  await run(['set-status', '--trigger-handle', 't', '--status', 'completed', '--resolution-file', '-'],
    0, 'Updated the docs', base, 'triggers')
  await run(['fulfill-reply', '--trigger-handle', 't', '--fulfillment-reference', 'ref'], 0, '', base, 'triggers')
  await run(['slack', 'send', '--channel', 'C', '--message-file', '-', '--buttons', 'VIEW_PR', '--buttons', 'PUBLISH',
    '--no-reply-broadcast', '--include-suggestion-card'], 0, 'hello', base, 'notifications')
  await run(['slack', 'upload', '--channel', 'C', '--thread-ts', '1.0', '--file-path', 'README.md'], 0, '', base, 'notifications')
  await run(['teams', 'send', '--conversation-id', 'c', '--message', 'hello'], 0, '', base, 'notifications')
  await run(['jira', 'comment', '--issue-key', 'D-1', '--message', 'hello'], 0, '', base, 'notifications')
  await run(['email', 'send', '--email', 'a@example.com', '--subject', 'Review', '--body-file', '-'], 0, 'hello', base, 'notifications')
  assert.deepEqual(posts, [
    ['/v1/doc-triggers/history', {}],
    ['/v1/doc-triggers/set-status', { trigger_handle: 't', status: 'completed', no_reply_reason: 'Handled elsewhere' }],
    ['/v1/doc-triggers/set-status', { trigger_handle: 't', status: 'completed', resolution: 'Updated the docs' }],
    ['/v1/doc-triggers/fulfill-reply', { trigger_handle: 't', fulfillment_reference: 'ref' }],
    ['/v1/doc-notifications/slack/send', {
      channel: 'C', message: 'hello', buttons: ['VIEW_PR', 'PUBLISH'], reply_broadcast: false, include_suggestion_card: true,
    }],
    ['/v1/doc-notifications/slack/upload', { channel: 'C', thread_ts: '1.0', file_path: resolve('README.md') }],
    ['/v1/doc-notifications/teams/send', { conversation_id: 'c', message: 'hello' }],
    ['/v1/doc-notifications/jira/comment', { issue_key: 'D-1', message: 'hello' }],
    ['/v1/doc-notifications/email/send', { email: 'a@example.com', subject: 'Review', body: 'hello' }],
  ])
  posts.length = 0
  for (status of [403, 422]) {
    const refusal = (await run(['history'], 2, '', base, 'triggers')).stderr
    assert.match(refusal, /Requires Dispatch/)
    assert.doesNotMatch(refusal, /may have completed/)
  }
  for (status of [307, 500]) {
    assert.match((await run(['update', '--repo', 'a/b', '--branch', 'a'], 2)).stderr, /may have completed/)
  }
  assert.equal(posts.length, 4)
  status = 0
  timeout = '0.2'
  const timedOut = await run(['list'], 2)
  assert.match(timedOut.stderr, /abort/i)
  assert.match(timedOut.stderr, /may have completed/)
  assert.equal(reads, 1)
})

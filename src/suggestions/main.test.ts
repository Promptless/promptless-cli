import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'

test('help is local and each invocation sends one authorized request', async t => {
  const posts: unknown[] = []
  const schema = { properties: { suggestion_id: {} } }
  let reads = 0
  let redirect = false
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
    if (redirect) return res.writeHead(307, { Location: '/unexpected' }).end()
    res.end(JSON.stringify({ output: 'saved', is_error: false, exit_code: 0, notices: ['doc-suggestions: notice'] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const address = server.address()
  assert(address && typeof address === 'object')
  const base = 'http://127.0.0.1:' + address.port

  async function run(args: string[], expected = 0, input = '', url = base) {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/suggestions/main.ts', ...args], {
      env: { ...process.env, PROMPTLESS_AGENT_CONTROL_URL: url, PROMPTLESS_AGENT_CONTROL_TOKEN: 'local' },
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
  assert.match((await run(['update', '--help'])).stdout, /--repo/)
  assert.deepEqual(JSON.parse((await run(['get', '--schema'])).stdout), schema)
  await run(['create'], 2)
  await run(['unknown'], 2)
  await run(['get', '--id', 'one', '--suggestion-id', 'two'], 2)
  await run(['comments', 'post', '--bogus'], 2)
  await run(['get', '--id', 's'], 2, '', 'https://example.com')
  await run(['threads', 'list', '--repo', 'acme/docs'], 2)
  await run(['threads', 'list', '--repo', 'acme/docs', '--branch', 'a', '--suggestion-id', 's'], 2)
  assert.deepEqual(posts, [])

  assert.deepEqual(await run(['update', '--repo', 'acme/docs', '--branch', 'a', '--labels', 'x', '--labels', 'y',
    '--no-draft', '--description-file', '-', '--text'], 0, 'text\n'), { stdout: 'saved\n', stderr: 'doc-suggestions: notice\n' })
  await run(['comments', 'post', '--suggestion-id', 's', '--new-thread-anchor', '{"line":1}', '--body', 'hi', '--mention-user-ids', 'u'])
  await run(['update', '--input-json', '-'], 0, '{"description":null,"labels":[]}')
  await run(['threads', 'list', '--repo', 'acme/docs', '--branch', 'a'])
  await run(['threads', 'list', '--suggestion-id', 's'])
  assert.deepEqual(posts, [
    ['/v1/doc-suggestions/update?text=true', { repo: 'acme/docs', branch: 'a', labels: ['x', 'y'], draft: false, description: 'text\n' }],
    ['/v1/doc-suggestions/comments/post', { suggestion_id: 's', new_thread_anchor: { line: 1 }, body: 'hi', mention_user_ids: ['u'] }],
    ['/v1/doc-suggestions/update', { description: null, labels: [] }],
    ['/v1/doc-suggestions/threads/list', { repo: 'acme/docs', branch: 'a' }],
    ['/v1/doc-suggestions/threads/list', { suggestion_id: 's' }],
  ])
  redirect = true
  assert.match((await run(['update', '--repo', 'a/b', '--branch', 'a'], 2)).stderr, /may have completed/)
  assert.equal(posts.length, 6)
  assert.equal(reads, 1)
})

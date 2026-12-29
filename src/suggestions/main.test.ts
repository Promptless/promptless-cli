import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'

test('one executable uses only the current session’s suggestion routes and fields', async t => {
  const posts: unknown[] = []
  const command = (...names: string[]) => ({
    description: 'Test command',
    schema: { properties: Object.fromEntries(names.map(name => [name, {}])) },
  })
  const access = {
    get: command('suggestion_id'),
    update: command('docs_repo_full_name', 'branch_name', 'labels', 'draft', 'description'),
    'comments/post': command('suggestion_id', 'new_thread_anchor', 'body', 'mention_user_ids'),
    unknown: command(),
  }
  let redirect = false
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer local')
    if (req.method === 'GET') {
      assert.equal(req.url, '/v1/doc-suggestions')
      return res.end(JSON.stringify(access))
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

  assert.doesNotMatch((await run(['--help'])).stdout, /unknown|create/)
  assert.match((await run(['update', '--help'])).stdout, /--repo is `docs_repo_full_name`/)
  assert.deepEqual(JSON.parse((await run(['get', '--schema'])).stdout), access.get.schema)
  await run(['create'], 2)
  await run(['unknown'], 2)
  await run(['get', '--id', 'one', '--suggestion-id', 'two'], 2)
  await run(['comments', 'post', '--repo', 'acme/docs'], 2)
  await run(['get'], 2, '', 'https://example.com')
  assert.deepEqual(posts, [])

  assert.deepEqual(await run(['update', '--repo', 'acme/docs', '--branch', 'a', '--labels', 'x', '--labels', 'y',
    '--no-draft', '--description-file', '-', '--text'], 0, 'text\n'), { stdout: 'saved\n', stderr: 'doc-suggestions: notice\n' })
  await run(['comments', 'post', '--suggestion-id', 's', '--new-thread-anchor', '{"line":1}', '--body', 'hi', '--mention-user-ids', 'u'])
  await run(['update', '--input-json', '-'], 0, '{"description":null,"labels":[]}')
  assert.deepEqual(posts, [
    ['/v1/doc-suggestions/update?text=true', { docs_repo_full_name: 'acme/docs', branch_name: 'a', labels: ['x', 'y'], draft: false, description: 'text\n' }],
    ['/v1/doc-suggestions/comments/post', { suggestion_id: 's', new_thread_anchor: { line: 1 }, body: 'hi', mention_user_ids: ['u'] }],
    ['/v1/doc-suggestions/update', { description: null, labels: [] }],
  ])
  redirect = true
  assert.match((await run(['update'], 2)).stderr, /may have completed/)
  assert.equal(posts.length, 4)
})

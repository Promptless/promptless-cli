import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('comms uses only the authenticated session for drafts and release evidence', async t => {
  const calls: { method?: string; path?: string; auth?: string; data: unknown }[] = []
  let status = 200
  let response = '{"created":1}'
  const server = createServer(async (req, res) => {
    let input = ''
    for await (const chunk of req) input += chunk
    calls.push({ method: req.method, path: req.url, auth: req.headers.authorization, data: input ? JSON.parse(input) : null })
    res.writeHead(status, status === 307 ? { Location: '/redirected' } : {})
    res.end(response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const addr = server.address()
  assert(addr && typeof addr === 'object')
  const base = 'http://127.0.0.1:' + addr.port
  const dir = mkdtempSync(join(tmpdir(), 'comms-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  async function run(args: string[], expected = 0, input = '', url = base) {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/comms/main.ts', ...args], {
      env: { ...process.env, PROMPTLESS_AGENT_CONTROL_URL: url, PROMPTLESS_AGENT_CONTROL_TOKEN: 'test' },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.stdin.end(input)
    const [code] = await once(child, 'close')
    assert.equal(code, expected, stderr)
    if (!expected) assert.deepEqual(JSON.parse(stdout), { created: 1 })
    return stderr
  }

  const window = ['--window-start', '2026-12-01T00:00:00+00:00', '--window-end', '2026-12-02T00:00:00Z']
  await run(['releases', 'list'])
  await run(['releases', 'list', ...window])
  await run(['releases', 'append', '--schema'])
  const batch = JSON.stringify({ deployment: { component: 'runtime' }, changes: [] })
  const file = join(dir, 'batch.json')
  writeFileSync(file, batch)
  await run(['releases', 'append', '--input-json', '@' + file])
  await run(['releases', 'append', '--input-json', '-'], 0, batch)
  assert.deepEqual(calls.map(c => [c.method, c.path]), [
    ['GET', '/v1/release-log'],
    ['GET', '/v1/release-log?window_start=2026-12-01T00%3A00%3A00%2B00%3A00&window_end=2026-12-02T00%3A00%3A00Z'],
    ['GET', '/v1/release-log/schema'],
    ['POST', '/v1/release-log'],
    ['POST', '/v1/release-log'],
  ])
  assert.deepEqual(calls[3].data, JSON.parse(batch))
  assert.deepEqual(calls[4], calls[3])
  const id = '00000000-0000-0000-0000-000000000001'
  await run(['list', '--channel-id', 'C_TEST'])
  await run(['get', '--draft-id', id])
  await run(['suggest', '--kind', 'roundup', '--channel-id', 'C_TEST', ...window, '--message-file', '-'], 0, 'Hello')
  const update = ['update', '--draft-id', id, '--version', '3', '--message', 'Edit']
  await run(update)
  await run([...update, '--images', '[]'])
  assert.equal(calls[5].path, '/v1/release-drafts?channel_id=C_TEST')
  assert.equal(calls[6].path, '/v1/release-drafts/' + id)
  assert.deepEqual(calls[7].data, { channel_id: 'C_TEST', kind: 'roundup', window_start: window[1], window_end: window[3], message: 'Hello' })
  assert.equal(calls[8].method, 'PATCH')
  assert.deepEqual(calls[8].data, { version: 3, message: 'Edit' })
  assert.deepEqual(calls[9].data, { version: 3, message: 'Edit', images: [] })
  assert(calls.every(c => c.auth === 'Bearer test'))

  await run(['releases', 'list', ...window.slice(0, 2)], 2)
  await run(['releases', 'append', '--input-json', '-'], 2, 'bad json')
  await run(['releases', 'append', '--schema', '--input-json', '@' + file], 2)
  await run([...update, '--version', '2'], 2)
  await run(['releases', 'list'], 1, '', 'https://example.org')
  assert.equal(calls.length, 10)
  status = 409
  response = '{"detail":"Read the log again"}'
  assert.match(await run(['releases', 'append', '--input-json', '-'], 1, batch), /Read the log again/)
  status = 307
  assert.match(await run(update, 1), /before retrying/)
  status = 200
  response = '<html>Unexpected</html>'
  assert.match(await run(update, 1), /before retrying/)
  status = 500
  response = 'Internal Server Error'
  assert.match(await run(update, 1), /HTTP 500.*before retrying/)
  assert.equal(calls.length, 14)
})

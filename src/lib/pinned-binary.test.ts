import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { installRelease, isAtLeast, parseVersion } from './pinned-binary'
import type { PinnedRelease } from './pinned-binary'

/** A .tar.gz holding `tool/bin` with `content`, as a release would ship it. */
function archive(content: string): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), 'release-'))
  mkdirSync(join(dir, 'tool'))
  writeFileSync(join(dir, 'tool', 'bin'), content)
  spawnSync('tar', ['-czf', join(dir, 'tool.tar.gz'), '-C', dir, 'tool'])
  return readFileSync(join(dir, 'tool.tar.gz'))
}

function release(bytes: Uint8Array): PinnedRelease {
  return {
    tool: 'tool',
    version: '1.2.3',
    url: 'https://example.com/tool.tar.gz',
    asset: 'tool.tar.gz',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    member: join('tool', 'bin'),
  }
}

const unavailable = (message: string): Error => new Error(message)

describe('parseVersion and isAtLeast', () => {
  it('reads a --version line and compares versions number by number', () => {
    assert.deepEqual(parseVersion('0.115.0\n'), [0, 115, 0])
    assert.deepEqual(parseVersion('vale version 3.23.0\n'), [3, 23, 0])
    assert.equal(parseVersion('nushell'), null)
    assert.equal(isAtLeast([0, 115, 0], [0, 115, 0]), true)
    assert.equal(isAtLeast([0, 116, 2], [0, 115, 0]), true)
    assert.equal(isAtLeast([0, 99, 9], [0, 115, 0]), false)
  })
})

describe('installRelease', () => {
  it('installs the binary from an archive that matches its SHA-256, and leaves no work directory', async () => {
    const bytes = archive('#!/bin/sh\necho tool\n')
    const cache = mkdtempSync(join(tmpdir(), 'tool-cache-'))
    const destination = join(cache, '1.2.3', 'tool')

    await installRelease(release(bytes), destination, async () => bytes, 'Install it.', unavailable)

    assert.equal(readFileSync(destination, 'utf8'), '#!/bin/sh\necho tool\n')
    assert.equal(statSync(destination).mode & 0o111, 0o111)
    assert.deepEqual(readdirSync(cache), ['1.2.3'])
  })

  it('refuses an archive whose SHA-256 differs, and one without the binary, writing nothing', async () => {
    const bytes = archive('tool')
    const cache = mkdtempSync(join(tmpdir(), 'tool-cache-'))
    const destination = join(cache, '1.2.3', 'tool')

    await assert.rejects(
      installRelease(release(bytes), destination, async () => archive('tampered'), 'Install it.', unavailable),
      /did not match its SHA-256/,
    )
    await assert.rejects(
      installRelease({ ...release(bytes), member: 'missing' }, destination, async () => bytes, 'Install it.', unavailable),
      /no missing in it/,
    )
    assert.equal(existsSync(destination), false)
    assert.deepEqual(readdirSync(cache), [])
  })

  it('names the URL, the reason, and the remedy when the download fails', async () => {
    const offline = async (): Promise<Uint8Array> => {
      throw new Error('getaddrinfo ENOTFOUND github.com')
    }
    await assert.rejects(
      installRelease(release(archive('tool')), join(tmpdir(), 'unused', 'tool'), offline, 'Install it.', unavailable),
      /example\.com\/tool\.tar\.gz: getaddrinfo ENOTFOUND github\.com\. Install it\./,
    )
  })
})

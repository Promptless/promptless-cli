import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { VALE_ASSETS, VALE_VERSION, ValeUnavailableError, resolveVale } from './vale'

// An environment where `vale` is not on PATH.
const NO_VALE = { PATH: '/nonexistent' }

describe('resolveVale', () => {
  it('uses PROMPTLESS_VALE first, then the cached release', async () => {
    assert.equal(await resolveVale({ env: { ...NO_VALE, PROMPTLESS_VALE: '/opt/vale' } }), '/opt/vale')

    const cacheDir = mkdtempSync(join(tmpdir(), 'vale-cache-'))
    mkdirSync(join(cacheDir, VALE_VERSION), { recursive: true })
    writeFileSync(join(cacheDir, VALE_VERSION, 'vale'), '')
    const download = async (): Promise<Uint8Array> => assert.fail('a cached release is not downloaded again')
    assert.equal(await resolveVale({ env: NO_VALE, cacheDir, download }), join(cacheDir, VALE_VERSION, 'vale'))
  })

  it("downloads the platform's release from GitHub, refuses it when its SHA-256 differs, and caches nothing", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'vale-cache-'))
    const requested: string[] = []
    let announced = ''
    const tampered = async (url: string): Promise<Uint8Array> => {
      requested.push(url)
      return new TextEncoder().encode('not vale')
    }
    const resolve = (): Promise<string> =>
      resolveVale({ env: NO_VALE, cacheDir, platform: 'linux', arch: 'arm64', download: tampered, onDownload: (v) => (announced = v) })

    await assert.rejects(resolve(), (err: unknown) => err instanceof ValeUnavailableError && /SHA-256/.test(err.message))
    await assert.rejects(resolve(), ValeUnavailableError)
    assert.equal(requested[0], 'https://github.com/vale-cli/vale/releases/download/v3.23.0/vale_3.23.0_Linux_arm64.tar.gz')
    assert.equal(requested.length, 2)
    assert.equal(announced, VALE_VERSION)
  })

  it('names the platform it has no release for, and a failed download', async () => {
    await assert.rejects(
      resolveVale({ env: NO_VALE, cacheDir: mkdtempSync(join(tmpdir(), 'vale-cache-')), platform: 'win32', arch: 'x64' }),
      (err: unknown) => err instanceof ValeUnavailableError && /win32 x64/.test(err.message),
    )
    const offline = async (): Promise<Uint8Array> => {
      throw new Error('getaddrinfo ENOTFOUND github.com')
    }
    await assert.rejects(
      resolveVale({ env: NO_VALE, cacheDir: mkdtempSync(join(tmpdir(), 'vale-cache-')), platform: 'darwin', arch: 'arm64', download: offline }),
      (err: unknown) => err instanceof ValeUnavailableError && /ENOTFOUND.*PROMPTLESS_VALE/.test(err.message),
    )
  })

  it('pins a 64-character SHA-256 for each release asset of VALE_VERSION', () => {
    for (const { asset, sha256 } of Object.values(VALE_ASSETS)) {
      assert.ok(asset.startsWith(`vale_${VALE_VERSION}_`), asset)
      assert.match(sha256, /^[0-9a-f]{64}$/)
    }
  })

  it('uses `vale` on PATH when it is VALE_VERSION or later', async () => {
    const bin = mkdtempSync(join(tmpdir(), 'vale-bin-'))
    writeFileSync(join(bin, 'vale'), `#!/bin/sh\necho "vale version ${VALE_VERSION}"\n`, { mode: 0o755 })
    const download = async (): Promise<Uint8Array> => assert.fail('a new enough vale on PATH is used as is')
    assert.equal(await resolveVale({ env: { PATH: bin }, cacheDir: mkdtempSync(join(tmpdir(), 'vale-cache-')), download }), 'vale')
  })
})

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { NU_ASSETS, NU_VERSION, NuUnavailableError, isAtLeast, parseNuVersion, resolveNu } from './nu'

// An environment where `nu` is not on PATH.
const NO_NU = { PATH: '/nonexistent' }

describe('parseNuVersion and isAtLeast', () => {
  it('reads `nu --version` and compares versions number by number', () => {
    assert.deepEqual(parseNuVersion('0.115.0\n'), [0, 115, 0])
    assert.equal(parseNuVersion('nushell'), null)
    assert.equal(isAtLeast([0, 115, 0], [0, 115, 0]), true)
    assert.equal(isAtLeast([0, 116, 2], [0, 115, 0]), true)
    assert.equal(isAtLeast([0, 99, 9], [0, 115, 0]), false)
  })
})

describe('resolveNu', () => {
  it('uses PROMPTLESS_NU first, then the cached release', async () => {
    assert.equal(await resolveNu({ env: { ...NO_NU, PROMPTLESS_NU: '/opt/nu' } }), '/opt/nu')

    const cacheDir = mkdtempSync(join(tmpdir(), 'nu-cache-'))
    mkdirSync(join(cacheDir, NU_VERSION), { recursive: true })
    writeFileSync(join(cacheDir, NU_VERSION, 'nu'), '')
    const download = async (): Promise<Uint8Array> => assert.fail('a cached release is not downloaded again')
    assert.equal(await resolveNu({ env: NO_NU, cacheDir, download }), join(cacheDir, NU_VERSION, 'nu'))
  })

  it('refuses a download whose SHA-256 differs and caches nothing', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'nu-cache-'))
    const tampered = new TextEncoder().encode('not nushell')
    await assert.rejects(
      resolveNu({ env: NO_NU, cacheDir, platform: 'linux', arch: 'x64', download: async () => tampered }),
      (err: unknown) => err instanceof NuUnavailableError && /SHA-256/.test(err.message),
    )
    await assert.rejects(
      resolveNu({ env: NO_NU, cacheDir, platform: 'linux', arch: 'x64', download: async () => tampered }),
      NuUnavailableError,
    )
  })

  it('names the platform it has no release for, and a failed download', async () => {
    await assert.rejects(
      resolveNu({ env: NO_NU, cacheDir: mkdtempSync(join(tmpdir(), 'nu-cache-')), platform: 'win32', arch: 'x64' }),
      (err: unknown) => err instanceof NuUnavailableError && /win32 x64/.test(err.message),
    )
    const offline = async (): Promise<Uint8Array> => {
      throw new Error('getaddrinfo ENOTFOUND github.com')
    }
    await assert.rejects(
      resolveNu({ env: NO_NU, cacheDir: mkdtempSync(join(tmpdir(), 'nu-cache-')), platform: 'linux', arch: 'x64', download: offline }),
      (err: unknown) => err instanceof NuUnavailableError && /ENOTFOUND/.test(err.message),
    )
  })

  it('pins a 64-character SHA-256 for each release asset of NU_VERSION', () => {
    for (const { asset, sha256 } of Object.values(NU_ASSETS)) {
      assert.ok(asset.startsWith(`nu-${NU_VERSION}-`), asset)
      assert.match(sha256, /^[0-9a-f]{64}$/)
    }
  })
})

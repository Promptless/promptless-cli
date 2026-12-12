import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { MANNI_VERSION, ManniUnavailableError, manniDirectory, resolveManni } from './manni'

// An environment where `manni` is not on PATH.
const NO_MANNI = { PATH: '/nonexistent' }

/** Stands in for `npm ci`: lays out manni at `version` in the directory, as npm would. */
function fakeInstall(version: string): (directory: string) => void {
  return (directory) => {
    const manni = join(directory, 'node_modules', '@hawkeyexl', 'manni')
    mkdirSync(join(manni, 'dist'), { recursive: true })
    writeFileSync(join(manni, 'package.json'), JSON.stringify({ name: '@hawkeyexl/manni', version }))
    writeFileSync(join(manni, 'dist', 'cli.js'), '')
    mkdirSync(join(directory, 'node_modules', '.bin'))
    symlinkSync('../@hawkeyexl/manni/dist/cli.js', join(directory, 'node_modules', '.bin', 'manni'))
  }
}

describe('resolveManni', () => {
  it('uses PROMPTLESS_MANNI first', () => {
    assert.equal(resolveManni({ env: { ...NO_MANNI, PROMPTLESS_MANNI: '/opt/manni' } }), '/opt/manni')
  })

  it("installs the package's pinned lockfile once into the cache and uses that install after", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'manni-cache-'))
    const lockfiles: string[] = []
    const install = (directory: string): void => {
      lockfiles.push(readFileSync(join(directory, 'package-lock.json'), 'utf8'))
      fakeInstall(MANNI_VERSION)(directory)
    }
    const expected = join(cacheDir, MANNI_VERSION, 'node_modules', '.bin', 'manni')

    assert.equal(resolveManni({ env: NO_MANNI, cacheDir, install }), expected)
    assert.equal(resolveManni({ env: NO_MANNI, cacheDir, install }), expected)
    assert.deepEqual(lockfiles, [readFileSync(join(manniDirectory(), 'package-lock.json'), 'utf8')])
    assert.deepEqual(readdirSync(cacheDir), [MANNI_VERSION])
  })

  it('refuses a failed install, and one of another version, caching nothing', () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'manni-cache-'))
    const offline = (): void => {
      throw new Error('npm ci exited with 1: ENOTFOUND registry.npmjs.org')
    }

    assert.throws(
      () => resolveManni({ env: NO_MANNI, cacheDir, install: offline }),
      (err: unknown) => err instanceof ManniUnavailableError && /ENOTFOUND.*PROMPTLESS_MANNI/.test(err.message),
    )
    assert.throws(() => resolveManni({ env: NO_MANNI, cacheDir, install: fakeInstall('4.0.0') }), ManniUnavailableError)
    assert.deepEqual(readdirSync(cacheDir), [])
    assert.equal(existsSync(join(cacheDir, MANNI_VERSION)), false)
  })

  it('uses the install another run kept meanwhile, and refuses a kept directory with no manni in it', () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'manni-cache-'))
    const expected = join(cacheDir, MANNI_VERSION, 'node_modules', '.bin', 'manni')
    const racing = (directory: string): void => {
      fakeInstall(MANNI_VERSION)(join(cacheDir, MANNI_VERSION))
      fakeInstall(MANNI_VERSION)(directory)
    }

    assert.equal(resolveManni({ env: NO_MANNI, cacheDir, install: racing }), expected)
    assert.deepEqual(readdirSync(cacheDir), [MANNI_VERSION])

    const stale = mkdtempSync(join(tmpdir(), 'manni-cache-'))
    mkdirSync(join(stale, MANNI_VERSION, 'node_modules'), { recursive: true })
    assert.throws(() => resolveManni({ env: NO_MANNI, cacheDir: stale, install: fakeInstall(MANNI_VERSION) }), ManniUnavailableError)
  })

  it('pins manni at MANNI_VERSION in the lockfile, with an integrity hash for every package', () => {
    const lock = JSON.parse(readFileSync(join(manniDirectory(), 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string; integrity?: string; link?: boolean }>
    }
    assert.equal(lock.packages['node_modules/@hawkeyexl/manni']?.version, MANNI_VERSION)
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (path !== '' && entry.link !== true) assert.match(entry.integrity ?? '', /^sha512-/, path)
    }
  })
})

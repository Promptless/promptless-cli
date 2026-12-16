// Finds the manni that `promptless-terms lint` and `vale-sync` render the term base into Vale
// rules with, which the nushell script asks for through resolve-tool once a run needs it:
// PROMPTLESS_MANNI, `manni` on PATH when it is new enough, or the pinned release, installed once
// into the cache with `npm ci` from the lockfile in the package's manni/ directory. npm checks
// each package it installs against the integrity hash that lockfile records.

import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { cacheDirectory, versionAtLeast } from './pinned-binary'

/** The manni release the Promptless runtime image pins, which Promptless's agents render the Terms style with. */
export const MANNI_VERSION = '4.34.0'

/** No usable manni: none on PATH, and none could be installed. */
export class ManniUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ManniUnavailableError'
  }
}

/** Installs the packages `directory`'s package.json and lockfile name, or throws with the reason. */
export type Install = (directory: string) => void

export interface ResolveManniOptions {
  env?: NodeJS.ProcessEnv
  /** The directory the installed release is kept in. Defaults to `$XDG_CACHE_HOME/promptless/manni`, or `~/.cache/promptless/manni`. */
  cacheDir?: string
  /** Installs manni into a directory. Defaults to `npm ci`. */
  install?: Install
  /** Hears that an install starts, so the caller can say why the first run waits. */
  onInstall?: (version: string) => void
}

/** The package's manni/ directory: beside dist/ when installed, and at the repository root in development. */
export function manniDirectory(): string {
  for (const relative of ['../manni/', '../../manni/']) {
    const candidate = fileURLToPath(new URL(relative, import.meta.url))
    if (existsSync(`${candidate}package-lock.json`)) return candidate
  }
  throw new Error("the manni lockfile is missing from the package's manni/ directory")
}

// @hawkeyexl/manni and @hawkeyexl/inference declare engines.node >=24, and this package supports
// Node 22: `term write`, the only command promptless-terms runs, was verified to render correctly
// on Node 22.23.2. --loglevel=error hides npm's EBADENGINE warning about that on purpose.
function npmCi(directory: string): void {
  const result = spawnSync('npm', ['ci', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], {
    cwd: directory,
    encoding: 'utf8',
  })
  if (result.error !== undefined) throw new Error(`npm could not run: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`npm ci exited with ${result.status}: ${result.stderr.trim().slice(-1000)}`)
}

/**
 * Return the manni command to run: `PROMPTLESS_MANNI`, `manni` on PATH when it is at least
 * MANNI_VERSION, the cached release, or the release installed into the cache now.
 *
 * @throws ManniUnavailableError when there is no usable manni and none can be installed.
 */
export function resolveManni(opts: ResolveManniOptions = {}): string {
  const env = opts.env ?? process.env
  const override = env.PROMPTLESS_MANNI
  if (override && override.length > 0) return override
  if (versionAtLeast('manni', MANNI_VERSION, env)) return 'manni'

  const cacheRoot = opts.cacheDir ?? cacheDirectory(env, 'manni')
  const installed = join(cacheRoot, MANNI_VERSION)
  const cached = join(installed, 'node_modules', '.bin', 'manni')
  if (existsSync(cached)) return cached

  opts.onInstall?.(MANNI_VERSION)
  mkdirSync(cacheRoot, { recursive: true })
  const work = mkdtempSync(join(cacheRoot, '.install-'))
  try {
    for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(manniDirectory(), file), join(work, file))
    try {
      ;(opts.install ?? npmCi)(work)
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      throw new ManniUnavailableError(
        `Could not install manni ${MANNI_VERSION} with npm: ${reason}. Run \`npm install -g @hawkeyexl/manni@${MANNI_VERSION}\`, or set PROMPTLESS_MANNI to a manni binary.`,
      )
    }
    const manifest = join(work, 'node_modules', '@hawkeyexl', 'manni', 'package.json')
    const version = existsSync(manifest) ? (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: string }).version : undefined
    if (version !== MANNI_VERSION || !existsSync(join(work, 'node_modules', '.bin', 'manni'))) {
      throw new ManniUnavailableError(`The manni ${MANNI_VERSION} install has no manni ${MANNI_VERSION} in it.`)
    }
    try {
      renameSync(work, installed)
    } catch (err) {
      // Another run may have installed it meanwhile; its copy is as good as this one.
      if (!existsSync(cached)) {
        const reason = err instanceof Error ? err.message : String(err)
        throw new ManniUnavailableError(
          `Could not keep the manni ${MANNI_VERSION} install in ${installed}: ${reason}. Delete that directory and run lint again.`,
        )
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  return cached
}

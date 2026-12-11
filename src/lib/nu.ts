// Finds the nushell binary that promptless-terms runs its module with: PROMPTLESS_NU, `nu` on
// PATH when it is new enough, or the pinned release, downloaded once into the cache and checked
// against the SHA-256 GitHub publishes for it.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The nushell release promptless-terms is written for, which the Promptless runtime image also pins. */
export const NU_VERSION = '0.115.0'

/** The release asset for each platform and architecture, with its SHA-256 from the GitHub release. */
export const NU_ASSETS: Readonly<Record<string, { asset: string; sha256: string }>> = {
  'darwin-arm64': {
    asset: 'nu-0.115.0-aarch64-apple-darwin.tar.gz',
    sha256: '91f3c77e4f634b54029b07e3dc4e99ffec5fc0f98537f9b630bda32b4d06da5e',
  },
  'darwin-x64': {
    asset: 'nu-0.115.0-x86_64-apple-darwin.tar.gz',
    sha256: '0bddb610efd2a3567076af9a337c6dd078582e8e9e9af76e0cc2204cbfe3e6d1',
  },
  'linux-arm64': {
    asset: 'nu-0.115.0-aarch64-unknown-linux-musl.tar.gz',
    sha256: '7e60824f66b8c814fdbb52741047d38c8379e4bc5e8271135667ef04e3c55324',
  },
  'linux-x64': {
    asset: 'nu-0.115.0-x86_64-unknown-linux-musl.tar.gz',
    sha256: 'd510565b039b5384986652e579fe443877fcc4df86f16072ed5edca641ad92f1',
  },
}

/** No usable nushell: none on PATH, and none could be downloaded. */
export class NuUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NuUnavailableError'
  }
}

/** Parse `nu --version` output, such as `0.115.0`, into its numbers, or null when it isn't a version. */
export function parseNuVersion(output: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(output.trim())
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** Whether `version` is `minimum` or later. */
export function isAtLeast(version: [number, number, number], minimum: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (version[i] !== minimum[i]) return version[i] > minimum[i]
  }
  return true
}

export interface ResolveNuOptions {
  env?: NodeJS.ProcessEnv
  /** The directory the downloaded release is kept in. Defaults to `$XDG_CACHE_HOME/promptless/nu`, or `~/.cache/promptless/nu`. */
  cacheDir?: string
  platform?: NodeJS.Platform
  arch?: string
  /** Fetches a release asset. Defaults to `fetch`. */
  download?: (url: string) => Promise<Uint8Array>
  /** Hears that a download starts, so the caller can say why the first run waits. */
  onDownload?: (version: string) => void
}

function defaultCacheDir(env: NodeJS.ProcessEnv): string {
  const xdg = env.XDG_CACHE_HOME
  return join(xdg && xdg.length > 0 ? xdg : join(homedir(), '.cache'), 'promptless', 'nu')
}

async function fetchAsset(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

function nuOnPath(env: NodeJS.ProcessEnv): boolean {
  const result = spawnSync('nu', ['--version'], { env, encoding: 'utf8' })
  if (result.status !== 0) return false
  const version = parseNuVersion(result.stdout)
  return version !== null && isAtLeast(version, parseNuVersion(NU_VERSION)!)
}

/**
 * Return the nushell binary to run: `PROMPTLESS_NU`, `nu` on PATH when it is at least
 * NU_VERSION, the cached release, or the release downloaded into the cache now.
 *
 * @throws NuUnavailableError when there is no usable nushell and none can be downloaded.
 */
export async function resolveNu(opts: ResolveNuOptions = {}): Promise<string> {
  const env = opts.env ?? process.env
  const override = env.PROMPTLESS_NU
  if (override && override.length > 0) return override
  if (nuOnPath(env)) return 'nu'

  const cached = join(opts.cacheDir ?? defaultCacheDir(env), NU_VERSION, 'nu')
  if (existsSync(cached)) return cached

  const platform = opts.platform ?? process.platform
  const arch = opts.arch ?? process.arch
  const release = NU_ASSETS[`${platform}-${arch}`]
  if (release === undefined) {
    throw new NuUnavailableError(
      `No nushell ${NU_VERSION} download for ${platform} ${arch}. Install nushell ${NU_VERSION} or later and put \`nu\` on PATH, or set PROMPTLESS_NU to its path.`,
    )
  }
  opts.onDownload?.(NU_VERSION)
  const url = `https://github.com/nushell/nushell/releases/download/${NU_VERSION}/${release.asset}`
  let archive: Uint8Array
  try {
    archive = await (opts.download ?? fetchAsset)(url)
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    throw new NuUnavailableError(
      `Could not download nushell ${NU_VERSION} from ${url}: ${reason}. Install nushell and put \`nu\` on PATH, or set PROMPTLESS_NU.`,
    )
  }
  const digest = createHash('sha256').update(archive).digest('hex')
  if (digest !== release.sha256) {
    throw new NuUnavailableError(`The nushell ${NU_VERSION} download from ${url} did not match its SHA-256, so it was not used.`)
  }

  const cacheRoot = join(cached, '..', '..')
  mkdirSync(cacheRoot, { recursive: true })
  const work = mkdtempSync(join(cacheRoot, '.download-'))
  try {
    const tarball = join(work, release.asset)
    writeFileSync(tarball, archive)
    const extracted = spawnSync('tar', ['-xzf', tarball, '-C', work], { encoding: 'utf8' })
    const binary = join(work, release.asset.replace(/\.tar\.gz$/, ''), 'nu')
    if (extracted.status !== 0 || !existsSync(binary)) {
      throw new NuUnavailableError(`Could not unpack the nushell ${NU_VERSION} download: ${extracted.stderr || 'no nu binary in it'}`)
    }
    chmodSync(binary, 0o755)
    mkdirSync(join(cached, '..'), { recursive: true })
    renameSync(binary, cached)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  return cached
}

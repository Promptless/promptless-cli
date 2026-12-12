// Finds the nushell binary that promptless-terms runs its module with: PROMPTLESS_NU, `nu` on
// PATH when it is new enough, or the pinned release, downloaded once into the cache and checked
// against the SHA-256 GitHub publishes for it.

import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { cacheDirectory, fetchAsset, installRelease, versionAtLeast } from './pinned-binary'
import type { Download } from './pinned-binary'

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

export interface ResolveNuOptions {
  env?: NodeJS.ProcessEnv
  /** The directory the downloaded release is kept in. Defaults to `$XDG_CACHE_HOME/promptless/nu`, or `~/.cache/promptless/nu`. */
  cacheDir?: string
  platform?: NodeJS.Platform
  arch?: string
  /** Fetches a release asset. Defaults to `fetch`. */
  download?: Download
  /** Hears that a download starts, so the caller can say why the first run waits. */
  onDownload?: (version: string) => void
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
  if (versionAtLeast('nu', NU_VERSION, env)) return 'nu'

  const cached = join(opts.cacheDir ?? cacheDirectory(env, 'nu'), NU_VERSION, 'nu')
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
  await installRelease(
    {
      tool: 'nushell',
      version: NU_VERSION,
      url: `https://github.com/nushell/nushell/releases/download/${NU_VERSION}/${release.asset}`,
      asset: release.asset,
      sha256: release.sha256,
      member: join(release.asset.replace(/\.tar\.gz$/, ''), 'nu'),
    },
    cached,
    opts.download ?? fetchAsset,
    'Install nushell and put `nu` on PATH, or set PROMPTLESS_NU.',
    (message) => new NuUnavailableError(message),
  )
  return cached
}

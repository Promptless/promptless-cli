// Finds the Vale binary that `promptless-terms lint` and `vale-sync` run, which the nushell script
// asks for through resolve-tool once a run needs it: PROMPTLESS_VALE, `vale` on PATH when it is
// new enough, or the pinned release, downloaded once into the cache and checked against the
// SHA-256 the Vale release publishes for it.

import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { cacheDirectory, fetchAsset, installRelease, versionAtLeast } from './pinned-binary'
import type { Download } from './pinned-binary'

/** The Vale release the Promptless runtime image builds, which Promptless's agents lint with. */
export const VALE_VERSION = '3.23.0'

/**
 * The release asset for each platform and architecture, with its SHA-256 from the release's
 * vale_3.23.0_checksums.txt (https://github.com/vale-cli/vale/releases/tag/v3.23.0).
 */
export const VALE_ASSETS: Readonly<Record<string, { asset: string; sha256: string }>> = {
  'darwin-arm64': {
    asset: 'vale_3.23.0_macOS_arm64.tar.gz',
    sha256: 'b913574b2c83b541d8bc2d8938e53a58a2fb06bab15135efcc755afb074f4430',
  },
  'darwin-x64': {
    asset: 'vale_3.23.0_macOS_64-bit.tar.gz',
    sha256: '416fdd3ba32e32dc71c87b479cb86757bb6437bcebc7a3e4a095e863b7ce583d',
  },
  'linux-arm64': {
    asset: 'vale_3.23.0_Linux_arm64.tar.gz',
    sha256: '45720aadcb01401ac394641287a2c74e094045a89a450f5edcf98c8969df0884',
  },
  'linux-x64': {
    asset: 'vale_3.23.0_Linux_64-bit.tar.gz',
    sha256: 'cc35445a45186b8f0b01e11c01359694cf941e72cf6ab0fc44774f0e54c9d5fc',
  },
}

/** No usable Vale: none on PATH, and none could be downloaded. */
export class ValeUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ValeUnavailableError'
  }
}

export interface ResolveValeOptions {
  env?: NodeJS.ProcessEnv
  /** The directory the downloaded release is kept in. Defaults to `$XDG_CACHE_HOME/promptless/vale`, or `~/.cache/promptless/vale`. */
  cacheDir?: string
  platform?: NodeJS.Platform
  arch?: string
  /** Fetches a release asset. Defaults to `fetch`. */
  download?: Download
  /** Hears that a download starts, so the caller can say why the first run waits. */
  onDownload?: (version: string) => void
}

/**
 * Return the Vale binary to run: `PROMPTLESS_VALE`, `vale` on PATH when it is at least
 * VALE_VERSION, the cached release, or the release downloaded into the cache now.
 *
 * @throws ValeUnavailableError when there is no usable Vale and none can be downloaded.
 */
export async function resolveVale(opts: ResolveValeOptions = {}): Promise<string> {
  const env = opts.env ?? process.env
  const override = env.PROMPTLESS_VALE
  if (override && override.length > 0) return override
  if (versionAtLeast('vale', VALE_VERSION, env)) return 'vale'

  const cached = join(opts.cacheDir ?? cacheDirectory(env, 'vale'), VALE_VERSION, 'vale')
  if (existsSync(cached)) return cached

  const platform = opts.platform ?? process.platform
  const arch = opts.arch ?? process.arch
  const release = VALE_ASSETS[`${platform}-${arch}`]
  if (release === undefined) {
    throw new ValeUnavailableError(
      `No Vale ${VALE_VERSION} download for ${platform} ${arch}. Install Vale ${VALE_VERSION} or later and put \`vale\` on PATH, or set PROMPTLESS_VALE to its path.`,
    )
  }
  opts.onDownload?.(VALE_VERSION)
  await installRelease(
    {
      tool: 'Vale',
      version: VALE_VERSION,
      url: `https://github.com/vale-cli/vale/releases/download/v${VALE_VERSION}/${release.asset}`,
      asset: release.asset,
      sha256: release.sha256,
      member: 'vale',
    },
    cached,
    opts.download ?? fetchAsset,
    'Install Vale and put `vale` on PATH, or set PROMPTLESS_VALE.',
    (message) => new ValeUnavailableError(message),
  )
  return cached
}

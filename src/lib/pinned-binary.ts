// Downloads a pinned release of a binary the CLI runs, such as nushell or Vale, checks it against
// the SHA-256 recorded in the source, and keeps it in the user's cache.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Fetches a release asset's bytes. */
export type Download = (url: string) => Promise<Uint8Array>

/** One release archive of a pinned binary. */
export interface PinnedRelease {
  /** The tool's name in messages, such as `nushell`. */
  tool: string
  version: string
  url: string
  /** The archive's file name, ending in `.tar.gz`. */
  asset: string
  sha256: string
  /** The binary's path inside the archive. */
  member: string
}

/** Whether `version` is `minimum` or later. */
export function isAtLeast(version: [number, number, number], minimum: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (version[i] !== minimum[i]) return version[i] > minimum[i]
  }
  return true
}

/** The first `major.minor.patch` in `output`, such as the version a `--version` flag prints, or null. */
export function parseVersion(output: string): [number, number, number] | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(output)
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** Whether `command --version` runs and prints `minimum` or a later version. */
export function versionAtLeast(command: string, minimum: string, env: NodeJS.ProcessEnv): boolean {
  const result = spawnSync(command, ['--version'], { env, encoding: 'utf8' })
  if (result.status !== 0) return false
  const version = parseVersion(result.stdout)
  return version !== null && isAtLeast(version, parseVersion(minimum)!)
}

/** The directory a tool's downloads are kept in: `$XDG_CACHE_HOME/promptless/<tool>`, or `~/.cache/promptless/<tool>`. */
export function cacheDirectory(env: NodeJS.ProcessEnv, tool: string): string {
  const xdg = env.XDG_CACHE_HOME
  return join(xdg && xdg.length > 0 ? xdg : join(homedir(), '.cache'), 'promptless', tool)
}

/** Fetch a release asset with `fetch`. */
export async function fetchAsset(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

/**
 * Download `release`, check its SHA-256, and install its binary at `destination`. Nothing is
 * written at `destination` unless the archive matches its checksum and holds the binary.
 *
 * @param remedy What the user can do instead, appended to a download failure's message.
 * @throws The error `unavailable` makes, with the reason, when the download fails, does not
 *   match its SHA-256, or does not unpack.
 */
export async function installRelease(
  release: PinnedRelease,
  destination: string,
  download: Download,
  remedy: string,
  unavailable: (message: string) => Error,
): Promise<void> {
  const { tool, version, url } = release
  let archive: Uint8Array
  try {
    archive = await download(url)
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    throw unavailable(`Could not download ${tool} ${version} from ${url}: ${reason}. ${remedy}`)
  }
  const digest = createHash('sha256').update(archive).digest('hex')
  if (digest !== release.sha256) {
    throw unavailable(`The ${tool} ${version} download from ${url} did not match its SHA-256, so it was not used.`)
  }

  // The work directory sits beside the versions, so the binary moves into place with a rename.
  const cacheRoot = dirname(dirname(destination))
  mkdirSync(cacheRoot, { recursive: true })
  const work = mkdtempSync(join(cacheRoot, '.download-'))
  try {
    const tarball = join(work, release.asset)
    writeFileSync(tarball, archive)
    const extracted = spawnSync('tar', ['-xzf', tarball, '-C', work], { encoding: 'utf8' })
    const binary = join(work, release.member)
    if (extracted.status !== 0 || !existsSync(binary)) {
      throw unavailable(`Could not unpack the ${tool} ${version} download: ${extracted.stderr || `no ${release.member} in it`}`)
    }
    chmodSync(binary, 0o755)
    mkdirSync(dirname(destination), { recursive: true })
    renameSync(binary, destination)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

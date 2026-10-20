import { constants as cryptoConstants, generateKeyPairSync, privateDecrypt } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

// The one-time keypair both sign-in paths use. The CLI sends the public half
// and receives the new API key encrypted to it, so the plaintext key never
// crosses a browser, a proxy, or a response log.

// Protocol version sent as `key_type`. The web app and backend must
// recognize this string and use the matching encryption scheme. v1 is:
//   - RSA-OAEP with SHA-256
//   - 2048-bit RSA modulus
//   - Public key on the wire: base64url(SPKI DER)
//   - Ciphertext on the wire: base64url(RSA-OAEP output)
export const KEY_TYPE = 'v1' as const
const RSA_MODULUS_BITS = 2048

export interface KeyMaterial {
  publicKeyB64u: string
  privateKey: KeyObject
}

export function base64UrlEncode(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

export function base64UrlDecode(input: string): Buffer {
  let s = input.replace(/-/g, '+').replace(/_/g, '/')
  while (s.length % 4 !== 0) s += '='
  return Buffer.from(s, 'base64')
}

/** Generate a fresh RSA keypair. The private key stays in this process. */
export function generateKeypair(): KeyMaterial {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: RSA_MODULUS_BITS,
  })
  const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' })
  return { publicKeyB64u: base64UrlEncode(publicKeyDer), privateKey }
}

/**
 * Decrypt a `v1` encrypted API key.
 *
 * @throws Error when the ciphertext was not encrypted to this private key.
 */
export function decryptApiKey(ciphertextB64u: string, privateKey: KeyObject): string {
  const ciphertext = base64UrlDecode(ciphertextB64u)
  const plaintext = privateDecrypt(
    {
      key: privateKey,
      padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256',
    },
    ciphertext,
  )
  return plaintext.toString('utf8')
}

import { Aes256Gcm, CipherSuite, HkdfSha256 } from '@hpke/core'
import { XWing } from '@hpke/hybridkem-x-wing'

// The one-time keypair both sign-in paths use. The CLI sends the public half
// and receives the new API key encrypted to it, so the plaintext key never
// crosses a browser, a proxy, or a response log.

// Protocol version sent as `key_type`. The web app and the runtime must
// recognize this string and use the matching encryption scheme. v2 is:
//   - HPKE with the X-Wing KEM (ML-KEM-768 and X25519), HKDF-SHA256, and AES-256-GCM
//   - The UTF-8 info string `Promptless CLI v2`
//   - Public key on the wire: base64url(raw X-Wing public key)
//   - Ciphertext on the wire: base64url(encapsulated key followed by the sealed API key)
export const KEY_TYPE = 'v2' as const
const suite = new CipherSuite({ kem: new XWing(), kdf: new HkdfSha256(), aead: new Aes256Gcm() })
const info = new TextEncoder().encode('Promptless CLI v2')

export type PrivateKey = Awaited<ReturnType<typeof suite.kem.generateKeyPair>>['privateKey']

export interface KeyMaterial {
  publicKeyB64u: string
  privateKey: PrivateKey
}

export function base64UrlEncode(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString('base64url')
}

export function base64UrlDecode(input: string): Buffer {
  return Buffer.from(input, 'base64url')
}

/** Generate a fresh X-Wing keypair. The private key stays in this process. */
export async function generateKeypair(): Promise<KeyMaterial> {
  const { publicKey, privateKey } = await suite.kem.generateKeyPair()
  return { publicKeyB64u: base64UrlEncode(new Uint8Array(await suite.kem.serializePublicKey(publicKey))), privateKey }
}

/**
 * Seal `plaintext` to a `v2` public key, as the runtime does when it issues an API key.
 * The CLI only decrypts; tests use this to play the runtime.
 */
export async function encryptApiKey(plaintext: string, publicKeyB64u: string): Promise<string> {
  const recipientPublicKey = await suite.kem.deserializePublicKey(Uint8Array.from(base64UrlDecode(publicKeyB64u)))
  const sealed = await suite.seal({ recipientPublicKey, info }, new TextEncoder().encode(plaintext))
  return base64UrlEncode(Buffer.concat([Buffer.from(sealed.enc), Buffer.from(sealed.ct)]))
}

/**
 * Decrypt a `v2` encrypted API key.
 *
 * @throws Error when the ciphertext was not encrypted to this private key.
 */
export async function decryptApiKey(ciphertextB64u: string, privateKey: PrivateKey): Promise<string> {
  const sealed = Uint8Array.from(base64UrlDecode(ciphertextB64u))
  const enc = sealed.slice(0, suite.kem.encSize)
  const plaintext = await suite.open({ recipientKey: privateKey, enc, info }, sealed.slice(enc.length))
  return Buffer.from(plaintext).toString('utf8')
}

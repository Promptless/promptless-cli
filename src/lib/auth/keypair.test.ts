import assert from 'node:assert/strict'
import { constants as cryptoConstants, createPublicKey, publicEncrypt } from 'node:crypto'
import { describe, it } from 'node:test'

import { base64UrlDecode, base64UrlEncode, decryptApiKey, generateKeypair } from './keypair'

/** Encrypt as the runtime does for `key_type` v1. */
function encryptTo(publicKeyB64u: string, plaintext: string): string {
  const publicKey = createPublicKey({ key: base64UrlDecode(publicKeyB64u), format: 'der', type: 'spki' })
  const ciphertext = publicEncrypt(
    { key: publicKey, padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(plaintext, 'utf8'),
  )
  return base64UrlEncode(ciphertext)
}

describe('keypair', () => {
  it('decrypts a key encrypted to its public half', () => {
    const keys = generateKeypair()
    assert.equal(decryptApiKey(encryptTo(keys.publicKeyB64u, 'sk-pl-round-trip'), keys.privateKey), 'sk-pl-round-trip')
  })

  it('refuses a key encrypted to another keypair', () => {
    const ours = generateKeypair()
    const theirs = generateKeypair()
    assert.throws(() => decryptApiKey(encryptTo(theirs.publicKeyB64u, 'sk-pl-other'), ours.privateKey))
  })

  it('round-trips base64url without padding or URL-unsafe characters', () => {
    const bytes = Buffer.from([0xfb, 0xff, 0xfe, 0x00, 0x3e])
    const encoded = base64UrlEncode(bytes)
    assert.match(encoded, /^[A-Za-z0-9_-]+$/)
    assert.deepEqual(base64UrlDecode(encoded), bytes)
  })
})

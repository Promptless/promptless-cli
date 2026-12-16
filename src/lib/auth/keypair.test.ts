import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { base64UrlDecode, base64UrlEncode, decryptApiKey, encryptApiKey, generateKeypair } from './keypair'

describe('keypair', () => {
  it('decrypts a key encrypted to its public half', async () => {
    const keys = await generateKeypair()
    const sealed = await encryptApiKey('sk-pl-round-trip', keys.publicKeyB64u)
    assert.equal(await decryptApiKey(sealed, keys.privateKey), 'sk-pl-round-trip')
  })

  it('refuses a key encrypted to another keypair', async () => {
    const ours = await generateKeypair()
    const theirs = await generateKeypair()
    const sealed = await encryptApiKey('sk-pl-other', theirs.publicKeyB64u)
    await assert.rejects(decryptApiKey(sealed, ours.privateKey))
  })

  it('round-trips base64url without padding or URL-unsafe characters', () => {
    const bytes = Buffer.from([0xfb, 0xff, 0xfe, 0x00, 0x3e])
    const encoded = base64UrlEncode(bytes)
    assert.match(encoded, /^[A-Za-z0-9_-]+$/)
    assert.deepEqual(base64UrlDecode(encoded), bytes)
  })
})

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { defaultOrganizationName } from './org-name'

describe('defaultOrganizationName', () => {
  it('uses --org-name first', () => {
    assert.equal(defaultOrganizationName({ flag: 'Acme Labs', email: 'dev@acme.com', gitRemoteOwner: 'acme' }), 'Acme Labs')
  })

  it('uses the capitalized first label of a work-email domain', () => {
    assert.equal(defaultOrganizationName({ flag: null, email: 'dev@acme.co.uk', gitRemoteOwner: 'other' }), 'Acme')
  })

  it('falls back to the git remote owner for a personal email', () => {
    assert.equal(defaultOrganizationName({ flag: null, email: 'dev@Gmail.com', gitRemoteOwner: 'acme-inc' }), 'acme-inc')
  })

  it('falls back to the local part without a remote', () => {
    assert.equal(defaultOrganizationName({ flag: null, email: 'ada.l@proton.me', gitRemoteOwner: null }), 'ada.l')
  })
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { secureStorage } from './secure-storage.js'

test('Spotify storage reopens with the same vault key and fails closed on loss or corruption', () => {
  let key
  const vault = {
    getSecret: () => key,
    setSecret: (value) => {
      key = value
    },
  }
  const value = 'test-fixture'
  const first = secureStorage(vault).encryptString(value)
  const reopened = secureStorage(vault)
  assert.equal(first.includes(value), false)
  assert.equal(reopened.decryptString(first), value)
  assert.notDeepEqual(reopened.encryptString(value), first)
  first[0] ^= 1
  assert.throws(() => reopened.decryptString(first))
  key = undefined
  assert.throws(() => reopened.decryptString(first))
  assert.equal(key, undefined)
  assert.equal(secureStorage(undefined).isEncryptionAvailable(), false)
})

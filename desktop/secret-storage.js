// Whether Electron can keep a secret here. On Linux without a secret store it still says encryption works, with a key anyone can read.
export function secretStorage(safeStorage) {
  if (!safeStorage?.isEncryptionAvailable?.())
    return { ok: false, reason: 'Secure storage is not available on this computer, so Kept will not save the key.' }
  if (safeStorage.getSelectedStorageBackend?.() === 'basic_text')
    return {
      ok: false,
      reason: 'This computer has no secret store (such as GNOME Keyring or KWallet), so Kept will not save the key.',
    }
  return { ok: true, reason: '' }
}

// The queue owns a different occurrence even when the same song plays twice.
export function providerBridge(call, onChange) {
  let session
  return {
    status: () => call('status'),
    connect: (clientId) => call('connect', clientId),
    disconnect: () => call('disconnect'),
    devices: (refresh) => call('devices', refresh === true),
    setSetting: (key, value) => call('set-setting', { key, value }),
    selectDevice: (id) => call('select-device', id),
    open: (ref) => call('open', ref),
    library: (page) => call('library', page),
    search: (query, offset = 0) => call('search', { query, offset }),
    command: (action, value) => {
      if (action === 'play') session = crypto.randomUUID()
      return call('command', { action, value, session })
    },
    playback: (purpose) => call('playback', { session, purpose }),
    release: () => call('release', session),
    onChange,
  }
}

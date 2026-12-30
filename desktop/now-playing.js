import { isMusicDocument } from './service-lifecycle.js'

const MAX_TEXT = 512
const MAX_ARTWORK = 256 * 1024
const field = (value) => (typeof value === 'string' ? value.slice(0, MAX_TEXT).toWellFormed() : '')
const seconds = (value) => (Number.isFinite(value) && value >= 0 ? value : 0)

export function loadNowPlaying(file) {
  if (process.platform !== 'darwin') return
  const addon = { exports: {} }
  try {
    process.dlopen(addon, file)
    return nowPlaying(addon.exports.publish)
  } catch (error) {
    console.warn('Native Now Playing unavailable:', error.message)
  }
}

// A frame replacement can briefly leave two windows alive. A late teardown or
// command must never clear or control the new queue.
export function nowPlaying(publish) {
  let current
  let generation = 0
  let latestWindow = 0
  function command(owner, action, position) {
    if (current?.owner !== owner || current.contents.isDestroyed()) return
    current.contents.send('desktop:remote-command', current.entry, action, position)
  }
  return function attach(contents) {
    const windowId = ++latestWindow
    function clear() {
      if (current?.contents !== contents) return
      current = undefined
      publish()
    }
    contents.ipc.on('desktop:now-playing', (event, item) => {
      if (event.senderFrame !== contents.mainFrame || !isMusicDocument(event.senderFrame?.url)) return
      if (item === undefined) return clear()
      if (!Number.isSafeInteger(item?.entry) || typeof item.playing !== 'boolean') return
      if (current && current.windowId > windowId) return
      if (current?.contents !== contents || current.entry !== item.entry) {
        if (!item.playing && current?.contents !== contents) return
        current = { contents, windowId, entry: item.entry, owner: ++generation }
      }
      const duration = seconds(item.duration)
      const artwork = typeof item.artwork === 'string' && item.artwork.length <= MAX_ARTWORK ? item.artwork : undefined
      publish(
        JSON.stringify({
          owner: current.owner,
          title: field(item.title),
          artist: field(item.artist),
          album: field(item.album),
          playing: item.playing,
          seekable: item.seekable === true && duration > 0,
          duration,
          position: Math.min(duration || Infinity, seconds(item.position)),
          artwork,
        }),
        command,
      )
    })
    contents.on('did-start-navigation', (event) => {
      if (event.isMainFrame && !event.isSameDocument) clear()
    })
    contents.on('render-process-gone', clear)
    contents.once('destroyed', clear)
  }
}

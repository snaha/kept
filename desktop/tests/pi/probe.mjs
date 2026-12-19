// Serialized into the isolated page alongside the existing audit bootstrap.
export function probe({ username, password, limitCoverWarming, durationMs, importing, rangeBytes, rangeInterval }) {
  // Use browser history storage. The standalone audit history service isn't running here.
  delete window.musicHistory
  const status = window.desktop.status
  window.desktop.limitCoverWarming = limitCoverWarming
  window.desktop.status = async () => ({ ...(await status()), username, password })

  const SAMPLE_MS = 100
  const SECOND = 1000
  const LONG_FRAME_MS = 50
  const gaps = []
  const ranges = []
  const RANGE_STEP = 48_000
  const PARTIAL_CONTENT = 206
  // Chromium can buffer the whole track. Probe fresh reads through the same
  // endpoint while the scanner runs, even if the player needs no more bytes.
  async function checkRange(audio, second) {
    const offset = second * RANGE_STEP
    const before = performance.now()
    const reply = await fetch(audio.currentSrc, {
      cache: 'no-store',
      headers: { Range: 'bytes=' + offset + '-' + (offset + rangeBytes - 1) },
    })
    const body = await reply.arrayBuffer()
    if (reply.status !== PARTIAL_CONTENT || body.byteLength !== rangeBytes) throw new Error('Invalid audio range')
    ranges.push(Math.round(performance.now() - before))
  }
  let clicked = false
  let media
  let start
  let initialTime
  let waits = 0
  let errors = 0
  let longFrames = 0
  let previous
  function frame(now) {
    if (previous && now - previous > LONG_FRAME_MS) longFrames++
    previous = now
    requestAnimationFrame(frame)
  }
  // The player owns detached media elements. Their events do not reach document.
  const NativeAudio = window.Audio
  window.Audio = function (...args) {
    const audio = new NativeAudio(...args)
    audio.addEventListener('playing', () => {
      if (media) return
      media = audio
      start = performance.now()
      initialTime = audio.currentTime
      requestAnimationFrame(frame)
      if (importing) {
        void fetch('/import', { method: 'POST' })
          .then(() => checkRange(audio, 0))
          .catch(() => errors++)
      }
    })
    audio.addEventListener('waiting', () => {
      if (media === audio) waits++
    })
    audio.addEventListener('error', () => errors++)
    return audio
  }
  window.Audio.prototype = NativeAudio.prototype

  const timer = setInterval(() => {
    if (!clicked) {
      const play = document.querySelector('button[aria-label="Play current view"]')
      if (!play || play.disabled || !document.querySelector('.tile')) return
      clicked = true
      play.click()
    }
    if (!media) return
    const elapsed = performance.now() - start
    const gap = Math.round(elapsed - SECOND * (media.currentTime - initialTime))
    if (elapsed >= (gaps.length + 1) * SECOND) {
      gaps.push(gap)
      if (gaps.length % rangeInterval === 1 && elapsed < durationMs) {
        void checkRange(media, gaps.length).catch(() => errors++)
      }
    }
    if (elapsed < durationMs) return
    clearInterval(timer)
    const tiles = document.querySelectorAll('.tile').length
    const loaded = [...document.querySelectorAll('.tile img')].filter((image) => image.naturalWidth).length
    void fetch('/result', {
      method: 'POST',
      body: JSON.stringify({ elapsed, gaps, ranges, waits, errors, longFrames, tiles, loaded, paused: media.paused }),
    })
  }, SAMPLE_MS)
}

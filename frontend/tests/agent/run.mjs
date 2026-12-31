import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pluginFree } from './fixture.mjs'
import { songs } from './data.mjs'

const output =
  process.env.MUSIC_AUDIT_OUTPUT ||
  path.resolve(import.meta.dirname, '../../../.audit-results', new Date().toISOString().replace(/[:.]/g, '-'))
await mkdir(output, { recursive: true })
const cli = process.env.MUSIC_AGENT_BROWSER || 'agent-browser'
const args = ['--session', process.env.MUSIC_AUDIT_SESSION || 'music-regressions']
let started = false
let mobile = false
const PHONE_WIDTH = 390
const PHONE_TOOLBAR_MAX_HEIGHT = 108
const PHONE_TOUCH_TARGET = 44
const PHONE_INPUT_FONT = 16
const run = (...command) => {
  const env = { ...process.env }
  if (started) delete env.AGENT_BROWSER_EXECUTABLE_PATH
  started = true
  if (
    ['click', 'focus'].includes(command[0]) &&
    ['Library', 'Advanced', 'Layout', 'Background', 'Theme', ...(mobile ? ['Settings'] : [])].some(
      (label) => command[1] === `button[aria-label="${label}"]`,
    )
  ) {
    const expanded = execFileSync(
      cli,
      [...args, 'eval', 'document.querySelector(".bar-modes > button").getAttribute("aria-expanded")'],
      { encoding: 'utf8', timeout: 30000, env },
    ).trim()
    if (!expanded.includes('true'))
      execFileSync(cli, [...args, 'click', 'button[aria-label="Display"]'], {
        encoding: 'utf8',
        timeout: 30000,
        env,
      })
  }
  return execFileSync(cli, [...args, ...command], { encoding: 'utf8', timeout: 30000, env })
}
const evaluate = (code) => run('eval', code)
const assert = (condition, message) =>
  evaluate(`(() => { if (!(${condition})) throw new Error(${JSON.stringify(message)}); return 'PASS'; })()`)
const button = (name) => `button[aria-label="${name}"]`
const capture = (size, name) => run('screenshot', path.join(output, `${size}-${name}.png`))
// A two-row toolbar can cover the center of the first tile. Click the
// exposed artwork, verifying that the cover itself receives the pointer.
const openCover = (selector = '.tile-wrap:first-child .tile') => {
  // A mode change can finish fetching its tiles after the click returns.
  run('wait', selector)
  const [x, y] = JSON.parse(
    evaluate(`(() => {
    const tile = document.querySelector('${selector}')
    const rect = tile.getBoundingClientRect()
    const top = Math.max(rect.top, document.querySelector('.browse').offsetHeight)
    return [Math.round(rect.left + rect.width / 2), Math.round((top + rect.bottom) / 2)]
  })()`),
  )
  run('mouse', 'move', String(x), String(y))
  assert(
    `document.querySelector('${selector}').contains(document.elementFromPoint(${x},${y}))`,
    'Exposed artwork must open the collection',
  )
  run('mouse', 'down')
  run('mouse', 'up')
}
const clickBarBackground = () => {
  const [x, y] = JSON.parse(
    evaluate(
      `(() => { const r=document.querySelector('.bar').getBoundingClientRect(); return [r.left+1,r.top+r.height/2]; })()`,
    ),
  )
  assert(
    `document.elementFromPoint(${x},${y})?.classList.contains('bar-toggle')`,
    'The left edge of the playback bar must reach its full-width background target',
  )
  assert(
    `document.elementFromPoint(document.querySelector('.bar').getBoundingClientRect().right - 1, ${y})?.classList.contains('bar-toggle')`,
    'The right edge must reach the same playback target',
  )
  run('mouse', 'move', String(x), String(y))
  run('mouse', 'down')
  run('mouse', 'up')
}
// Where a light preset stands among the visualizer's, as Math.random would pick it.
const LIGHT_PRESET = 0.095
const DOCK_BREAKPOINT = 1000
const DOCK_WIDTH = 360
const BAR_MAX_WIDTH = 1080
const checkBarWidths = (available) => {
  const width = Math.min(available, BAR_MAX_WIDTH)
  assert(
    `['.browse', '.bar'].every(selector => {
    const bar = document.querySelector(selector)
    const rect = bar.querySelector('.bar-content').getBoundingClientRect()
    return bar.getBoundingClientRect().left === 0 && bar.offsetWidth === ${available}
      && (selector !== '.bar' || bar.querySelector('.bar-toggle').offsetWidth === ${available})
      && rect.width === ${width} && rect.left === ${(available - width) / 2}
  })`,
    'Both bars must span the library and center their width-limited controls',
  )
}
const SEARCH_MAX_WIDTH = 960
const SEARCH_FIELD_HEIGHT = 44
const checkSearchLayout = () => {
  assert(
    `(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect()
    const modes = rect('.library-modes')
    const field = rect('.browse-search')
    const type = rect('.collection-filter .library-select-field')
    const close = rect('.close-search')
    const header = rect('.results header')
    const bar = rect('.browse')
    return bar.left === 0 && bar.right === innerWidth
      && rect('.browse .bar-content').width === Math.min(innerWidth, ${SEARCH_MAX_WIDTH}) && field.height === ${SEARCH_FIELD_HEIGHT}
      && field.height === type.height && field.height === close.height
      && field.top === close.top && (field.top === type.top || type.top > field.bottom)
      && rect('.close-search svg').left > field.right && close.right <= innerWidth
      && modes.left === header.left && modes.width > 0 && close.right === header.right && header.top >= bar.bottom
      && getComputedStyle(document.querySelector('.browse-search')).borderRadius === getComputedStyle(document.querySelector('.collection-filter .library-select-field')).borderRadius
  })()`,
    'Search controls and results must share edges, field heights and corner radii without covering the count',
  )
}
const results = []
try {
  const viewports = [
    [1920, 1080],
    [1440, 900],
    [1024, 768],
    [390, 844],
  ].filter(
    ([width, height]) => !process.env.MUSIC_AUDIT_VIEWPORT || process.env.MUSIC_AUDIT_VIEWPORT === `${width}x${height}`,
  )
  if (!viewports.length) throw new Error('Unknown MUSIC_AUDIT_VIEWPORT')
  for (const [width, height] of viewports) {
    const size = `${width}x${height}`
    mobile = width === PHONE_WIDTH
    console.log(`${size}: starting`)
    run('set', 'viewport', String(width), String(height))
    run('open', process.env.MUSIC_AUDIT_URL || `http://127.0.0.1:${process.env.MUSIC_AUDIT_PORT || 4178}`)
    run('wait', '.tile-wrap')
    assert(
      `document.querySelector('[aria-label="Sort library"]').value==='Artist name'`,
      'Library must open sorted by artist',
    )
    run('mouse', 'move', '0', '0')
    run('wait', '200')
    assert(
      `document.querySelector('.library-controls').scrollWidth <= document.querySelector('.library-controls').clientWidth &&
      document.querySelector('.sort-direction').getBoundingClientRect().right <= innerWidth`,
      'Sort direction must be visible without horizontal scrolling',
    )
    checkBarWidths(width)
    if (mobile) {
      assert(
        `document.querySelector('.browse').offsetHeight <= ${PHONE_TOOLBAR_MAX_HEIGHT} && !document.querySelector('.tile-play .only')`,
        'The phone wall needs two compact rows and one play target per cover',
      )
      evaluate('document.querySelector(".browse").scrollTop = innerHeight')
      assert(
        'document.querySelector(".browse").scrollTop === 0',
        'The closed phone menu must not let a swipe scroll away the toolbar',
      )
      openCover('.tile-wrap:nth-child(2) .tile')
      run('click', '.bar .primary')
      run('wait', '.tile-wrap:nth-child(2).listening')
      assert(
        `document.querySelector('.tile-wrap:nth-child(2)').classList.contains('listening')`,
        'Empty transport plays the visible second album',
      )
      run('reload')
      run('wait', '.tile-wrap')
    }
    capture(size, 'library')
    const openField = (label) => {
      const field = `input[aria-label="${label}"]`
      run('click', field)
      run(
        'wait',
        '--fn',
        `document.querySelector('${field}').ariaExpanded==='true' && !!document.querySelector('.library-select-menu[data-state=open] [role=option]')`,
      )
      assert(
        `document.activeElement.matches('${field}') && document.activeElement.value===''`,
        `Clicking ${label} must open the list ready to type`,
      )
    }
    for (const label of ['Show music', 'Sort library']) {
      const options = label === 'Sort library' ? 'Sort options' : undefined
      if (mobile && options) run('click', button(options))
      openField(label)
      run('press', 'Escape')
      run('wait', '--fn', `!document.querySelector('.library-select-menu')`)
      if (mobile && options) run('click', button(options))
    }
    assert(
      `getComputedStyle(document.querySelector('.tile-info')).opacity === '1' && getComputedStyle(document.querySelector('.tile-title small')).display !== 'none'`,
      'Album and artist must be visible at rest',
    )
    evaluate('document.activeElement?.blur()')
    run('mouse', 'move', String(width / 2), String(height / 2))
    run('wait', '3200')
    run('hover', '.tile-wrap:first-child')
    run('wait', '200')
    assert(`getComputedStyle(document.querySelector('.tile-info')).opacity === '1'`, 'Hover must reveal details')
    capture(size, 'card-hover')
    assert(
      `(() => { const el=document.querySelector('.tile-play .collection-play'); const r=el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)); })()`,
      'Artwork must not obscure the separate play action',
    )
    run('mouse', 'move', '0', '0')
    run('focus', '.tile-wrap:first-child .tile-play .collection-play')
    run(
      'wait',
      '--fn',
      `document.querySelector('.browse').getBoundingClientRect().bottom <= document.activeElement.getBoundingClientRect().top`,
    )
    run(
      'wait',
      '--fn',
      `document.querySelector('.tile-wrap:first-child').matches(':focus-within') && getComputedStyle(document.querySelector('.tile-info')).opacity === '1'`,
    )
    capture(size, 'card-focus')
    evaluate('document.activeElement?.blur()')
    run('mouse', 'move', String(width / 2), String(height / 2))
    run('wait', '3200')
    openCover()
    run('wait', '.album-view')
    assert(
      `!window.__auditCommands.some(c=>c[0]==='play') && document.querySelector('.album-view .detail-cover')`,
      'Cover must open album details without starting playback',
    )
    capture(size, 'album-details')
    if (mobile) run('click', button('Find a track'))
    run('fill', '[aria-label="Search tracks"]', 'no-such-song')
    run('click', '.album-view .notice button')
    assert(
      `document.activeElement.ariaLabel==='Search tracks' && document.querySelector('.album-view .track-row')`,
      'Clearing the track filter restores rows and input focus',
    )
    run('click', button('Back to music'))
    for (const shortcut of ['/', 'Control+k']) {
      openCover()
      run('wait', '.album-view')
      run('press', shortcut)
      assert(
        `!document.querySelector('.album-view') && document.activeElement.getAttribute('aria-label')==='Search library'`,
        'Search shortcuts must close album details before focusing the library',
      )
      run('press', 'Escape')
    }
    openCover()
    run('wait', '.album-view')
    run('press', 'q')
    run('wait', '.now-playing')
    assert(`document.activeElement.ariaLabel==='Close now playing'`, 'Queue must take focus from album detail')
    run('press', 'Escape')
    run('wait', '--fn', '!document.querySelector(".now-playing")')
    assert(
      `document.activeElement.classList.contains('bar-toggle')`,
      'Details to Queue to Escape must restore playback focus after the details opener disappears',
    )
    run('mouse', 'move', String(width / 2), String(height / 2))
    if (!mobile) run('wait', '--fn', `document.querySelector('.browse').classList.contains('hidden')`)
    run('hover', '.tile-wrap:first-child')
    run('click', '.tile-wrap:first-child .tile-play .collection-play')
    run('wait', '--fn', '!!document.querySelector(".tile-wrap.listening")')
    assert(
      `window.__auditCommands.some(c=>c[0]==='play') && document.querySelector('.tile-wrap.listening .listening')`,
      'Separate play must start included tracks and show the listening icon',
    )
    run(
      'wait',
      '--fn',
      'window.__auditAudio[0].readyState>=3 && window.__auditAudio[0].currentTime>.2 && window.__auditAudio[0].duration===180',
    )
    if (mobile) {
      openCover()
      run('click', button('Album menu'))
      run('click', 'button:text-is("Play only this album")')
      run('click', button('Back to music'))
    } else run('click', '.tile-wrap:first-child .tile-play .only')
    run(
      'wait',
      '--fn',
      'window.__auditCommands.filter(command => command[0] === "play").length === 2 && !window.__auditAudio[0].paused',
    )
    assert("!document.querySelector('.album-view')", 'Album-only play must stay on the wall')
    run('click', '.bar .btns button[aria-label="Pause"]')
    run('wait', '--fn', '!!document.querySelector(".bar .btns button[aria-label=Play]")')
    assert(`!document.querySelector('.now-playing')`, 'Transport must control playback without opening the player')
    assert(
      `document.querySelector('.bar .progress').getBoundingClientRect().width > 0`,
      'Playing a track must expose seek',
    )
    capture(size, 'transport')
    run('focus', '.bar-toggle')
    clickBarBackground()
    if (mobile) {
      run('wait', '#mobile-song')
      assert(
        `document.querySelector('.scroll').inert && document.querySelector('#mobile-song h1').textContent === document.querySelector('.bar .meta b').textContent && document.querySelector('#mobile-song img').width > innerWidth / 2`,
        'Now Playing must identify the song with large artwork',
      )
      capture(size, 'mobile-song')
      run('click', button('Next track'))
      run('wait', '--fn', 'document.querySelector("#mobile-song h1").textContent.includes("song 2")')
      run('click', button('Previous track'))
      run('wait', '--fn', 'document.querySelector("#mobile-song h1").textContent.includes("song 1")')
      run('click', '.bar .primary[aria-label="Pause"]')
      run('click', '#mobile-song .album')
    }
    run('wait', '.album-view')
    assert(
      `document.querySelector('.album-view h1').textContent===document.querySelector('.tile-wrap.current .tile').getAttribute('aria-label').replace(/^Open /, '').split(' — ')[0]`,
      'The full-width bar target must open the playing album',
    )
    assert(
      `[...document.querySelectorAll('.browse,.scroll,.empty-library,.results')].every(element=>element.closest('[inert]'))`,
      'The album view must isolate covered library controls while playback controls remain available',
    )
    for (let index = 0; index < 20; index++) {
      run('press', 'Tab')
      assert(
        `document.hasFocus() && document.activeElement!==document.body && !document.activeElement.closest('.browse,.scroll,.empty-library')`,
        'Artwork keyboard navigation must retain a focus owner outside covered content',
      )
    }
    assert(`!document.querySelector('.bar').inert`, 'Artwork must keep playback available')
    // The visualizer picks its preset at random and some take ten times the work of others, which a machine without a
    // graphics card cannot do in time: always the same light one here.
    evaluate(`window.__auditRandom = Math.random; Math.random = () => ${LIGHT_PRESET}; true`)
    run('press', 'v')
    run('wait', '.vis:not(.bg)')
    run('press', 'v')
    run('wait', '--fn', '!document.querySelector(".vis:not(.bg)")')
    evaluate('Math.random = window.__auditRandom; true')
    assert(
      `document.querySelector('.album-view') && document.hasFocus()`,
      'Visualizer shortcut must open and close while artwork keeps its focus boundary',
    )
    assert(
      `getComputedStyle(document.querySelector('.bar')).getPropertyValue('--play-surface').trim() !== ''`,
      'Player must share its artwork palette',
    )
    assert(`document.documentElement.scrollWidth<=innerWidth`, 'The album view must fit the viewport')
    capture(size, 'album-from-bar')
    if (mobile) {
      run('click', '.album-view .remix')
      run(
        'wait',
        '--fn',
        'document.querySelector(".album-view .generated img")?.naturalWidth > 0 && document.querySelector(".bar .left img")?.src.startsWith("blob:")',
      )
      capture(size, 'album-remix')
      run('press', 'Escape')
      run(
        'wait',
        '--fn',
        'document.querySelector("#mobile-song img")?.src.startsWith("blob:") && document.querySelector("#mobile-song img").naturalWidth > 0',
      )
      capture(size, 'mobile-song-remix')
      run('click', '#mobile-song .album')
      run('click', button('Original cover'))
      run(
        'wait',
        '--fn',
        'document.querySelector(".album-view img.detail-cover")?.naturalWidth > 0 && !document.querySelector(".bar .left img").src.startsWith("blob:")',
      )
    }
    run('press', 'Escape')
    run('wait', '--fn', '!document.querySelector(".album-view")')
    if (mobile) {
      run('wait', '#mobile-song')
      run('press', 'Escape')
    }
    assert(
      `document.activeElement.classList.contains('bar-toggle')`,
      'Escape must close the album and restore its opening bar control',
    )
    run('click', button('Queue and history'))
    run('wait', '.now-playing')
    assert(
      `document.querySelector('.now-playing .detail-cover') !== null && !document.querySelector('.album-view')`,
      'The queue must show the current track artwork',
    )
    if (width >= DOCK_BREAKPOINT) {
      run(
        'wait',
        '--fn',
        `document.querySelector('.now-playing').getBoundingClientRect().left===innerWidth-${DOCK_WIDTH}`,
      )
      assert(
        `!document.querySelector('.scroll').inert && ['.scroll','.browse','.bar'].every(selector=>document.querySelector(selector).getBoundingClientRect().right<=innerWidth-${DOCK_WIDTH})`,
        'The dock must leave the library and transport usable beside it',
      )
    } else {
      assert(
        `document.querySelector('.scroll').inert && document.querySelector('.now-playing').getBoundingClientRect().bottom<=document.querySelector('.bar').getBoundingClientRect().top`,
        'The phone queue must cover the library while leaving transport accessible',
      )
    }
    checkBarWidths(width >= DOCK_BREAKPOINT ? width - DOCK_WIDTH : width)
    capture(size, 'now-playing')
    run('click', '.now-playing .song:first-child .track-menu')
    assert(`!!document.querySelector('.now-playing [popover]:popover-open')`, 'Track actions must open on demand')
    run('press', 'Escape')
    assert(
      `document.querySelector('.now-playing') && !document.querySelector('.now-playing [popover]:popover-open')`,
      'Escape must close track actions before the player',
    )
    run('press', 'Escape')
    run('wait', '--fn', '!document.querySelector(".now-playing")')
    const returnedFocus = run('eval', 'document.activeElement.outerHTML').trim()
    assert(
      `!document.querySelector('.now-playing') && document.activeElement.getAttribute('aria-label')==='Queue and history'`,
      `Escape must close now playing and restore its opening Menu control; active=${returnedFocus}`,
    )

    evaluate('document.activeElement?.blur()')
    run('press', 'ArrowRight')
    run('wait', '350')
    assert(`document.querySelector('.bar .meta b').textContent.includes('song 2')`, 'Right arrow must advance playback')
    run('press', 'ArrowLeft')
    run('wait', '350')
    assert(
      `document.querySelector('.bar .meta b').textContent.includes('song 1')`,
      'Left arrow must return to the previous track',
    )
    run('click', button('Pause'))
    evaluate('document.activeElement?.blur()')
    run('press', '/')
    run('wait', '200')
    assert(`document.activeElement.getAttribute('aria-label')==='Search library'`, 'Slash must reveal and focus search')
    run('press', 'q')
    run('mouse', 'move', '1', String(height - 1))
    run('mouse', 'move', String(width - 1), String(height - 1))
    assert(
      `document.activeElement.getAttribute('aria-label')==='Search library' && !document.querySelector('.now-playing')`,
      'Bottom corners must not open the player or steal typing focus',
    )
    assert(
      `document.activeElement.value==='q' && !document.querySelector('.now-playing')`,
      'Typing shortcuts must enter text rather than open views',
    )
    run('press', 'Escape')
    assert(`document.activeElement.value===''`, 'Escape in search must clear the query first')
    run('press', 'Escape')
    assert(
      `document.activeElement.getAttribute('aria-label')!=='Search library'`,
      'Escape in empty search must exit it',
    )
    evaluate('document.activeElement?.blur()')
    run('press', 'Control+k')
    assert(`document.activeElement.getAttribute('aria-label')==='Search library'`, 'Control K must focus search')
    run('press', 'Escape')
    evaluate('document.activeElement?.blur()')
    run('press', 'q')
    run('wait', '300')
    assert(`!!document.querySelector('.now-playing')`, 'Q must open the player')
    run('click', '#player-tab-history')
    run('wait', '400')
    assert(
      `document.querySelectorAll('.recent-song').length>=3 && document.querySelector('.recent-song').innerText.includes('Album')`,
      'SQLite history must retain playback origins',
    )
    run('fill', '[aria-label="Search listening history"]', 'no-such-song')
    run('wait', '400')
    assert(
      `!document.querySelector('.recent-song') && document.body.innerText.includes('No plays match')`,
      'History search must show a useful no-match state',
    )
    run('click', '.now-playing .empty .clear-history')
    run('wait', '.recent-song')
    assert(
      `document.activeElement.ariaLabel==='Search listening history' && !document.activeElement.value`,
      'Clearing a history filter must restore the search field',
    )
    run('fill', '[aria-label="Search listening history"]', 'Included')
    run('wait', '400')
    assert(
      `document.querySelectorAll('.recent-song').length>=3`,
      'History full-text search must restore matching plays',
    )
    capture(size, 'sqlite-history')
    run('click', '#player-tab-queue')
    run('press', 'Escape')
    run('wait', '200')
    evaluate('document.activeElement?.blur()')
    run('press', 's')
    run('wait', '300')
    assert(`document.querySelector('.settings-dialog[open] h1')?.textContent==='Settings'`, 'S must open Settings')
    run('press', 'Escape')
    run('wait', '200')
    assert(`!document.querySelector('.settings-dialog[open]')`, 'Escape must close Settings')
    run('press', '?')
    assert(`!!document.querySelector('[aria-label="Keyboard shortcuts"]')`, 'Shortcut help must be discoverable')
    assert(
      `!document.querySelector('.scroll').inert && !document.querySelector('.browse').inert`,
      'Non-modal shortcuts must leave the library interactive',
    )
    capture(size, 'keyboard-help')
    run('press', 'Escape')
    run('click', button('Queue and history'))
    run('focus', 'button[aria-label="Playback options"]')
    run('press', '?')
    assert(
      `!document.querySelector('.now-playing').inert && document.activeElement.getAttribute('aria-label')==='Close keyboard shortcuts'`,
      'Shortcuts must take initial focus without disabling Queue',
    )
    run('press', 'Escape')
    assert(
      `!document.querySelector('.now-playing').inert && document.activeElement.getAttribute('aria-label')==='Playback options'`,
      'Closing shortcuts must restore its Queue opener',
    )
    run('press', 'Escape')
    run('click', button('Queue and history'))
    run('focus', 'button[aria-label="Playback options"]')
    run('press', 'ArrowDown')
    assert(
      `document.activeElement.closest('#playback-options')!==null`,
      'Playback options arrow key must open and focus its menu',
    )
    run('press', 'End')
    assert(
      `document.activeElement.getAttribute('aria-label')==='Random from the grid'`,
      'End must focus the last playback option',
    )
    run('press', 'Escape')
    assert(
      `document.activeElement.getAttribute('aria-label')==='Playback options' && document.querySelector('.now-playing')`,
      'Playback menu Escape must restore its trigger without closing the player',
    )
    run('press', 'Escape')
    assert(
      `document.activeElement.getAttribute('aria-label')==='Queue and history'`,
      'Closing the player must restore the bottom menu trigger',
    )
    const commandsBeforeDiscovery = run('eval', 'window.__auditCommands.length').trim()
    run('mouse', 'move', String(width / 2), '35')
    run('wait', '350')
    assert(
      `!document.querySelector('.browse').classList.contains('hidden')`,
      'Approaching the top edge must reveal the toolbar before reaching the edge',
    )
    run('click', button('Dig into your music'))
    run('wait', '.mixed .record-play')
    assert(
      `document.querySelector('.mixed [data-collection-id]') && !document.querySelector('.mixed.captions')`,
      'Dig mixes records and sleeves without captions by default',
    )
    capture(size, 'mixed-dig')
    if (mobile) run('click', '.tabs button:nth-child(3)')
    run('focus', '.mix [role=slider]')
    run('press', 'End')
    run(
      'wait',
      '--fn',
      `!!document.querySelector('.record-play') && !document.querySelector('.grid [data-collection-id]')`,
    )
    run('press', 'Home')
    run('wait', '--fn', `!document.querySelector('.record') && !!document.querySelector('.grid [data-collection-id]')`)
    run('click', '.presets .reset-preset')
    run('wait', '.mixed .record-play')
    if (mobile) run('click', '.tabs button:first-child')
    run('hover', '.random-pick')
    run('mouse', 'down')
    try {
      assert(
        `(() => {
          const pick = document.querySelector('.random-pick')
          return pick.matches(':active') && getComputedStyle(pick).color === getComputedStyle(pick.parentElement).color
        })()`,
        'Pressed Random pick must retain the toolbar foreground',
      )
    } finally {
      run('mouse', 'up')
    }
    // A pick outside the mounted rows renders after the grid handles its scroll event.
    run('wait', '.grid .discovered')
    assert(`window.__auditCommands.length === ${commandsBeforeDiscovery}`, 'Discovery must leave playback alone')
    run('click', button('Albums'))
    const playingBeforeViews = run('eval', 'document.querySelector(".bar .meta").innerText').trim()
    run('click', button('Playlists'))
    run('wait', '.tile[aria-label^="Open Quiet evenings"]')
    assert(
      `document.querySelector('.library-modes [aria-pressed=true]').textContent.trim()==='Playlists' && document.querySelector('.bar .meta').innerText===${playingBeforeViews}`,
      'Switching to playlists must preserve playback',
    )
    run('focus', '.playlist .tile')
    run('wait', '--fn', `getComputedStyle(document.querySelector('.playlist .tile-info')).opacity === '1'`)
    assert(
      `document.querySelector('.playlist .tile-title').innerText.includes('Quiet evenings')`,
      'Playlist names must use the album caption on focus',
    )
    if (mobile)
      assert(
        `!document.querySelector('.playlist .only') && document.querySelector('.playlist .collection-play').getBoundingClientRect().top >= document.querySelector('.browse').clientHeight`,
        'Mobile playlists have one unobscured action',
      )
    else
      assert(
        `['.playlist .tile-title','.playlist .collection-play','.playlist .only'].every(selector => document.querySelector(selector).getBoundingClientRect().top >= document.querySelector('.browse').clientHeight)`,
        'The toolbar must clear playlist titles and both playback actions',
      )
    if (!mobile)
      assert(
        `document.querySelector('.playlist .only').getBoundingClientRect().bottom <= document.querySelector('.playlist .tile-title').getBoundingClientRect().top`,
        'Play only must clear the title',
      )
    capture(size, 'playlists')
    run('click', button('Albums'))
    run('wait', '--fn', 'document.querySelectorAll(".tile-wrap").length>10')

    assert(
      `document.querySelector('.compact-bar').getBoundingClientRect().right<=innerWidth && document.querySelectorAll('[aria-label="Search library"]').length===1`,
      'The compact toolbar must fit the viewport and keep one search field',
    )
    run('click', button('Display'))
    assert(
      `document.querySelector('[aria-label="Display"]').getAttribute('aria-expanded')==='true' && !document.querySelector('.mode-options').inert`,
      'Selector must expose its mode choices',
    )
    assert(
      `(() => { const menu=document.querySelector('.mode-options').getBoundingClientRect(); const trigger=document.querySelector('[aria-label="Display"]').getBoundingClientRect(); return menu.left>=0 && menu.right<=innerWidth && menu.top>=trigger.bottom && menu.bottom<=innerHeight; })()`,
      'Mode choices must open below the trigger within the viewport',
    )
    run('mouse', 'move', String(width / 2), String(height / 2))
    run('wait', '3200')
    assert(
      `!document.querySelector('.browse').classList.contains('hidden')`,
      'Open selector must pin the toolbar after pointer departure',
    )
    run('click', button('Display'))
    assert(`!document.querySelector('[aria-label="Filter by artist"]')`, 'Secondary filters must be hidden initially')
    run('click', button('Advanced'))
    if (mobile) {
      const artist = `document.querySelector('[aria-label="Filter by artist"]')`
      assert(
        `${artist}.offsetHeight >= ${PHONE_TOUCH_TARGET} && parseFloat(getComputedStyle(${artist}).fontSize) >= ${PHONE_INPUT_FONT}`,
        'The phone artist input needs a full touch target and readable text',
      )
    }
    openField('Filter by artist')
    run('fill', '[aria-label="Filter by artist"]', 'zzzz-no-artist')
    run('wait', '100')
    assert(
      `document.querySelector('[aria-label="Filter by artist"]').getAttribute('aria-expanded')==='true' && document.body.innerText.includes('No matches')`,
      'Typing must open no-match results',
    )
    run('press', 'Escape')
    assert(
      `document.querySelector('[aria-label="Filter by artist"]').value==='All artists'`,
      'Escape must restore the selected label',
    )
    run('fill', '[aria-label="Filter by artist"]', 'Bowie')
    capture(size, 'artist-dropdown')
    run('wait', '--fn', 'document.querySelectorAll("[role=option]").length === 1')
    run('click', '[role="option"]')
    assert(
      `document.querySelector('[aria-label="Filter by artist"]').value==='David Bowie'`,
      'Artist selection must apply',
    )
    if (mobile) run('click', button('Sort options'))
    run('fill', '[aria-label="Sort library"]', 'Album title')
    run('wait', '--fn', 'document.querySelectorAll("[role=option]").length === 1')
    run('click', '[role="option"]')
    assert(`document.querySelector('[aria-label="Sort library"]').value==='Album title'`, 'Sort selection must apply')
    if (mobile) run('click', button('Advanced'))
    run('click', '.filter-tray [data-slot="button"]')
    assert(
      `document.querySelector('[aria-label="Sort library"]').value==='Artist name' && document.querySelector('[aria-label="Filter by artist"]').value==='All artists'`,
      'Reset filters must return to the artist sort',
    )
    run('click', button('Settings'))
    run('wait', '500')
    assert(
      `document.querySelector(${JSON.stringify(button('Settings'))}).getAttribute('aria-pressed')==='true'`,
      'Settings must show selected state',
    )
    capture(size, 'settings')
    assert(
      `document.querySelector('.settings-dialog h2')?.textContent==='Library'`,
      'Settings must open on the music library',
    )
    assert(
      `Array.from(document.querySelectorAll('.settings-dialog details')).every(details=>!details.open)`,
      'Secondary settings must start collapsed',
    )
    assert(
      `(() => { const dialog=document.querySelector('.settings-dialog'); const r=dialog.getBoundingClientRect(); return dialog.matches(':modal') && r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight && Math.abs(r.x+r.width/2-innerWidth/2)<1 && Math.abs(r.y+r.height/2-innerHeight/2)<1; })()`,
      'Settings must be a centered modal bounded by the viewport',
    )
    run('focus', '#settings-tab-library')
    run('press', 'ArrowDown')
    assert(
      `document.activeElement.id==='settings-tab-online' && document.activeElement.getAttribute('aria-selected')==='true'`,
      'Settings arrows must focus and select categories',
    )
    run('press', 'ArrowLeft')
    assert(
      `document.activeElement.id==='settings-tab-library' && document.activeElement.getAttribute('aria-selected')==='true'`,
      'Settings arrows must work in both directions',
    )
    assert(
      `(() => { const tabs=document.querySelector('.settings-dialog .tabs'); return tabs.scrollWidth<=tabs.clientWidth && [...tabs.children].every(tab=>tab.getBoundingClientRect().right<=innerWidth); })()`,
      'Every settings category must be visible',
    )
    assert(
      `(${pluginFree.toString()})(window) && !document.querySelector('#settings-tab-plugins') && document.querySelector('.library-folders').innerText.includes('/synthetic/Music')`,
      'Core Settings must expose local folders without provider setup',
    )
    run('click', '.library-folders button:text-is("Add music folder")')
    run('wait', '--fn', `document.querySelector('.consent-dialog')?.open`)
    assert(
      `window.__auditDesktopCommands.every(command=>command[0]!=='changeFolder') && document.querySelector('.consent-dialog').matches(':modal')`,
      'Adding a folder must ask the lookup question before changing folders',
    )
    run('click', '.consent-dialog button:text-is("Stay offline")')
    run(
      'wait',
      '--fn',
      `window.__auditDesktopCommands.some(command=>command[0]==='changeFolder' && command[1]==='add')`,
    )
    assert(`!document.querySelector('.consent-dialog')?.open`, 'The consent step must close after an answer')
    run('click', '.library-folders button:text-is("Add music folder")')
    run(
      'wait',
      '--fn',
      `window.__auditDesktopCommands.filter(command=>command[0]==='changeFolder' && command[1]==='add').length===2`,
    )
    assert(`!document.querySelector('.consent-dialog')?.open`, 'The lookup question must be asked once')
    assert(
      `document.documentElement.scrollWidth<=innerWidth && document.querySelector('.library-folders').scrollWidth<=document.querySelector('.library-folders').clientWidth`,
      'The folder settings must fit the window',
    )
    capture(size, 'settings-folders')
    for (const tab of ['online', 'appearance']) {
      run('click', `#settings-tab-${tab}`)
      if (tab === 'online') {
        assert(
          `document.querySelector('#settings-panel[aria-labelledby="settings-tab-online"] .setting-group')?.innerText.includes('Look up album details online') && !document.querySelector('#settings-panel .setting-group:is(.spotify, .provider)')`,
          'Online must show local lookup settings without installed provider controls',
        )
      }
      capture(size, `settings-${tab}`)
    }
    run('click', '#settings-tab-about')
    assert(
      `document.querySelector('#settings-tab-about').getAttribute('aria-selected')==='true' && document.querySelector('.settings-dialog .profile-settings')`,
      'About must show the profile and build',
    )
    assert(`document.documentElement.scrollWidth<=innerWidth`, 'Settings must fit the window')
    capture(size, 'settings-about')
    evaluate(`window.__settingsWidth=document.querySelector('.profile-settings').getBoundingClientRect().width`)
    run('click', '.profile-settings > details > summary')
    assert(
      `(() => { const section=document.querySelector('.profile-settings').getBoundingClientRect(); return [...document.querySelectorAll('.settings-dialog .setting-group > details')].every(details=>Math.abs(details.getBoundingClientRect().right-section.right)<1) && Math.abs(section.width-window.__settingsWidth)<1; })()`,
      'Expanded settings dividers must span the section without scrollbar layout shifts',
    )
    evaluate(`document.querySelector('.settings-dialog .content').scrollTop=9999`)
    assert(
      `(() => { const scroller=document.querySelector('.settings-dialog .content').getBoundingClientRect(); const last=document.querySelector('.settings-dialog .licences > summary'); const r=last.getBoundingClientRect(); return r.bottom<=scroller.bottom-12 && last.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)); })()`,
      'The final settings action must remain reachable with bottom breathing room',
    )
    capture(size, 'settings-about-expanded')
    run('click', '#settings-tab-appearance')
    assert(
      `document.querySelector('.settings-dialog .content').scrollTop===0`,
      'Switching settings categories must start at the top',
    )
    run('click', '#settings-tab-about')
    run('focus', button('Close settings'))
    for (let index = 0; index < 10; index++) run('press', 'Tab')
    assert(`!!document.activeElement.closest('.settings-dialog')`, 'Tab focus must stay inside Settings')
    run('press', 'q')
    assert(`!document.querySelector('.now-playing')`, 'Settings keys must not open the player behind the modal')
    run('click', button('Close settings'))
    assert(
      `!document.querySelector('.settings-dialog[open]') && document.activeElement.getAttribute('aria-label')===${JSON.stringify(mobile ? 'Display' : 'Settings')}`,
      'X must close Settings and restore its visible trigger',
    )
    run('click', button('Layout'))
    run('click', '.controls button:text-is("Advanced")')
    run('focus', '[aria-label="Album columns"] [role="slider"]')
    run('press', 'ArrowRight')
    assert(
      `document.querySelector('[aria-label="Album columns"] [role="slider"]').getAttribute('aria-valuenow')==='7'`,
      'Advanced columns slider must answer keyboard input',
    )
    run('press', 'ArrowLeft')
    capture(size, 'advanced-layout')
    run('click', '.controls button:text-is("Simple")')
    assert(
      `!document.querySelector('.side') && !document.querySelector('.component-panel')`,
      'Toolbar modes must replace stacked display menus and the theme drawer',
    )
    run('click', button('Background'))
    assert(
      `!!document.querySelector('[role="radiogroup"][aria-label="Background"]') && !document.querySelector('[aria-label="Advanced grid size"]')`,
      'Background must replace the secondary layout controls',
    )
    assert(
      `document.querySelector('.bar-modes').getBoundingClientRect().right<=innerWidth && document.querySelector('.controls .group').getBoundingClientRect().right<=innerWidth`,
      'Background mode must keep its toolbar and material strip within the viewport',
    )
    capture(size, 'background-mode')
    run('click', button('Theme'))
    assert(
      `document.querySelectorAll('.browse [aria-label="Search library"]').length===1`,
      'Search must have a single home',
    )
    const scrollBeforeTheme = run('eval', 'document.querySelector(".scroll").scrollTop').trim()
    const iconSizes = []
    for (const style of ['classic', 'neon', 'coss', 'studio']) {
      run('click', `.style-card[data-theme="${style}"]`)
      assert(`document.documentElement.dataset.components===${JSON.stringify(style)}`, 'Theme must apply')
      assert(
        `document.querySelector('.scroll').scrollTop === ${scrollBeforeTheme}`,
        'Theme selection must preserve wall position',
      )
      iconSizes.push(
        run(
          'eval',
          'JSON.stringify([document.querySelector("button[aria-label=Settings] svg").getBoundingClientRect().width,document.querySelector("button[aria-label=Settings] svg").getBoundingClientRect().height])',
        ).trim(),
      )
      capture(size, `components-${style}`)
    }
    if (new Set(iconSizes).size !== 1) throw new Error('Settings icons must be the same size in every theme')
    run('click', button('Back to library'))
    assert(
      `!document.querySelector('.secondary-controls')`,
      'Back must close the secondary toolbar and retain the library',
    )
    run('click', button('Theme'))
    evaluate('document.activeElement?.blur()')
    run('press', '/')
    run('wait', '200')
    assert(
      `document.activeElement.getAttribute('aria-label')==='Search library' && !document.querySelector('.secondary-controls')`,
      'Search shortcut must return from Theme and focus the library search',
    )
    run('press', 'Escape')
    evaluate('document.activeElement?.blur()')
    run('mouse', 'move', String(width / 2), String(height / 2))
    run('wait', '3200')
    run('hover', '.tile-wrap:first-child')
    openCover()
    run('wait', '500')
    assert(
      `Array.from(document.querySelectorAll('section')).every(e=>e.scrollWidth<=e.clientWidth)`,
      'Track details must not overflow',
    )
    capture(size, 'track-details')
    run('click', button('Back to music'))
    run('wait', '500')
    run('press', '/')
    const librarySearch = '[aria-label="Search library"]'
    run('fill', librarySearch, 'Bowie')
    run('press', 'Enter')
    run('wait', '.results button.artist')
    run('click', '.results button.artist')
    run('wait', '--fn', `document.querySelector('[aria-label="Filter by artist"]')?.value === 'David Bowie'`)
    assert(
      `document.querySelector('.library-count').textContent === '120 of 240 albums'`,
      'Artist search must retain the library',
    )
    run('click', '.filter-tray [data-slot="button"]')
    assert(
      `document.querySelector('.library-count').textContent === '240 of 240 albums'`,
      'Reset must restore all artists',
    )
    run('click', button('Back to library'))
    if (mobile) run('click', '[aria-label="Search library"]')
    run('fill', librarySearch, 'Album 010')
    run('wait', '--fn', `document.querySelectorAll('.record-play').length===2`)
    assert(
      `!document.querySelector('.results') && document.querySelectorAll('[data-collection-id]').length===1 && document.querySelector('.tile').ariaLabel.includes('Album 010')`,
      'Typing must filter the current wall in place',
    )
    capture(size, 'filtered-wall')
    run('press', 'Enter')
    run('wait', '.results .tile')
    assert(`document.querySelector('${librarySearch}').value==='Album 010'`, 'Enter must extend the same query')
    run('click', button('Back to filtered library'))
    assert(
      `!document.querySelector('.results') && document.activeElement.matches('${librarySearch}') && document.activeElement.value==='Album 010'`,
      'Closing extended search must return to the filtered wall with focus',
    )
    run('fill', librarySearch, 'Included song 1')
    run('wait', '.mixed .record-play')
    const record = '.record:first-child .tile'
    if (mobile) run('click', record)
    else run('hover', record)
    run('wait', '--fn', `getComputedStyle(document.querySelector('.record .tile-info')).opacity==='1'`)
    assert(`!document.querySelector('#album-view')`, 'Revealing the song must not open the album')
    run('click', record)
    run('wait', '.track-row.highlighted')
    run('click', button('Back to music'))
    run('wait', '.mixed .record-play')
    assert(
      `document.querySelector('.library-modes').offsetWidth && document.querySelector('.show-filter').offsetWidth && !document.querySelector('.collection-filter') && !document.querySelector('.results .tile')`,
      'Song matches must be playable inline with modes and source still visible',
    )
    capture(size, 'inline-songs')
    run('click', button('View all results'))
    // The synthetic server's search also matches other songs once it answers: name the row instead of taking the first.
    const addSearched = button('Add Included song 1 with a longer title to queue')
    run('wait', addSearched)
    run('wait', '250')
    checkSearchLayout()
    capture(size, 'search-songs')
    if (width === viewports[0][0] && viewports.length > 1) {
      const [phoneWidth, phoneHeight] = viewports.at(-1)
      run('set', 'viewport', String(phoneWidth), String(phoneHeight))
      run('wait', '250')
      checkSearchLayout()
      run('set', 'viewport', String(width), String(height))
      run('wait', '250')
      checkSearchLayout()
    }
    const commandsBeforeAdd = run('eval', 'window.__auditCommands.length').trim()
    run('click', addSearched)
    assert(`window.__auditCommands.length===${commandsBeforeAdd}`, 'Catalog Add to queue must not start playback')
    run('wait', '.now-playing')
    assert(
      `document.querySelectorAll('.now-playing .song').length===3 && document.querySelector('.bar .btns button[aria-label="Play"]')`,
      `Catalog Add to queue must reveal the appended occurrence while playback stays paused; trace=${run('eval', 'JSON.stringify(window.__auditCommands)').trim()}`,
    )
    capture(size, 'search-queue')
    if (width >= DOCK_BREAKPOINT) {
      run('press', '/')
      assert(
        `document.querySelector('.now-playing.docked') && document.activeElement.matches('${librarySearch}')`,
        'Search must be usable beside the queue',
      )
      run('focus', button('Close now playing'))
    }
    run('press', 'Escape')
    assert(
      `!document.querySelector('.now-playing') && document.querySelector('.results')`,
      'Closing queue must keep extended results',
    )
    run('mouse', 'move', String(width / 2), '4')
    run('wait', '200')
    openField('Search result type')
    run('wait', '250')
    assert(
      `(() => {
      const field = document.querySelector('.collection-filter .library-select-field').getBoundingClientRect()
      const menu = document.querySelector('.library-select-menu').getBoundingClientRect()
      return Math.abs(field.left - menu.left) <= 1 && Math.abs(field.right - menu.right) <= 1
    })()`,
      'The open result menu must line up with the whole field, including the chevron',
    )
    capture(size, 'search-menu')
    run('fill', '[aria-label="Search result type"]', 'Songs')
    run('wait', '--fn', 'document.querySelectorAll("[role=option]").length === 1')
    run('click', '[role="option"]')
    assert(
      `document.querySelector('[aria-label="Song results"]') && !document.querySelector('[aria-label="Albums results"]')`,
      'Catalog result-type selection must narrow the results',
    )
    capture(size, 'catalog-search')
    run('click', '.results .clear')
    run('wait', '.tile-wrap')
    assert(
      `!document.querySelector('.results') && document.querySelector('.bar .meta').innerText===${playingBeforeViews}`,
      'Clearing catalog search must restore the wall and preserve playback',
    )
    evaluate(`document.querySelector('.scroll').scrollTop=2000`)
    run('wait', '200')
    evaluate(
      `window.__beforeScroll=document.querySelector('.scroll').scrollTop; window.__beforeTitles=Array.from(document.querySelectorAll('.tile')).map(e=>e.getAttribute('aria-label')); window.__beforeQueue=document.querySelector('.bar .meta')?.innerText; window.__auditRefresh()`,
    )
    run(
      'wait',
      '--fn',
      `window.__auditRequestedRevision>0 && window.__auditAlbumRevision===window.__auditRequestedRevision`,
    )
    run('wait', '100')
    assert(
      `document.querySelector('.scroll').scrollTop===window.__beforeScroll && JSON.stringify(Array.from(document.querySelectorAll('.tile')).map(e=>e.getAttribute('aria-label')))===JSON.stringify(window.__beforeTitles) && document.querySelector('.bar .meta')?.innerText===window.__beforeQueue`,
      'Background refresh must preserve scroll, tile order and playback',
    )
    assert(`document.documentElement.scrollWidth<=innerWidth`, 'Page must not overflow horizontally')
    evaluate(
      `document.activeElement?.blur(); window.__wallScroll=document.querySelector('.scroll').scrollTop; window.__wallTop=document.querySelector('.grid').getBoundingClientRect().top`,
    )
    run('mouse', 'move', String(width / 2), String(height / 2))
    run('wait', '3200')
    assert(
      `getComputedStyle(document.querySelector('.browse')).opacity==='${mobile ? '1' : '0'}'`,
      'Sticky phone navigation stays visible while desktop chrome hides',
    )
    assert(
      `getComputedStyle(document.querySelector('.scroll')).paddingTop==='0px'`,
      'Wall must not reserve space for chrome',
    )
    capture(size, 'idle-wall')
    run('mouse', 'move', String(width / 2), '4')
    run('wait', '650')
    assert(
      `getComputedStyle(document.querySelector('.browse')).opacity==='1'`,
      'Hovering the top edge must reveal chrome',
    )
    assert(
      `document.querySelector('.scroll').scrollTop===window.__wallScroll && document.querySelector('.grid').getBoundingClientRect().top===window.__wallTop`,
      'Chrome reveal must preserve wall and scroll position',
    )
    run('wait', '3200')
    assert(
      `getComputedStyle(document.querySelector('.browse')).opacity==='1'`,
      'Resting over chrome must keep it visible',
    )
    capture(size, 'hover-chrome')
    if (width >= DOCK_BREAKPOINT) {
      // Measure the collection independently of the wall's pointer parallax.
      evaluate(`(() => {
        window.__tileTop = tile => tile.getBoundingClientRect().top -
          new DOMMatrix(getComputedStyle(document.querySelector('.grid')).transform).m42
        const tile = [...document.querySelectorAll('.grid .tile')].find(tile => window.__tileTop(tile) + tile.offsetHeight > 0)
        window.__anchorId = tile.dataset.collectionId
        window.__anchorY = window.__tileTop(tile)
      })()`)
      const checkAnchor = (action) => {
        run('wait', '450')
        assert(
          `[...document.querySelectorAll('.grid .tile')].some(tile =>
          tile.dataset.collectionId === window.__anchorId && Math.abs(window.__tileTop(tile) - window.__anchorY) <= 2)`,
          action + ' must preserve the visible collection and its vertical position',
        )
      }
      run('click', button('Dig into your music'))
      checkAnchor('Opening Dig')
      run('click', button('Albums'))
      checkAnchor('Closing Dig')
      run('press', 'q')
      run('wait', '.now-playing.docked')
      checkAnchor('Docking the queue')
      run('press', '/')
      openField('Show music')
      const phone = viewports.find(([w]) => w < DOCK_BREAKPOINT)
      if (phone) {
        run('set', 'viewport', ...phone.map(String))
        run('wait', '.now-playing.artwork-view')
        run('wait', '350')
        assert(
          `!document.querySelector('.library-select-menu') && document.activeElement.matches('${button('Close now playing')}')`,
          'Expanding the dock must close the covered dropdown and transfer focus to the queue',
        )
        capture(size, 'queue-after-resize')
        run('set', 'viewport', String(width), String(height))
        run('wait', '.now-playing.docked')
        run('wait', '350')
      } else run('press', 'Escape')
      run('click', button('Close now playing'))
      checkAnchor('Closing the queue')
      run('press', '/')
    }
    run('focus', '[aria-label="Search library"]')
    run('mouse', 'move', String(width / 2), String(height / 2))
    run('wait', '3200')
    assert(
      `getComputedStyle(document.querySelector('.browse')).opacity==='1'`,
      'Focused search must remain visible while idle',
    )
    evaluate('document.activeElement?.blur()')
    run('wait', '3200')
    // Establish an actual upward scroll independently of the preceding focus checks.
    evaluate('document.querySelector(".scroll").scrollTop=2000')
    run('wait', '--fn', 'document.querySelector(".scroll").scrollTop > 0')
    run('wait', '100')
    evaluate('document.querySelector(".scroll").scrollTop=0')
    run('wait', '300')
    assert(
      `!document.querySelector('.browse').classList.contains('hidden')`,
      'Scrolling back to the top must reveal the toolbar',
    )
    run('wait', '2100')
    assert(
      `document.querySelector('.browse').classList.contains('hidden') === ${!mobile}`,
      'Only the desktop header hides after idle',
    )
    if (mobile) run('click', button('Close search'))
    const firstInset = `document.querySelector('.tile-wrap').getBoundingClientRect().top-document.querySelector('.scroll').getBoundingClientRect().top-new DOMMatrix(getComputedStyle(document.querySelector('.grid')).transform).m42`
    assert(
      `Math.abs((${firstInset})-parseFloat(getComputedStyle(document.querySelector('.grid')).rowGap)-(${mobile} ? document.querySelector('.browse').clientHeight : 0))<1`,
      'The first row must reclaim hidden toolbar space, leaving only the normal cover gap',
    )
    capture(size, 'collapsed-toolbar')
    run('mouse', 'move', String(width / 2), '35')
    run('wait', '350')
    assert(
      `!document.querySelector('.browse').classList.contains('hidden') && Math.abs((${firstInset})-parseFloat(getComputedStyle(document.querySelector('.grid')).rowGap)-document.querySelector('.browse').clientHeight)<1 && document.querySelector('.scroll').scrollTop===0`,
      'Returning toolbar must clear the first row without shifting the wall',
    )
    capture(size, 'overlay-toolbar')
    run('focus', button('Library'))
    const commandsBeforeModes = run('eval', 'window.__auditCommands.length').trim()
    run('press', 'Tab')
    assert(
      `document.activeElement.getAttribute('aria-label')==='Advanced' && window.__auditCommands.length===${commandsBeforeModes}`,
      'Tab must navigate toolbar choices without changing playback',
    )
    run('press', 'Enter')
    assert(`!!document.querySelector('[aria-label="Filter by artist"]')`, 'Keyboard must activate toolbar modes')
    run('press', 'Escape')
    run('press', 'Escape')
    run('mouse', 'move', String(width / 2), '4')
    run('click', button('Playlists'))
    openCover('.tile[aria-label^="Open Quiet evenings"]')
    run('wait', '--fn', 'document.querySelectorAll(".album-view .track-row").length===3')
    run('click', '.album-view [aria-label="Shuffle"]')
    assert(
      `document.querySelector('.album-view [aria-label="Shuffle"]').getAttribute('aria-pressed')==='true'`,
      'The album Shuffle toggle must press',
    )
    run('click', button('Back to music'))
    openCover('.tile[aria-label^="Open Quiet evenings"]')
    run('wait', '--fn', 'document.querySelectorAll(".album-view .track-row").length===3')
    assert(
      `document.querySelector('.album-view [aria-label="Shuffle"]').getAttribute('aria-pressed')==='true'`,
      'Shuffle must be the player order, kept across closing and reopening the album',
    )
    run('click', '.album-view [aria-label="Shuffle"]')
    assert(
      `document.querySelector('.album-view [aria-label="Shuffle"]').getAttribute('aria-pressed')==='false'`,
      'The album Shuffle toggle must clear the player order',
    )
    assert(
      `document.querySelector('.album-view .track-row:nth-child(1) .track-artist')?.textContent.includes('David Bowie')`,
      'Playlist rows must show the track artist',
    )
    run('click', '.album-view .track-row:nth-child(1) .track')
    run(
      'wait',
      '--fn',
      'document.querySelectorAll(".album-view .track-row.current").length===1 && document.querySelector(".album-view .track-row:nth-child(1).current") && !window.__auditAudio[0].paused',
    )
    evaluate(`document.querySelector('.album-view .track-row:nth-child(3)').scrollIntoView({ block: 'center' })`) // on phone the stacked cover puts row 3 under the bar
    run('click', '.album-view .track-row:nth-child(3) .track')
    run(
      'wait',
      '--fn',
      'document.querySelectorAll(".album-view .track-row.current").length===1 && document.querySelector(".album-view .track-row:nth-child(3).current") && !window.__auditAudio[0].paused',
    )
    assert(
      `!document.querySelector('.album-view .track-row:nth-child(1).current')`,
      'Selecting the later duplicate must move playback and listening state to that occurrence',
    )
    run('click', '.album-view .track-row:nth-child(3) .track')
    run('wait', '--fn', 'window.__auditAudio[0].paused')
    assert(
      `document.querySelector('.album-view .track-row:nth-child(3).current .track').getAttribute('aria-label').startsWith('Play ')`,
      'Selecting the current occurrence again must pause it',
    )
    capture(size, 'playlist-duplicate-occurrence')
    run('click', button('Back to music'))
    run('click', button('Queue and history'))
    run('wait', '.now-playing')
    clickBarBackground()
    if (mobile) run('click', '#mobile-song .playlist')
    run('wait', '.album-view .track-row:nth-child(3).current')
    assert(
      `document.querySelector('.album-view h1').textContent.includes('Quiet evenings') && !document.querySelector('.now-playing') && window.__auditAudio[0].paused`,
      'Playback bar must replace the queue with its source playlist and keep the paused occurrence',
    )
    run('click', '.album-view .track-row:nth-child(2) .track-add')
    run('wait', '--fn', 'document.querySelectorAll(".now-playing .song").length===4')
    assert(`window.__auditAudio[0].paused`, 'Per-track Add to queue must append the song without starting playback')
    run('click', button('Playback options'))
    run('click', '#playback-options button[aria-label="Show in library"]')
    run(
      'wait',
      '--fn',
      '!document.querySelector(".now-playing") && !!document.activeElement?.getAttribute("data-collection-id")',
    )
    assert(
      `(() => { const r = document.activeElement.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`,
      'Show in library must reveal and focus the playing album',
    )
    run('mouse', 'move', String(width / 2), '4')
    run('click', button('Layout'))
    const gridScroll = evaluate('document.querySelector(".scroll").scrollTop').trim()
    run('click', 'button:text-is("Cover Flow")')
    run('wait', '--fn', '!!document.querySelector(".flow-cover[aria-current=true]")')
    run('focus', '.flow-cover[aria-current="true"]')
    run('press', 'End')
    run('wait', '--fn', 'document.querySelector(`[aria-label="Next album"]`).disabled')
    assert(
      `document.querySelectorAll('.flow-cover').length <= 9 && window.__auditAudio[0].paused`,
      'Cover Flow must mount only nearby covers and leave playback alone',
    )
    run('press', 'Home')
    run('wait', '--fn', 'document.querySelector(`[aria-label="Previous album"]`).disabled')
    capture(size, 'cover-flow')
    run('click', button('Glossy sleeves'))
    assert(
      `document.querySelector('.flow-cover.glossy-sleeve') && getComputedStyle(document.querySelector('.flow-cover.glossy-sleeve'), '::after').pointerEvents === 'none' && window.__auditAudio[0].paused`,
      'Gloss must decorate the sleeve without intercepting controls or changing playback',
    )
    capture(size, 'cover-flow-gloss')
    run('click', 'button:text-is("Grid")')
    assert(
      `Math.abs(document.querySelector('.scroll').scrollTop - ${gridScroll}) < 2`,
      'Returning to Grid must restore its scroll position',
    )
    assert(`document.querySelector('.tile.glossy-sleeve')`, 'Gloss selection must carry across both library layouts')
    capture(size, 'grid-gloss')
    run('click', button('Glossy sleeves'))
    assert(`!document.querySelector('.glossy-sleeve')`, 'Turning gloss off must restore plain artwork')
    if (size === '390x844') {
      // Check touch-event ownership as well as narrow geometry. The physical Safari gesture remains a device check.
      run('open', process.env.MUSIC_AUDIT_URL || `http://127.0.0.1:${process.env.MUSIC_AUDIT_PORT || 4178}`)
      run('wait', '.tile-wrap')
      run('click', '[aria-label="Search library"]')
      assert(`document.activeElement.ariaLabel === 'Search library'`, 'Opening mobile search focuses the field')
      run('click', button('Close search'))
      run('mouse', 'move', String(width / 2), String(height / 2))
      evaluate(`(() => {
        document.activeElement?.blur()
        window.__touchPlay = document.querySelector('.tile-play .collection-play')
        window.__touchPlay.focus()
        window.__touchPlay.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }))
        const target = window.__touchPlay.getBoundingClientRect()
        document.querySelector('.scroll').scrollTop += target.top - document.querySelector('.browse').offsetHeight - 1
      })()`)
      run('wait', '3200')
      assert(
        `!document.querySelector('.browse').classList.contains('hidden')`,
        'Touch playback starts below the sticky header',
      )
      evaluate(`(() => {
        const r = window.__touchPlay.getBoundingClientRect()
        window.__touchPoint = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }
        window.__touchPointer = { ...window.__touchPoint, bubbles: true, pointerType: 'touch', pointerId: 1, isPrimary: true }
        window.__touchPlay.dispatchEvent(new PointerEvent('pointerdown', window.__touchPointer))
        window.__touchPlay.dispatchEvent(new PointerEvent('pointermove', window.__touchPointer))
      })()`)
      run('wait', '250')
      assert(
        `!document.querySelector('.browse').classList.contains('hidden') && window.__touchPlay.contains(document.elementFromPoint(window.__touchPoint.clientX, window.__touchPoint.clientY))`,
        'Waking chrome must not cover Play before the finger is lifted',
      )
      evaluate(
        `window.__touchPlay.dispatchEvent(new PointerEvent('pointerup', window.__touchPointer)); window.__touchPlay.click()`,
      )
      run('wait', '--fn', 'window.__auditAudio.some(audio => !audio.paused && audio.currentTime > 0)')
      assert(
        `window.__auditCommands.filter(command => command[0] === 'play').length === 1 && !document.querySelector('.browse').classList.contains('hidden')`,
        'One completed touch must start playback once, with the header still visible',
      )
      capture(size, 'touch-first-play')
    }
    // Manage library: from Settings, over the synthetic catalog. Select, filter, edit several songs, undo, and back to Settings' opener.
    const baseUrl = process.env.MUSIC_AUDIT_URL || `http://127.0.0.1:${process.env.MUSIC_AUDIT_PORT || 4178}`
    run('open', `${baseUrl}/?catalog=bridge&activity`)
    run('wait', '.tile-wrap')
    // Loading the catalog can outlast the desktop toolbar's idle timer.
    if (!mobile) {
      run('mouse', 'move', String(width / 2), '4')
      run('wait', '--fn', `getComputedStyle(document.querySelector('.browse')).opacity === '1'`)
    }
    run('click', button('Dig into your music'))
    run('click', '.mood-trigger')
    run('click', '.mood-menu [role="option"]:nth-child(2)')
    assert(
      "document.querySelector('.mood-trigger span').textContent.trim() === 'Rainy afternoon' && document.querySelector('.mood-map').classList.contains('active')",
      'A preset activates the mood map',
    )
    if (mobile) {
      run('click', '.tabs button:nth-child(2)')
      assert(
        "document.querySelector('.preferences').offsetHeight>0 && !document.querySelector('.mood-map').offsetHeight",
        'Fine-tuning replaces the map',
      )
      run('click', '.handle')
      assert("!document.querySelector('.preferences').offsetHeight", 'Collapsing keeps the grid available')
      run('click', '.handle')
      run('click', '.tabs button:last-child')
    }
    const mood = evaluate("document.querySelector('.mood-trigger span').textContent.trim()")
    run('click', 'input[aria-label="Tag an album"]')
    run('press', 'ArrowDown')
    run('press', 'Enter')
    run('wait', '.tag-panel .enable input')
    run('click', '.tag-panel .enable input')
    run('click', '.tag-panel .done')
    run(
      'wait',
      '--fn',
      `document.activeElement.ariaLabel === 'Tag an album' && document.querySelector('.guide').textContent.includes('1 tagged')`,
    )
    assert(
      `document.querySelector('.mood-trigger span').textContent.trim() === ${mood}`,
      'Tagging must restore the selected mood',
    )
    capture(size, 'dig-after-tagging')
    run('click', '.presets .reset-preset')
    run('click', button('Albums'))
    run('click', button('Settings'))
    run('click', '#settings-tab-library')
    run('wait', '.settings-dialog .outcome')
    capture(size, 'settings-library')
    assert(
      `(() => { const choices=[...document.querySelectorAll('.settings-dialog .setting')].filter(row=>row.textContent.includes('as Kept identified them')); return choices.length===1 && choices[0].closest('.library-folders details')?.open===false; })()`,
      'The album list choice must be under Advanced, closed at first',
    )
    run('click', '.library-folders details > summary')
    capture(size, 'settings-library-advanced')
    run('click', '.library-folders details > summary')
    run('click', '.settings-dialog button:text-is("Manage library")')
    run('wait', '#song-row-3')
    const libraryMenu = '.manage .library-actions .trigger'
    run('click', libraryMenu)
    run('click', '.manage button:text-is("History")')
    capture(size, 'library-history')
    run('click', '.manage button:text-is("Back to songs")')
    run('wait', '#song-row-3')
    assert(
      `document.querySelectorAll('[id^=song-row-]').length < 100 && document.querySelector('.manage .total').textContent === '480 songs'`,
      'The song list must hold every song and draw only those in view',
    )
    evaluate(
      `document.querySelector('#song-row-0').click(); document.querySelector('#song-row-1').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))`,
    )
    run('wait', '--fn', `document.querySelector('.manage .panel h2')?.textContent === 'Editing 2 songs'`)
    capture(size, 'manage-library')
    assert(
      `(() => { const r = document.querySelector('.manage .panel').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth })()`,
      'The editor panel must fit the window',
    )
    evaluate(
      `(() => { const label = [...document.querySelectorAll('.manage .panel label')].find(item => item.textContent.trim() === 'Genre'); const input = document.getElementById(label.htmlFor); input.focus(); input.value = 'Dub'; input.dispatchEvent(new Event('input', { bubbles: true })) })()`,
    )
    evaluate('window.__auditImport();window.__auditAnalyse()')
    run('wait', '.manage button:text-is("Got it")')
    assert(
      `document.querySelector('.manage header').innerText.includes('480 songs ready') && !document.querySelector('.manage header').innerText.includes('Analyzing songs')`,
      'Only the import summary should show before acknowledgment',
    )
    capture(size, 'import-summary')
    run('click', '.manage button:text-is("Got it")')
    run(
      'wait',
      '--fn',
      `document.querySelector('.manage .library-actions .trigger').ariaLabel.includes('Analyzing songs')`,
    )
    run('click', libraryMenu)
    run('wait', '.manage > header [aria-label="Pause analysis"]')
    run('focus', '.manage > header button:text-is("Tidy up library")')
    run('press', 'Enter')
    run('wait', '.manage dialog[open] .titles')
    run('press', 'Escape')
    run('wait', '--fn', `document.activeElement?.matches('.manage .library-actions .trigger')`)
    run('press', 'Enter')
    run('click', '.manage button:text-is("Tidy up library")')
    run('wait', '.manage dialog[open] .titles')
    assert(
      `document.querySelector('.manage dialog[open] .titles .change:first-child label input').checked &&
      !document.querySelector('.manage dialog[open] .titles .change:last-child label input').checked &&
      document.querySelector('.manage dialog[open] .titles .change:first-child label').textContent.includes('Media label removed') &&
      document.querySelector('.manage dialog[open] .titles .change:last-child label').textContent.includes('Review')`,
      'Media cleanup starts selected and spelling changes need explicit review',
    )
    capture(size, 'offline-titles')
    run('click', '.manage dialog[open] button[aria-label="Dismiss artist AA"]')
    run('wait', '--fn', `document.querySelectorAll('.manage dialog[open] .change').length === 2`)
    evaluate(
      `(() => {const filter=document.querySelector('.manage dialog[open] select[aria-label="Filter changes"]');filter.value='dismissed';filter.dispatchEvent(new Event('change',{bubbles:true}))})()`,
    )
    run('wait', '.manage dialog[open] button[aria-label="Restore artist AA"]')
    run('click', '.manage dialog[open] button[aria-label="Restore artist AA"]')
    run('wait', '--fn', `!document.querySelector('.manage dialog[open] .change')`)
    run('click', '.manage dialog[open] button:text-is("Reset selection")')
    run('click', '.manage dialog[open] .titles .change:nth-child(2) label')
    run('click', '.manage dialog[open] .titles .change:first-child label')
    run('click', '.manage dialog[open] button:text-is("Apply selected (1)")')
    run('wait', '.manage dialog[open] button:text-is("Undo")')
    assert("window.__auditTitles.join(',') === '1'", 'Only selected titles can be applied')
    run('click', '.manage dialog[open] button:text-is("Undo")')
    run('wait', '--fn', 'window.__auditTitles.length === 0')
    run('click', '.manage dialog[open] button:text-is("Use allowed services…")')
    run('click', '.manage dialog[open] button:text-is("Start lookup")')
    run('click', libraryMenu)
    run('wait', '.manage .notification[aria-label="Finished tidying up library"]')
    assert(
      `!!document.activeElement.closest('.manage') && document.querySelectorAll('.manage > header .notification').length === 2`,
      'Cleanup must keep focus in Manage library while analysis is running',
    )
    capture(size, 'manage-library-overlap')
    run('press', 'Escape')
    run('wait', '--fn', `document.activeElement?.matches('.manage .library-actions .trigger')`)
    run('press', 'Escape')
    run('wait', '.manage dialog[open] button:text-is("Keep editing")')
    run('click', '.manage dialog[open] button:text-is("Keep editing")')
    run('click', libraryMenu)
    run('click', '.manage .notification button[aria-label^="Close "]')
    run('click', '.manage .notification button[aria-label="Hide Analyzing songs"]')
    run('wait', '.manage .library-actions .restore')
    run('click', '.manage .library-actions .restore')
    run('wait', '.manage .notification button[aria-label="Pause analysis"]')
    run('click', '.manage .notification button[aria-label="Hide Analyzing songs"]')
    assert(
      `(() => { const field = [...document.querySelectorAll('.manage .panel input')].find(input => input.value === 'Dub'); field?.focus(); return !!field })()`,
      'Escape after cleanup must offer to keep the unapplied edit',
    )
    run('press', 'Enter')
    run(
      'wait',
      '--fn',
      `document.querySelector('.manage > header .notifications .edit-notice')?.textContent.includes('Changed 2 songs')`,
    )
    evaluate(
      `window.__undoFailed = false
       window.__recordUndoError = () => { window.__undoFailed = true }
       window.addEventListener('error', window.__recordUndoError)`,
    )
    assert(
      `(() => {
        const notice = document.querySelector('.manage > header .edit-notice')
        const grid = document.querySelector('.manage [role="grid"]')
        return notice.getBoundingClientRect().bottom <= grid.getBoundingClientRect().top &&
          document.querySelectorAll('.notifications .edit-notice').length === 1
      })()`,
      'Library edits must appear once in the header without covering songs',
    )
    capture(size, 'manage-library-notice')
    run('click', '.notifications .edit-notice button:text-is("Undo")')
    run('wait', '--fn', `document.querySelector('.notifications .edit-notice')?.textContent.includes('Undone')`)
    evaluate(`window.removeEventListener('error', window.__recordUndoError); delete window.__recordUndoError`)
    assert('!window.__undoFailed', 'Replacing the edit notification during undo must not throw')
    run('focus', '.manage [role="grid"]')
    run('press', 'Escape')
    assert(
      `!!document.querySelector('.manage') && !document.querySelector('.manage [aria-selected="true"]')`,
      'Escape must clear the selection before it closes the editor',
    )
    capture(size, 'manage-library-list')
    run('press', 'Escape')
    assert(
      `!document.querySelector('.manage') && !document.querySelector('.browse').inert`,
      'Escape must close the editor and give the library back',
    )
    run('open', baseUrl)
    run('wait', '.tile-wrap')
    run('click', button('Play current view'))
    run('wait', '.bar .btns button[aria-label="Pause"]')
    assert(
      `window.__auditCommands.filter(command => command[0] === 'play').length === 1 && !!document.querySelector('.bar .meta')`,
      'Play from an empty queue must start one track',
    )
    run('click', button('Queue and history'))
    run(
      'wait',
      '--fn',
      `Number(document.querySelector('#player-tab-queue span')?.textContent) === ${songs.length} && !!document.querySelector('[data-queue-index="0"]') && document.querySelector('#player-track-list')?.getAttribute('aria-busy') === 'false'`,
    )
    assert(
      `window.__auditCommands.filter(command => command[0] === 'play').length === 1`,
      'Every displayed song must queue without skipping ahead',
    )
    capture(size, 'full-view-queue')
    assert(`document.querySelectorAll('.now-playing .song').length < 100`, 'Large queues must only mount nearby rows')
    run('focus', '[data-queue-index="0"]')
    run('press', 'End')
    run('wait', '--fn', `document.activeElement?.dataset.queueIndex === '${songs.length - 1}'`)
    assert(
      `document.querySelectorAll('.now-playing .song').length < 100 && window.__auditCommands.filter(command => command[0] === 'play').length === 1`,
      'The last queued song must be reachable without mounting the entire list or starting a second track',
    )
    results.push({ size, status: 'passed' })
    console.log(`${size}: passed`)
  }
} catch (error) {
  console.error(error.message)
  results.push({ status: 'failed', error: error.message })
  try {
    run('screenshot', path.join(output, 'failure.png'))
    await writeFile(path.join(output, 'failure-snapshot.txt'), run('snapshot'))
  } catch {}
  process.exitCode = 1
} finally {
  try {
    run('close')
  } catch (error) {
    results.push({ status: 'failed', stage: 'browser-cleanup', error: error.message })
    process.exitCode = 1
  }
  await writeFile(
    path.join(output, 'results.json'),
    JSON.stringify(
      { automated: results, visualReview: 'pending; inspect screenshots against approved references' },
      null,
      2,
    ),
  )
  console.log(`Audit artifacts: ${output}`)
}

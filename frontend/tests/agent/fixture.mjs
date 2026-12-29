// Synthetic local music only; no real account, files or audio output.
export const bootstrap = (controlAudit = false) => {
  const w = window
  localStorage.clear()
  localStorage.setItem('motion', '0')
  const desktopStatus = {
    phase: 'ready',
    onboarding: false,
    error: '',
    url: location.origin,
    username: 'audit',
    password: 'test-only',
    frame: true,
    build: { version: 'audit', channel: 'preview', commit: '', branch: 'synthetic-core', builtAt: '', runUrl: '' },
    profile: {
      name: 'audit',
      label: 'Synthetic audit',
      directory: '/synthetic/Data/profiles/audit',
      existing: false,
      portable: true,
    },
    musicFolder: '/synthetic/Music',
    musicFolders: ['/synthetic/Music'],
    defaultMusicFolder: '/synthetic/Music',
    defaultMusicFolderAvailable: true,
    source: 'local',
    canCopy: false,
  }
  if (controlAudit)
    desktopStatus.share = {
      webPort: Number(location.port),
      port: Number(location.port),
      password: 'share-test-only',
      controlSecret: 'control-test-only',
    }
  const listeners = new Set()
  w.__auditDesktopCommands = []
  const changed = (changes) => {
    Object.assign(desktopStatus, changes)
    for (const listener of listeners) listener(structuredClone(desktopStatus))
  }
  w.__auditImport = () =>
    changed({ importSummary: { id: 'fixture', songs: 480, albums: 240, skipped: 0, unavailable: 0, offline: 0 } })

  if (new URLSearchParams(location.search).has('moments')) {
    w.musicMoments = {
      progress: new URLSearchParams(location.search).has('indexing')
        ? async () => ({
            state: 'indexing',
            indexed: 40,
            total: 480,
            progress: { completed: 44, seconds: 110, duration: 242, etaSeconds: 4100 },
          })
        : undefined,
      status: async () => true,
      timeline: async () => ({
        duration: 180,
        points: [32, 74, 122],
        apple: false,
        bpm: 115,
        wave: Array.from({ length: 180 }, (_, i) => 20 + Math.abs(Math.sin(i) * 75)),
        traits: Array.from({ length: 18 }, (_, i) => [i % 3 ? 80 : 0, i * 5, 100 - i * 5]),
      }),
      search: async (text, id, end, weights) => {
        w.lastMoment = { text, id, end, weights }
        const sections = [1, 2, 3, 4, 5]
          .filter((n) => 'song-' + n + '-1' !== id)
          .map((n) => ({
            id: 'song-' + n + '-1',
            title: 'Catalog song ' + n + ' take 1',
            artist: 'Artist',
            album: 'Album ' + n,
            albumId: 'album-' + n,
            at: n * 20,
            duration: 180,
          }))
        const songs = sections.map((hit) => ({ ...hit, at: 0 }))
        if (songs.length > 1) songs.push(...songs.splice(0, 1))
        const byCoverage = (a, b) => b.id.localeCompare(a.id)
        return {
          sections,
          peakSongs: sections.map((hit) => ({ ...hit, at: 0 })),
          consistentSongs: songs.toSorted(byCoverage),
          consistentSections: sections.toSorted(byCoverage),
          sustainedSections: songs.map((song) => sections.find((item) => item.id === song.id)),
          ranges: Object.fromEntries(
            sections.map((hit, index) => [
              hit.id,
              [
                [10, 40],
                [60, 110 + index * 10],
                [150, 180],
              ],
            ]),
          ),
          albumMatches: {},
          songs,
        }
      },
      analyze: async () => ({ vocals: true, drums: false, guitar: true }),
    }
  }
  w.desktop = {
    acknowledgeImport: async (id) => {
      if (desktopStatus.importSummary?.id === id) changed({ importSummary: undefined })
    },
    status: async () => structuredClone(desktopStatus),
    onChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    profiles: async () => [],
    chooseFolder: async () => '/synthetic/Archive',
    start: async (options) => {
      const folders = options?.musicFolders || []
      changed({
        phase: 'ready',
        onboarding: false,
        source: folders.length ? 'local' : 'empty',
        musicFolders: folders,
        musicFolder: folders[0] || '',
      })
      return structuredClone(desktopStatus)
    },
    finishSetup: async () => {
      changed({ onboarding: false })
      return structuredClone(desktopStatus)
    },
    setFrame: async (frame) => {
      w.__auditDesktopCommands.push(['setFrame', frame])
      changed({ frame })
    },
    changeFolder: async (...args) => {
      w.__auditDesktopCommands.push(['changeFolder', ...args])
    },
    switchProfile: async (...args) => {
      w.__auditDesktopCommands.push(['switchProfile', ...args])
    },
    showData: async () => {
      w.__auditDesktopCommands.push(['showData'])
      return ''
    },
    restart: async () => {
      w.__auditDesktopCommands.push(['restart'])
    },
    lanIp: async () => '127.0.0.1',
  }
  if (controlAudit && new URLSearchParams(location.search).has('phone')) {
    delete w.desktop
    localStorage.setItem(
      'creds',
      JSON.stringify({
        url: location.origin,
        username: 'share',
        password: 'share-test-only',
        controlSecret: 'control-test-only',
      }),
    )
    localStorage.setItem('share.phone', 'control')
  }
  const scope = crypto.randomUUID()
  const historyCall = async (method, args) => {
    const response = await fetch(`/audit-history/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...args, scope: `${args.scope}:${scope}` }),
    })
    const reply = await response.json()
    if (!response.ok) throw new Error(reply.error)
    return reply.value
  }
  w.musicHistory = {
    stats: (args) => historyCall('stats', args),
    write: (args) => historyCall('write', args),
    list: (args) => historyCall('list', args),
    clear: (scope) => historyCall('clear', { scope }),
  }
  w.__auditCommands = []
  w.__auditAlbumRevision = -1
  w.__auditRequestedRevision = -1
  const nativeFetch = w.fetch?.bind(w)
  if (nativeFetch)
    w.fetch = async (...args) => {
      const response = await nativeFetch(...args)
      if (String(args[0]).includes('/rest/getAlbumList2'))
        w.__auditAlbumRevision = Number(response.headers.get('X-Audit-Revision'))
      return response
    }
  w.__auditRefresh = async () => {
    const response = await fetch('/audit-library/refresh', { method: 'POST' })
    w.__auditRequestedRevision = Number(await response.text())
  }
  // Keep the real media element, decoder, timeupdate and seek behavior. Streams
  // are silent WAVs from the fixture server, never the user's music files.
  if (w.Audio) {
    const NativeAudio = w.Audio
    w.__auditAudio = []
    w.Audio = function (...args) {
      const audio = new NativeAudio(...args)
      w.__auditAudio.push(audio)
      return audio
    }
    w.Audio.prototype = NativeAudio.prototype
  }
  if (w.HTMLMediaElement) {
    for (const method of ['play', 'pause']) {
      const original = HTMLMediaElement.prototype[method]
      HTMLMediaElement.prototype[method] = function (...args) {
        w.__auditCommands.push([method, this.src])
        return original.apply(this, args)
      }
    }
  }
}

// A stand-in for the desktop catalog bridge over the fixture's synthetic albums, installed with ?catalog=bridge.
// It holds field provenance, locks and one route-authored change set in memory; no catalog is stored.
// The track review's sources are faked here: file tags and Navidrome repeat the fixture's title, while
// "MusicBrainz" and "File name" are invented values, so that the first track of every album has a disagreement.
export const catalogStandIn = () => {
  const w = window
  if (!new URLSearchParams(location.search).has('catalog')) return
  const FIELDS = ['title', 'artist', 'year', 'genre']
  const params = new URLSearchParams(location.search),
    estimates = params.get('estimates') === 'on',
    similar = params.get('similar')
  const auto = params.has('automatic')
  const reverted = new Set()
  if (params.has('activity')) {
    let automatic = auto
    let recent = auto ? { batch: 'fixture', filled: 2 } : undefined
    const listeners = new Set()
    const idle = { state: 'idle', checked: 0, total: 0, edited: 0 }
    w.musicTidy = {
      updatedAlbums: async () => (w.__auditTitles?.length ? [(await load())[0].id] : []),
      health: async (action) => {
        if (action === 'clear-recent') recent = undefined
        if (action === 'manual' || action === 'automatic') automatic = action === 'automatic'
        const state = {
          recent,
          automatic,
          phase: 'done',
          ready: 2,
          checked: 1,
          health: {
            songs: 480,
            complete: 478,
            recommended: 0,
            review: 2,
            missing: 0,
            at: Date.now(),
            key: 'sample',
            skipped: 0,
          },
        }
        if (action) for (const listener of listeners) listener(state)
        return state
      },
      onHealth: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      titles: async ({ action, ids }) => {
        if (action === 'scan')
          return {
            albums: [
              {
                albumId: 'fixture',
                name: 'Example album',
                fromFolder: true,
                items: [
                  {
                    id: '0',
                    assetId: '0',
                    field: 'title',
                    filename: 'AA - Signal (Official Video).flac',
                    before: 'AA - Signal (Official Video)',
                    value: 'Signal',
                    tier: 'supported',
                    reason: 'Media label removed',
                  },
                  {
                    id: '1',
                    assetId: '0',
                    field: 'artist',
                    filename: 'AA - Signal (Official Video).flac',
                    before: '',
                    value: 'AA',
                    tier: 'review',
                    reason: 'Artist from filename',
                  },
                  {
                    id: '2',
                    assetId: '1',
                    field: 'title',
                    filename: '02 - Echo.flac',
                    before: '02 - Echo',
                    value: 'Écho',
                    tier: 'review',
                    reason: 'Album spelling',
                  },
                ],
              },
            ],
            songs: 480,
            missingTitles: 2,
            missingArtists: 1,
            checked: 1,
            skipped: 0,
            more: false,
          }
        if (action === 'commit') {
          w.__auditTitles = ids
          return { batch: 'fixture-titles', filled: ids.length }
        }
      },
      status: async () => idle,
      onChange: () => () => {},
      start: async () => ({ ...idle, state: 'finished', checked: 1, total: 1 }),
      close: async () => idle,
    }
    w.musicJobs = {
      status: async () => ({ mode: 'idle', classes: {} }),
      analysisCoverage: async () => undefined,
      reportPlayback() {},
      onChange(listener) {
        w.__auditAnalyse = () =>
          listener({
            mode: 'idle',
            classes: { analyse: { queued: 1, running: 0, done: 1, failed: 0 } },
          })
        return () => {
          delete w.__auditAnalyse
        }
      },
    }
  }
  const ENERGY_STEP = 37,
    PERCENT = 100
  const state = {
    version: 1,
    overrides: {},
    locks: {},
    history: [],
    route: { id: 'route-1', at: 1700000000000, album: 'album-2', undone: false },
  }
  let albumsPromise
  const load = () =>
    (albumsPromise ??= fetch('/rest/getAlbumList2.view?size=500')
      .then((r) => r.json())
      .then((j) =>
        j['subsonic-response'].albumList2.album.map((a, i) => ({
          id: `album:${a.id}`,
          title: a.name,
          artist: a.artist,
          year: a.year,
          genre: a.genre,
          favorite: false,
          availability: 'available',
          traits: {},
          links: [{ sourceId: 'navidrome', externalId: a.id }],
          addedAt: 1700000000 + i,
          trackCount: a.songCount,
          version: 1,
        })),
      ))
  const shape = (album) => {
    const o = state.overrides[album.id] ?? {}
    return { ...album, ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.value])) }
  }
  const sorted = (items, sort) =>
    [...items].sort((a, b) =>
      sort === 'title'
        ? a.title.localeCompare(b.title)
        : sort === 'added'
          ? b.addedAt - a.addedAt
          : (a.artist ?? '').localeCompare(b.artist ?? '') || a.title.localeCompare(b.title),
    )
  const listeners = new Set(),
    changed = () => {
      state.version++
      for (const listener of [...listeners]) listener()
    }
  // Track fields the user set: asset ID -> field -> value. trackChanges are their receipts, newest first.
  const trackFields = {},
    trackChanges = []
  const tracksOf = (album) =>
    [1, 2]
      .map((n) => ({
        id: `occ-${album.id}-${n}`,
        albumId: album.id,
        assetId: `asset-${album.id}-${n}`,
        position: n,
        track: n,
        duration: 180,
        availability: 'available',
        title: `Catalog song ${album.id.replace(/^album:album-/, '')} take ${n}`,
        artist: album.artist,
        links: [{ sourceId: 'navidrome', externalId: `song-${album.id.replace(/^album:album-/, '')}-${n}` }],
      }))
      .map((track) => ({ ...track, ...trackFields[track.assetId] }))
  const MB_SURE = 0.9,
    NAME_SURE = 0.5,
    TAGS_SURE = 0.6
  const trackOf = async (assetId) => {
    const [, albumId, n] = /^asset-(album:album-\d+)-(\d)$/.exec(assetId) ?? []
    const album = (await load()).map(shape).find((a) => a.id === albumId)
    return (
      album && {
        album,
        n: Number(n),
        tags: { title: `Catalog song ${albumId.replace(/^album:album-/, '')} take ${n}`, artist: album.artist },
      }
    )
  }
  const applyTrack = (change, undo, only, onlyAsset) => {
    for (const op of change.operations) {
      const assetId = op.assetId ?? change.assetId
      if (op.undone !== !undo || (only && op.field !== only) || (onlyAsset && assetId !== onlyAsset)) continue
      const fields = (trackFields[assetId] ??= {})
      if (undo && op.before === op.tags) delete fields[op.field]
      else fields[op.field] = undo ? op.before : op.after
      op.undone = undo
    }
    changed()
  }
  const words = (q) => q.toLowerCase().split(/\s+/).filter(Boolean)
  // The songs of the editor (Manage library): one row per fixture track, without genre, and a confirmed value once edited.
  const FIELD_LIST = [
      'cover',
      'album',
      'albumArtist',
      'compilation',
      'title',
      'artist',
      'track',
      'disc',
      'bpm',
      'genre',
      'year',
      'composer',
      'comment',
    ],
    SONG_MISSING = ['cover', 'genre', 'bpm', 'composer', 'comment', 'disc']
  const songEdits = {}
  const songRows = async () =>
    (await load()).map(shape).flatMap((album) =>
      tracksOf(album).map((track) => {
        const set = songEdits[track.assetId] ?? {},
          missing = SONG_MISSING.filter((name) => !set[name])
        return {
          assetId: track.assetId,
          albumId: album.id,
          filename: `0${track.track} ${track.title}.flac`,
          path: `Synthetic/${album.artist}/${album.title}`,
          available: true,
          hasCover: false,
          missing,
          edits: Object.keys(set).length ? ['confirmed'] : ['unedited'],
          states: Object.fromEntries(Object.keys(set).map((name) => [name, 'confirmed'])),
          values: {
            album: album.title,
            albumArtist: album.artist,
            compilation: false,
            title: track.title,
            artist: album.artist,
            track: track.track,
            year: album.year,
            ...set,
          },
        }
      }),
    )
  const songMatches = (rows, { health = '', text = '', missing = [], edits = [] } = {}) =>
    rows.filter(
      (row, index) =>
        (!health || health === (index < 2 ? 'review' : 'complete')) &&
        words(text).every((word) => JSON.stringify(row.values).toLowerCase().includes(word)) &&
        (!missing.length || missing.some((name) => row.missing.includes(name))) &&
        (!edits.length || edits.some((kind) => row.edits.includes(kind))),
    )
  const songCounts = (rows) => {
    const count = (names) => rows.filter((row) => names.some((name) => row.missing.includes(name))).length
    return {
      songs: rows.length,
      incomplete: count(['genre']),
      missing: Object.fromEntries(FIELD_LIST.map((name) => [name, count([name])])),
      missingGroups: { cover: count(['cover']), basic: count(['genre']), optional: count(['bpm']) },
      edits: Object.fromEntries(
        ['suggested', 'confirmed', 'unedited'].map((kind) => [
          kind,
          rows.filter((row) => row.edits.includes(kind)).length,
        ]),
      ),
    }
  }
  let songList = []
  const listed = async (ids) => {
    const rows = new Map((await songRows()).map((row) => [row.assetId, row]))
    return ids.map((id) => rows.get(id))
  }
  const inRanges = (ranges) => ranges.flatMap(([from, to]) => songList.slice(from, to + 1))
  w.musicCatalog = {
    openSongs: async ({ query, keep }) => {
      const kept = keep ? inRanges(keep.ranges) : [],
        all = await songRows(),
        rows = songMatches(all, query)
      songList = rows.map((row) => row.assetId)
      return {
        listId: 'songs',
        total: rows.length,
        ranges: kept
          .map((id) => songList.indexOf(id))
          .filter((at) => at >= 0)
          .map((at) => [at, at]),
        counts: songCounts(all),
      }
    },
    songCounts: async ({ query }) => {
      const all = await songRows()
      return { total: songMatches(all, query).length, counts: songCounts(all) }
    },
    songWindow: async ({ offset, limit }) => ({ offset, rows: await listed(songList.slice(offset, offset + limit)) }),
    songSelection: async ({ ranges }) => {
      const rows = await listed(inRanges(ranges)),
        albums = [...new Set(rows.map((row) => row.albumId))]
      const fields = Object.fromEntries(
        FIELD_LIST.map((name) => {
          const values = new Set(rows.map((row) => row.values[name]))
          return [
            name,
            {
              value: values.size > 1 ? undefined : rows[0].values[name],
              mixed: values.size > 1,
              state: rows.every((row) => row.states[name]) ? 'confirmed' : 'file',
              missing: rows.filter((row) => row.missing.includes(name)).length,
            },
          ]
        }),
      )
      return {
        songs: rows.length,
        away: 0,
        fields,
        sameArtist: 'yes',
        confirmable: true,
        edited: rows.some((row) => Object.keys(row.states).length),
        song: rows.length === 1 ? rows[0] : undefined,
        albums: albums.map((albumId) => ({
          albumId,
          title: rows.find((row) => row.albumId === albumId).values.album,
          selected: rows.filter((row) => row.albumId === albumId).length,
          total: 2,
        })),
      }
    },
    editSongs: async ({ ranges, values = {}, batch }) => {
      const ids = inRanges(ranges)
      for (const id of ids) songEdits[id] = { ...songEdits[id], ...values }
      ;(w.__auditSongBatches ??= []).push({ batch, ids, names: Object.keys(values) })
      changed()
      return {
        status: 'done',
        batch,
        done: 1,
        total: 1,
        songs: ids.length,
        albums: 1,
        changed: ids.length,
        version: state.version,
        applied: true,
      }
    },
    undoSongEdit: async ({ batch }) => {
      if (batch === 'auto-title:fixture') {
        reverted.add(0)
        reverted.add(1)
        changed()
        return { undone: 2, skipped: 0, remaining: false, version: state.version, applied: true }
      }
      if (batch === 'fixture-titles') {
        w.__auditTitles = []
        return { undone: 1, skipped: 0, remaining: false, version: state.version, applied: true }
      }
      const { ids, names } = w.__auditSongBatches.find((item) => item.batch === batch)
      for (const id of ids) for (const name of names) delete songEdits[id][name]
      changed()
      return { undone: 1, skipped: 0, remaining: false, version: state.version, applied: true }
    },
    // ?estimates=on gives every album an anchor and an estimated energy, the way the analysed library does.
    albums: async () => ({
      albums: estimates
        ? Object.fromEntries(
            (await load()).map((a) => [
              a.links[0].externalId,
              { albumId: a.id, favorite: false, availability: 'available', traits: {} },
            ]),
          )
        : {},
    }),
    setTrait: async () => ({ applied: true }),
    setFavorite: async () => ({ applied: true }),
    migrate: async () => ({ migrated: [], pending: [] }),
    consent: async () => ({}),
    setConsent: async () => ({}),
    tool: async () => ({}),
    onChange: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    estimatedTraits: async () => ({
      albums: estimates
        ? Object.fromEntries((await load()).map((a, i) => [a.id, { energy: { value: (i * ENERGY_STEP) % PERCENT } }]))
        : {},
    }),
    // ?similar=sound answers with the next albums as sound neighbours, ?similar=listening with an album that is not analysed yet.
    similarAlbums: async ({ albumId }) => {
      if (similar === 'listening') return { analysed: false, albumIds: [] }
      const all = sorted((await load()).map(shape), 'artist')
      const at = all.findIndex((a) => a.id === albumId)
      const SIMILAR_ALBUM_LIMIT = 5
      return { analysed: true, albumIds: all.slice(at + 1, at + 1 + SIMILAR_ALBUM_LIMIT).map((a) => a.id) }
    },
    catalogAlbums: async ({ offset = 0, limit = 100, sort = 'artist', artist } = {}) => {
      const all = sorted(
        (await load()).map(shape).filter((a) => artist === undefined || a.artist === artist),
        sort,
      )
      return { albums: all.slice(offset, offset + limit), total: all.length, version: state.version }
    },
    catalogAlbum: async ({ albumId }) => {
      const album = (await load()).map(shape).find((a) => a.id === albumId)
      return { album: album && { ...album, tracks: tracksOf(album) }, version: state.version }
    },
    catalogSearch: async (request) => {
      const all = (await load()).map(shape),
        ws = words(request.query)
      const hit = (a) =>
        ws.every((x) =>
          `${a.title} ${a.artist}`
            .toLowerCase()
            .split(/\s+/)
            .some((t) => t.startsWith(x)),
        )
      const albums = all.filter(hit),
        page = (items, p) => (p ? items.slice(p.offset, p.offset + p.limit) : [])
      const names = [
        ...new Set(all.filter((a) => ws.every((x) => a.artist.toLowerCase().startsWith(x))).map((a) => a.artist)),
      ]
      return {
        albums: page(albums, request.albums),
        artists: page(
          names.map((name) => ({ name, albumCount: all.filter((a) => a.artist === name).length })),
          request.artists,
        ),
        tracks: [],
        trackAlbums: [],
        version: state.version,
      }
    },
    playbackLinks: async ({ assetIds }) => ({
      links: Object.fromEntries(
        assetIds.map((id) => {
          const [, a, n] = /^asset-album:album-(\d+)-(\d)$/.exec(id) ?? []
          return [id, [{ sourceId: 'navidrome', externalId: `song-${a}-${n}` }]]
        }),
      ),
      version: state.version,
    }),
    albumReview: async ({ albumId }) => {
      const album = (await load()).find((a) => a.id === albumId),
        o = state.overrides[albumId] ?? {},
        l = state.locks[albumId] ?? {}
      const routed = state.route.album === albumId.replace('album:', '') && !state.route.undone
      return {
        version: state.version,
        fields: FIELDS.map((field) =>
          o[field]
            ? { field, value: o[field].value, origin: 'user', locked: !!l[field], undoable: true }
            : routed && field === 'year'
              ? { field, value: 1984, origin: 'route', by: 'Release lookup', locked: !!l[field], undoable: false }
              : { field, value: album[field], origin: 'tags', locked: !!l[field], undoable: false },
        ),
      }
    },
    setField: async ({ albumId, field, value }) => {
      if (state.locks[albumId]?.[field] === 'kept') {
      }
      ;(state.overrides[albumId] ??= {})[field] = { value }
      state.version++
      return { applied: true }
    },
    lockField: async ({ albumId, field, locked }) => {
      ;(state.locks[albumId] ??= {})[field] = locked
      state.version++
      return { applied: true }
    },
    undoField: async ({ albumId, assetId, field }) => {
      if (assetId !== undefined) {
        const change = trackChanges.find((c) =>
          c.operations.some((op) => (op.assetId ?? c.assetId) === assetId && op.field === field && !op.undone),
        )
        if (!change) return { status: 'blocked', reason: 'nothing-to-undo', blockedBy: [] }
        applyTrack(change, true, field, assetId)
        return { status: 'undone' }
      }
      delete state.overrides[albumId]?.[field]
      state.version++
      return { status: 'undone' }
    },
    trackReview: async ({ assetId }) => {
      const track = await trackOf(assetId)
      if (!track) return { assetId, fields: [], complete: true }
      const set = trackFields[assetId] ?? {},
        file = (value, confidence = TAGS_SURE) => [
          { value, sourceId: 'folder-a', label: 'File tags', confidence, basis: 'file-tags' },
          { value, sourceId: 'navidrome', label: 'Navidrome', confidence, basis: 'file-tags' },
        ]
      const offered = {
        title: [
          ...file(track.tags.title),
          {
            value:
              track.n === 1
                ? track.tags.title.replace(/^Catalog song (\d+) take 1$/, 'Catalog Song $1 (Take 1)')
                : track.tags.title,
            sourceId: 'musicbrainz',
            label: 'MusicBrainz',
            confidence: MB_SURE,
          },
          { value: track.tags.title, sourceId: 'tagsmith-filename', label: 'File name', confidence: NAME_SURE },
        ],
        artist: [
          ...file(track.tags.artist),
          { value: track.tags.artist, sourceId: 'musicbrainz', label: 'MusicBrainz', confidence: MB_SURE },
        ],
      }
      return {
        assetId,
        albumId: track.album.id,
        complete: true,
        fields: ['title', 'artist'].map((field) => ({
          field,
          value: set[field] ?? track.tags[field],
          origin: set[field] === undefined ? 'tags' : 'user',
          undoable: set[field] !== undefined,
          candidates: [
            ...offered[field],
            ...(set[field] === undefined ? [] : [{ value: set[field], sourceId: 'user', label: 'You', confidence: 1 }]),
          ],
        })),
      }
    },
    applyTrackReview: async ({ assetId, values, changeId }) => {
      const track = await trackOf(assetId),
        set = trackFields[assetId] ?? {}
      const operations = Object.entries(values)
        .filter(([field, value]) => value.trim() !== (set[field] ?? track.tags[field]))
        .map(([field, value]) => ({
          field,
          before: set[field] ?? track.tags[field],
          after: value.trim(),
          tags: track.tags[field],
          undone: true,
        }))
      if (!operations.length) return { applied: false, reason: 'unchanged' }
      const change = {
        id: changeId ?? `change-track-${trackChanges.length + 1}`,
        at: Date.now(),
        assetId,
        summary: `Reviewed the details of ${set.title ?? track.tags.title}`,
        operations,
      }
      trackChanges.unshift(change)
      applyTrack(change, false)
      return { applied: true, changeId: change.id, fields: operations.map((op) => op.field) }
    },
    // Album-wide accept: the tracks whose MusicBrainz title differs from the one shown and that the user has not set.
    albumSuggestions: async ({ albumId }) => {
      const album = (await load()).map(shape).find((a) => a.id === albumId)
      const tracks = []
      for (const track of album ? tracksOf(album) : []) {
        const set = trackFields[track.assetId] ?? {},
          review = (await w.musicCatalog.trackReview({ assetId: track.assetId })).fields.find(
            (f) => f.field === 'title',
          )
        const best = review.candidates.find((c) => c.sourceId === 'musicbrainz')
        if (set.title === undefined && best && best.value !== review.value)
          tracks.push({
            assetId: track.assetId,
            title: review.value,
            changes: [{ field: 'title', from: review.value, to: best.value, by: ['MusicBrainz'] }],
          })
      }
      return { albumId, tracks, complete: true }
    },
    applyAlbumSuggestions: async ({ albumId, items, changeId }) => {
      const sent = trackChanges.find((c) => c.id === changeId)
      const operations = []
      for (const { assetId, field, value } of items) {
        const track = await trackOf(assetId),
          set = trackFields[assetId] ?? {}
        if (track && set[field] === undefined && value !== track.tags[field])
          operations.push({
            assetId,
            field,
            before: track.tags[field],
            after: value,
            tags: track.tags[field],
            undone: true,
          })
      }
      if (!operations.length)
        return sent
          ? {
              applied: true,
              changeId,
              changes: sent.operations.length,
              tracks: new Set(sent.operations.map((op) => op.assetId)).size,
              skipped: 0,
            }
          : { applied: false, reason: 'unchanged' }
      const change = {
        id: changeId ?? `change-track-${trackChanges.length + 1}`,
        at: Date.now(),
        summary: 'Accepted suggested details for an album',
        operations,
      }
      trackChanges.unshift(change)
      applyTrack(change, false)
      return {
        applied: true,
        changeId: change.id,
        changes: operations.length,
        tracks: new Set(operations.map((op) => op.assetId)).size,
        skipped: items.length - operations.length,
      }
    },
    activity: async () => ({
      total: 1 + trackChanges.length + Number(auto),
      entries: [
        ...(auto
          ? [
              {
                id: 'automatic',
                step: 'auto-title:fixture',
                at: Date.now(),
                actor: 'kept',
                summary: 'Recovered song titles',
                undone: reverted.size === 2,
                undoable: reverted.size < 2,
                operations: ['Example tone', 'Example signal'].map((after, index) => ({
                  index,
                  after,
                  before: '0' + (index + 1) + ' - ' + after,
                  label: 'Title',
                  undone: reverted.has(index),
                })),
              },
            ]
          : []),
        ...trackChanges.map((c) => ({
          id: c.id,
          at: c.at,
          actor: 'you',
          summary: c.summary,
          undone: c.operations.every((op) => op.undone),
          undoable: c.operations.some((op) => !op.undone),
          operations: c.operations.map((op, index) => ({
            index,
            label: op.field === 'title' ? 'Title' : 'Artist',
            before: op.before,
            after: op.after,
            undone: op.undone,
          })),
        })),
        {
          id: 'change-route-1',
          at: state.route.at,
          actor: 'kept',
          route: 'Release lookup',
          summary: 'Release lookup set the year of Album 002',
          undone: state.route.undone,
          undoable: !state.route.undone,
          operations: [{ index: 0, label: 'Year', before: '1972', after: '1984', undone: state.route.undone }],
        },
      ],
    }),
    undo: async ({ id, operations }) => {
      if (id === 'automatic') {
        for (const index of operations ?? [0, 1]) reverted.add(index)
        changed()
        return { status: 'undone' }
      }
      const change = trackChanges.find((c) => c.id === id)
      if (change) applyTrack(change, true)
      else {
        state.route.undone = true
        state.version++
      }
      return { status: 'undone' }
    },
  }
}

// The optional assistant, as the desktop preload would give it. ?assistant=on answers with a queue from the
// catalog stand-in, ?assistant=off is the opt-in state, ?assistant=fail answers with an API error. Combine with ?catalog=bridge.
export const assistantStandIn = () => {
  const mode = new URLSearchParams(location.search).get('assistant')
  if (!mode) return
  const status = {
    enabled: mode !== 'off',
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    models: { anthropic: 'claude-sonnet-5-5', local: '' },
    baseUrl: 'http://localhost:11434/v1',
    hasKey: mode !== 'off',
    canStoreKey: true,
  }
  const queue = [1, 2, 3].flatMap((a) =>
    [1, 2].map((n) => ({
      occurrenceId: `occ-album:album-${a}-${n}`,
      albumId: `album:album-${a}`,
      title: `Catalog song ${n}`,
      artist: `Artist ${a}`,
      album: `Album 00${a}`,
    })),
  )
  window.musicAssistant = {
    status: async () => ({ ...status }),
    save: async (change) =>
      Object.assign(status, {
        enabled: change.enabled ?? status.enabled,
        hasKey: change.apiKey ? true : change.clearKey ? false : status.hasKey,
      }),
    cancel: async () => {},
    ask: async ({ request }) => {
      await new Promise((resolve) => setTimeout(resolve, 600))
      if (mode === 'fail') throw new Error('The API key was not accepted. Check it in Settings.')
      return {
        message: `Here is a queue for "${request}".`,
        queue,
        steps: [
          { tool: 'search_catalog', ok: true, detail: '12 results' },
          { tool: 'build_queue', ok: true, detail: '6 tracks' },
        ],
      }
    },
  }
}

// Serialized into the browser journey, so keep this predicate self-contained.
export const pluginFree = (target) =>
  !('musicSpotify' in target) && !('musicProviders' in target) && !target.desktop?.plugin

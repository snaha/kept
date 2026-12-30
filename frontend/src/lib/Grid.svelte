<script lang="ts">
  import { updates } from './updates.svelte'
  import { unavailableLabel } from './music'
  import Notification from './notification.svelte'
  import { trackSleeve, canGenerate, hasRemix, generatedCover, noteCoverScroll } from './sleeves.svelte'
  import { phone, mobileLibrary } from './mobile.svelte'
  import { wideQueue } from './queue-layout'
  import { keyboardScope } from './keyboard'
  import { onDestroy, onMount, untrack, tick, type Snippet } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { createBrowseView } from './browse-view.svelte'
  import { registerBrowseSource, registerWallRest, type BrowseItem } from './browse-source'
  import { followJobs } from './jobs.svelte'
  import JobsStatus from './jobs-status.svelte'
  import { readPreference, writePreference } from './preferences'
  import Icon from './ui/icon.svelte'
  import Button from './ui/button.svelte'
  import Slider from './ui/slider.svelte'
  import { toolbar } from './ui-style.svelte'
  import LibrarySelect from './ui/library-select.svelte'
  import ComponentStyles from './ComponentStyles.svelte'
  import noiseBackground from './noise-background.svg'
  import { Spring } from 'svelte/motion'
  import { BROWSE_MODES, expectScan, library, playDisplayed, setMode, type Mode, type Tile } from './library.svelte'
  import { session } from './api.svelte'
  import CatalogSearch from './CatalogSearch.svelte'
  import { providerName, providers } from './providers.svelte'
  import {
    catalogSearch,
    startCatalogSearch,
    captureCatalogSearch,
    restoreCatalogSearch,
  } from './catalog-search.svelte'
  import type { Track } from './music'
  import { digWall, interleave, HALF_MIX } from './mixed-grid.svelte'
  import { player, toggle, enqueue, collectionPlayback } from './player.svelte'
  import CollectionPlayback from './CollectionPlayback.svelte'
  import CoverFlow from './cover-flow.svelte'
  import './sleeve-finish.css'
  import Chevron from './ui/disclosure-chevron.svelte'
  import DigMoments from './dig-moments.svelte'
  import {
    coverage,
    MATCH_COLOR,
    PERCENT,
    SOUND_SORTS,
    type SoundSort,
    type Moment,
    type MomentBridge,
  } from './moments'
  import DigPanel from './DigPanel.svelte'
  import ControlSwitch from './ControlSwitch.svelte'
  import { hasSource } from './traits'
  import {
    albumPlays,
    catalog,
    dig,
    digActive,
    digScore,
    resetDig,
    exploreAlbums,
    metadata,
    hasTraitReadings,
    traitReadings,
    warmColors,
    coverRevision,
  } from './discovery.svelte'
  import CollectionDetails from './CollectionDetails.svelte'
  import ManageLibrary from './manage-library.svelte'
  import TidyCard from './tidy-card.svelte'
  import { check, tidy } from './tidy.svelte'
  import Settings from './Settings.svelte'
  import { assistantAvailable, openAssistant } from './assistant.svelte'
  import { desktop } from './desktop.svelte'
  import { bg, importBackground, MATERIALS, randomBackground } from './background.svelte'

  let {
    tiles,
    moments,
    onpick,
    activeId,
    hidden,
  }: { moments?: MomentBridge; tiles: Tile[]; onpick: (t: Tile) => void; activeId?: string; hidden: boolean } = $props()

  // Cover wall from Figma Current: quiet chrome, square artwork, separate open and play controls.
  function savedNumber(key: string, fallback: number, min: number, max: number) {
    const value = Number(readPreference(key, String(fallback)))
    return Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback
  }
  let cols = $state(savedNumber('grid.cols', 6, 1, 10))
  const CAPTION_HEIGHT = 50
  let libraryCaptions = $state(readPreference('grid.details', readPreference('grid.cols') ? '0' : '1') === '1')
  $effect(() => {
    writePreference('grid.details', libraryCaptions ? '1' : '0')
  })
  let advancedLayout = $state(false)
  let gloss = $state(readPreference('grid.gloss') === '1')
  $effect(() => {
    writePreference('grid.gloss', gloss ? '1' : '0')
  })
  let browseLayout = $state(readPreference('library.layout') === 'flow' ? 'flow' : 'grid')
  let flowId = $state('')
  let coverFlow = $state<CoverFlow>()
  let gridTop = 0
  async function changeLayout(next: string) {
    cancelReveal()
    if (next === browseLayout) return
    if (browseLayout === 'grid') gridTop = scroller.scrollTop
    browseLayout = next
    writePreference('library.layout', next)
    await tick()
    scroller.scrollTo({ top: next === 'grid' ? gridTop : 0, behavior: 'instant' })
  }
  function resizeGrid(value: number) {
    cols = 11 - value
    gap = Math.round(24 + cols * 8)
  }
  let gap = $state(savedNumber('grid.gap', 48, 0, 160))
  let coversOnly = $state(readPreference('covers.only') === '1') // off by default
  let motion = $state(readPreference('motion') === '1') // off by default
  type BarMode = 'library' | 'filters' | 'layout' | 'look' | 'theme'
  function closeModes() {
    if ((phone.current && toolbar.selecting) || document.activeElement?.matches(':focus-visible'))
      document.querySelector<HTMLButtonElement>('[aria-label="Display"]')?.focus()
    toolbar.selecting = false
  }
  let sorting = $state(false)

  function showMode(mode: BarMode) {
    if (phone.current) {
      sorting = false
    }
    toolbar.mode = mode
    player.view = ''
    closeModes()
  }
  function closeSearch() {
    if (query) updateQuery('')
    mobileLibrary.searching = false
    searchInput.blur()
  }
  function toggleSort() {
    const next = !sorting
    showMode('library')
    sorting = next
  }
  const digging = $derived(dig.open && library.mode === 'albums')
  let query = $state('')
  const searching = $derived(!!query.trim())
  let extended = $state(false)
  const mixed = $derived(digging || (searching && !extended))
  let mixedCaptions = $state(readPreference('grid.mixed-details') === '1')
  const captions = $derived(mixed ? mixedCaptions : libraryCaptions)
  function toggleDetails() {
    if (!mixed) libraryCaptions = !libraryCaptions
    else {
      mixedCaptions = !mixedCaptions
      writePreference('grid.mixed-details', mixedCaptions ? '1' : '0')
    }
  }
  let mix = $state(HALF_MIX)
  let tapped = $state('')
  let selectedTrack = $state('')
  function revealDetails(event: MouseEvent, id: string) {
    if (discoveryId === id || !mixed || captions || !event.detail || !(phone.current || touch) || tapped === id)
      return false
    tapped = id
    return true
  }
  let soundOpen = $state(true)
  let soundView = $state.raw<DigMoments>()
  let seed = $state<Moment>()
  $effect(() => {
    if (!moments) {
      seed = undefined
      bySection = false
    }
  })
  const showingSound = $derived(digging && soundOpen && !!moments)
  const soundResults = $derived(showingSound && soundView?.hasContent())
  const moodFilter = $derived(digging && !showingSound && digActive())
  let bySection = $state(false)
  let songSort = $state<SoundSort>('Best match')
  let sectionSort = $state<SoundSort>('Best passage')
  function sortSound(value: SoundSort) {
    closeModes()
    if (bySection) {
      sectionSort = value
      soundView?.resetScroll()
    } else {
      songSort = value
      discoveryId = ''
      tapped = ''
      scroller?.scrollTo({ top: 0, behavior: 'instant' })
    }
  }
  const soundModes = [
    { label: 'Whole songs', section: false, hint: 'Favor consistent matches' },
    { label: 'By section', section: true, hint: 'Jump to the best passage' },
  ]
  const sectionView = $derived(showingSound && bySection)
  const displayModes = $derived(
    sectionView
      ? [
          ['library', 'Library'],
          ['theme', 'Theme'],
        ]
      : [
          ['library', 'Library'],
          ['filters', 'Advanced'],
          ['layout', 'Layout'],
          ['look', 'Background'],
          ['theme', 'Theme'],
        ],
  )
  function chooseSoundMode(section: boolean) {
    bySection = section
    showMode('library')
    if (phone.current && soundResults) sheetOpen = false
  }
  export function openMoment(value?: Moment) {
    player.view = ''
    player.queueOpen = false
    player.visOpen = false
    library.details = undefined
    chooseMode('dig')
    toolbar.mode = 'library'
    seed = value
    sheetOpen = true
    soundOpen = true
  }
  let sheetOpen = $state(true)
  let fineTune = $state(false)
  let panelHeight = $state(0)
  const sheetHeight = $derived(digging && phone.current ? panelHeight : 0)
  const sidebarWidth = $derived(digging && !phone.current ? 'clamp(270px, 23vw, 330px)' : '0px')
  export function leaveDig() {
    if (digging) chooseMode('albums')
  }
  export function chooseMode(next: Mode | 'dig') {
    const mode = next === 'dig' ? 'albums' : next
    if (digging === (next === 'dig') && mode === library.mode) return
    soundOpen = true
    bySection = false
    seed = undefined
    if (moments) sheetOpen = true
    const resetWall =
      mode !== library.mode ||
      digActive() ||
      searching ||
      showFilter !== 'all' ||
      !!library.artistFilter ||
      favoritesOnly
    tapped = ''
    dig.scope = ''
    dig.open = next === 'dig'
    mobileLibrary.searching = false
    sorting = false
    toolbar.mode = 'library'
    toolbar.selecting = false
    discoveryId = ''
    query = ''
    extended = false
    showFilter = 'all'
    library.artistFilter = ''
    favoritesOnly = false
    if (resetWall) filterChanged()
    else cancelReveal()
    if (mode !== library.mode) void setMode(mode)
  }
  $effect(() => {
    if (!phone.current) {
      sorting = false
      mobileLibrary.searching = false
      mobileLibrary.returnToSong = false
    }
  })
  function askForMusic() {
    closeModes()
    openAssistant(document.querySelector('.bar-modes > button'))
  }
  function dismissModes(event: PointerEvent) {
    if (toolbar.selecting && event.target instanceof Element && !event.target.closest('.bar-modes')) {
      toolbar.selecting = false
    }
  }
  function backToSelector() {
    player.view = ''
    toolbar.selecting = true
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>('.mode-options button[aria-pressed=true]')?.focus(),
    )
  }
  $effect(() => {
    writePreference('grid.cols', String(cols))
    writePreference('grid.gap', String(gap))
    writePreference('covers.only', coversOnly ? '1' : '0')
    writePreference('motion', motion ? '1' : '0')
  })
  let searchInput: HTMLInputElement
  let searchKind = $state('all')
  const phoneSearch = $derived(phone.current && (mobileLibrary.searching || searching || extended))
  let wallTop = 0
  let filteredTop = 0
  const otherMatches = $derived.by(() => {
    const songs = catalogSearch.tracks.length + catalogSearch.providerCount
    const others = catalogSearch.collections.filter(
      (tile) => tile.kind === (library.mode === 'albums' ? 'playlist' : 'album'),
    ).length
    const collection = library.mode === 'albums' ? 'playlist' : 'album'
    return [
      [songs, 'song'],
      [catalogSearch.artists.length, 'artist'],
      [others, collection],
    ]
      .filter(([count]) => count)
      .map(
        ([count, label]) =>
          `${count}${catalogSearch.moreLocal && label !== 'playlist' ? '+' : ''} ${label}${count === 1 ? '' : 's'}`,
      )
      .join(' · ')
  })
  function extendSearch() {
    if (!searching || extended) return
    filteredTop = scroller.scrollTop
    extended = true
    searchKind = 'all'
    toolbar.mode = 'library'
    toolbar.selecting = false
    scroller.scrollTo({ top: 0 })
    searchInput.focus({ preventScroll: true })
  }
  async function restoreWall(top: number) {
    const mine = navigationGeneration
    await tick()
    if (mine !== navigationGeneration || extended || !scroller) return
    scroller.scrollTo({ top, behavior: 'instant' })
    scrollTop = scroller.scrollTop
  }
  function collapseSearch() {
    extended = false
    searchKind = 'all'
    searchInput.focus({ preventScroll: true })
    void restoreWall(filteredTop)
  }
  function updateQuery(value: string) {
    if (!searching && value.trim()) wallTop = scroller.scrollTop
    query = value
    filteredTop = 0
    filterChanged()
    if (!value.trim()) {
      extended = false
      searchKind = 'all'
      void restoreWall(wallTop)
    }
  }
  function searchKeys(event: KeyboardEvent) {
    if (event.isComposing) return
    if (event.key === 'Enter' && searching && !extended) {
      event.preventDefault()
      extendSearch()
    } else if (event.key === 'Escape' && query) {
      event.preventDefault()
      event.stopPropagation()
      if (extended) collapseSearch()
      else updateQuery('')
    }
  }
  const QUERY_LIMIT = 500
  const searchTerm = $derived(query.trim().slice(0, QUERY_LIMIT))
  const searchAccount = $derived(JSON.stringify([session.base, session.username]))
  const catalogRevision = $derived(library.revision)
  $effect(() => {
    const term = searchTerm,
      source = library.source
    session.api
    searchAccount
    catalogRevision
    for (const { state } of providers) {
      state.connected
      state.account
    }
    return untrack(() => startCatalogSearch(term, source))
  })
  function refreshConnectivity() {
    if (searchTerm) startCatalogSearch(searchTerm, library.source)
  }
  const DEFAULT_SORT = 'artist'
  const nextDirection = { ascending: 'descending', descending: 'random', random: 'ascending' } as const
  let sort = $state(DEFAULT_SORT)
  let sortDirection = $state<keyof typeof nextDirection>('ascending')
  let sortRevision = $state(0)
  let randomSeed = $state(0)
  const activeSort = $derived(sortDirection === 'random' ? 'random' : sort)
  const sortLabel = $derived(`Sort order: ${sortDirection}. Switch to ${nextDirection[sortDirection]}`)
  let showFilter = $state('all')
  const sourceOptions = $derived<{ value: typeof library.source; label: string; disabled: boolean }[]>([
    { value: 'all', label: 'All sources', disabled: false },
    { value: 'local', label: 'Kept', disabled: false },
    ...providers
      .filter(({ state }) => state.available || state.connected)
      .map(({ source, state }) => {
        const reason = !state.connected
          ? 'Not connected'
          : state.info[library.mode] === false
            ? `No ${library.mode}`
            : ''
        return { value: source, label: reason ? `${state.info.name} · ${reason}` : state.info.name, disabled: !!reason }
      }),
  ])
  const selectedSource = $derived(sourceOptions.find((item) => item.value === library.source && !item.disabled))
  const searchScope = $derived(library.source === 'all' ? 'All sources' : (selectedSource?.label ?? 'All sources'))
  const broaderSearch = $derived(showFilter !== 'all' || !!library.artistFilter)
  $effect(() => {
    if (selectedSource) return
    // A disconnected source cannot keep the remaining library hidden.
    library.source = 'all'
    library.artistFilter = ''
  })
  let colorApplied = $state(false)
  let colorOrder = $state.raw<Record<string, number>>({})
  $effect(() => {
    const tiles = sourceTiles
    colorApplied = false
    if (activeSort === 'color') untrack(() => warmColors(tiles))
  })
  function applySort() {
    colorOrder = Object.fromEntries(sourceTiles.map((tile) => [tile.id, catalog.colors[tile.id]?.hue ?? 361]))
    sortRevision++
    filterChanged()
  }
  function selectSort(field: string) {
    if (field === 'random') {
      setDirection('random')
      return
    }
    sort = field
    setDirection(field === 'recent' || field === 'plays' ? 'descending' : 'ascending')
  }
  function setDirection(direction: keyof typeof nextDirection) {
    sortDirection = direction
    if (direction === 'random') randomSeed = Math.random()
    applySort()
  }
  let favoritesOnly = $state(false)
  // the album view stays under the visualizer, as the expanded player does
  $effect(() => {
    if (player.queueOpen) library.details = undefined
  }) // share and the visualizer open over the album, it stays underneath
  const docked = $derived(player.queueOpen && wideQueue.current)
  const covered = $derived(
    player.view === 'now-playing' || !!library.details || player.view === 'songs' || (player.queueOpen && !docked),
  )
  // The editor has its own notification slot in the header.
  const activityCovered = $derived(covered && player.view !== 'songs')
  const currentDetails = $derived.by(() => {
    const selected = library.details
    return selected ? library.tiles.find((tile) => tile.id === selected.id) || selected : null
  })
  const filtersOpen = $derived(toolbar.mode === 'filters')
  let discoveryId = $state('')
  function discover() {
    const available = cells.filter((cell) => !('pending' in cell && cell.failed))
    const candidates = available.length === 1 ? available : available.filter((t) => t.id !== discoveryId)
    if (!candidates.length) return
    const tile = candidates[Math.floor(Math.random() * candidates.length)]
    discoveryId = tile.id
    tapped = tile.id
    const index = cells.findIndex((t) => t.id === tile.id)

    scroller?.scrollTo({ top: Math.floor(index / effectiveCols) * rowStep, behavior: 'instant' })
  }
  let filterHeight = $state(110)
  $effect(() => {
    const mode = library.mode
    untrack(() => {
      if (mode === 'playlists' && sort === 'recent') sort = 'library'
    })
  })
  const modeLabels = { albums: 'Albums', playlists: 'Playlists', dig: 'Dig' }
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
  const sourceTiles = $derived(tiles.filter((t) => library.source === 'all' || t.source === library.source))
  let tagId = $state('')
  let tagChoice = $state('')
  function tagAlbum() {
    const album = sourceTiles.find((tile) => tile.id === tagChoice && tile.kind === 'album')
    tagChoice = ''
    if (!album) return
    cancelReveal()
    tagId = album.id
    player.queueOpen = false
    player.view = ''
    library.details = album
  }
  async function closeDetails() {
    const returnToDig = library.details?.id === tagId
    library.details = undefined
    if (mobileLibrary.returnToSong && phone.current && player.song) {
      mobileLibrary.returnToSong = false
      player.view = 'now-playing'
      return
    }
    if (!returnToDig) return
    await tick()
    if (!covered && digging && !player.view && !player.visOpen) {
      document.querySelector<HTMLInputElement>('.dig-panel .library-select-field input')?.focus({ preventScroll: true })
    }
  }
  $effect(() => {
    // Switching directly to the playing collection also ends the previous manual selection.
    if (!library.details || library.followingPlayback) {
      selectedTrack = ''
      tagId = ''
      mobileLibrary.returnToSong = false
    }
  })
  const genres = $derived([...new Set(sourceTiles.flatMap((tile) => metadata(tile).genres))].sort(collator.compare))
  // The source and collection filter are independent, even when chosen in the same menu.
  const hasSources = $derived(sourceOptions.length > 2)
  const showOptions = [
    { value: 'all', label: 'All music' },
    { value: 'favorites', label: 'Favorites' },
    { value: 'mood', label: 'Tagged for Dig' },
  ]
  const musicOptions = $derived([
    ...showOptions.map((option) => ({ ...option, group: hasSources ? 'Show' : undefined })),
    ...(hasSources
      ? sourceOptions.map((option) => ({
          ...option,
          value: `source:${option.value}`,
          checked: library.source === option.value,
          group: 'Source',
        }))
      : []),
    ...genres.map((genre) => ({ value: `genre:${genre}`, label: genre, group: 'Genre' })),
  ])
  const musicSummary = $derived.by(() => {
    if (library.source === 'all' || !selectedSource) return undefined
    const filter = musicOptions.find((option) => option.value === showFilter)
    return showFilter === 'all' || !filter ? selectedSource.label : `${selectedSource.label} · ${filter.label}`
  })
  function chooseMusic(value: string) {
    const source = sourceOptions.find((option) => `source:${option.value}` === value)
    if (source) {
      if (source.disabled || source.value === library.source) return
      library.source = source.value
      changeSource()
    } else {
      showFilter = value
      filterChanged()
    }
  }
  const tagged = $derived(sourceTiles.filter((tile) => hasSource(traitReadings(tile.id), 'hand')).length)
  const estimated = $derived(sourceTiles.filter((tile) => hasSource(traitReadings(tile.id), 'estimated')).length)
  const colorsReady = $derived(
    sourceTiles.filter(
      (tile) =>
        tile.cover &&
        catalog.colors[tile.id]?.colorReady &&
        catalog.colors[tile.id]?.colorRevision === coverRevision(tile),
    ).length,
  )
  const artists = $derived.by(() => {
    const names = new Set(
      sourceTiles
        .filter((tile) => tile.kind === 'album')
        .map((tile) => tile.sub)
        .filter(Boolean),
    )
    if (library.selectedArtist && (library.source === 'all' || library.source === library.selectedArtist.source)) {
      names.add(library.selectedArtist.title)
    }
    return [...names].sort(collator.compare)
  })
  let updated = $state<string[]>([])
  let updateError = $state(false)
  $effect(() => {
    if (!digging || dig.scope !== 'updated') return
    check.status?.health?.at
    let current = true
    updateError = false
    window.musicTidy
      ?.updatedAlbums?.()
      .then((ids) => {
        if (current) updated = ids
      })
      .catch(() => {
        if (current) updateError = true
      })
    return () => {
      current = false
    }
  })
  const explored = $derived(digging && !showingSound ? exploreAlbums(tiles, updated) : tiles)
  const view = createBrowseView(() => ({
    artistAlbums: library.artistAlbums,
    tiles: explored,
    source: library.source,
    query,
    artist: library.artistFilter,
    show: showFilter,
    favoritesOnly,
    coversOnly,
    sort: moodFilter ? DEFAULT_SORT : activeSort,
    direction: sortDirection === 'descending' ? -1 : 1,
    randomSeed,
    colorOrder,
    digActive: moodFilter,
    metadata,
    score: moodFilter ? digScore : () => 1,
    tagged: (tile) => hasTraitReadings(tile.id),
    plays: albumPlays,
    key: JSON.stringify([
      library.mode,
      library.source,
      query,
      library.artistFilter,
      !!library.artistAlbums,
      sort,
      sortDirection,
      sortRevision,
      randomSeed,
      showFilter,
      favoritesOnly,
      coversOnly,
      digging,
      dig.scope,
      dig.moodOn,
      dig.mood,
      dig.energy,
      dig.familiarity,
      dig.acoustic,
      dig.vocal,
    ]),
  }))
  const soundAlbums = $derived.by(() => {
    const albums = new Map<string, Tile>()
    if (showingSound)
      for (const tile of view.collections) {
        albums.set(tile.id, tile)
        for (const alias of tile.aliases ?? []) albums.set(alias, tile)
      }
    return albums
  })
  const LOCAL_ALBUM = 'local:album:'
  const albumScope = $derived(
    showingSound && library.artistFilter
      ? JSON.stringify(
          [...soundAlbums.keys()]
            .filter((id) => id.startsWith(LOCAL_ALBUM))
            .map((id) => id.slice(LOCAL_ALBUM.length))
            .sort(),
        )
      : undefined,
  )
  function acceptsSound(albumId: string) {
    if (library.source !== 'all' && library.source !== 'local') return false
    return !library.artistFilter || soundAlbums.has(albumId)
  }
  const soundItems = $derived.by(() => {
    if (!soundResults || sectionView) return []
    const songs = []
    for (const song of soundView?.songs() ?? []) {
      if (!acceptsSound(song.albumId ?? '')) continue
      const albumInfo = soundAlbums.get(song.albumId ?? '')
      songs.push({ ...song, albumInfo })
    }
    return soundView?.groupSongs(songs) ?? []
  })
  const digResults = digWall(() => ({ albums: digging && !soundResults ? view.collections : [], mix }))
  const searchTracks = $derived.by(() => {
    if (!searching || catalogSearch.query !== searchTerm || catalogSearch.source !== library.source) return []
    const results = [...catalogSearch.tracks, ...catalogSearch.providerResults.flatMap((provider) => provider.tracks)]
    return [...new Map(results.map((track) => [track.id, track])).values()]
  })
  const shown = $derived<BrowseItem[]>(
    soundResults
      ? soundItems
      : digging
        ? digResults.items
        : searching
          ? interleave(view.collections, searchTracks)
          : view.collections,
  )
  const cells = $derived(digging && !soundResults ? digResults.cells : shown)
  const digCounts = $derived.by(() => {
    const albums = cells.filter((item) => 'kind' in item).length
    const songs = shown.length - albums
    return [
      albums && (albums === 1 ? '1 album' : albums + ' albums'),
      songs && (songs === 1 ? '1 song' : songs + ' songs'),
    ]
      .filter(Boolean)
      .join(' · ')
  })
  $effect(() => {
    mix
    dig.scope
    dig.moodOn
    dig.mood
    dig.energy
    dig.familiarity
    dig.acoustic
    dig.vocal
    untrack(() => {
      if (!digging) return
      discoveryId = ''
      tapped = ''
      scroller?.scrollTo({ top: 0 })
    })
  })
  onMount(() =>
    registerWallRest(() => !extended && !query.trim() && !library.details && (!scroller || scroller.scrollTop === 0)),
  )
  // Once an artist or playlist preview is visible, append late songs to
  // that preview without unmounting the user's current selection.
  let previewKey = $state('')
  const searchKey = $derived(JSON.stringify([searchAccount, library.source, query.trim()]))
  $effect.pre(() => {
    if (
      !searching ||
      catalogSearch.query !== searchTerm ||
      catalogSearch.source !== library.source ||
      view.collections.length
    )
      previewKey = ''
    else if (!searchTracks.length && (catalogSearch.artists.length || catalogSearch.collections.length))
      previewKey = searchKey
  })
  const inlineResults = $derived(
    searching && !view.collections.length && (!searchTracks.length || previewKey === searchKey),
  )
  const failedProviders = $derived(catalogSearch.providerResults.filter((result) => result.error))
  const localFailure = $derived(Object.keys(catalogSearch.errors).length > 0)
  function retrySearch() {
    if (localFailure) startCatalogSearch(catalogSearch.query, catalogSearch.source)
    for (const result of failedProviders) result.retry()
  }
  const showingCatalog = $derived(extended || inlineResults)
  let searchResults = $state.raw<BrowseItem[]>([])
  onMount(() =>
    registerBrowseSource(() =>
      showingCatalog ? searchResults : sectionView && soundResults ? (soundView?.sectionTracks() ?? []) : shown,
    ),
  )
  onMount(followJobs)
  function filterChanged() {
    tapped = ''
    cancelReveal()
    previousBrowse = undefined
    revealMessage = ''
    scrollTop = 0
    library.details = undefined
    player.view = ''
    scroller?.scrollTo({ top: 0 })
  }
  function changeSource() {
    if (!artists.includes(library.artistFilter)) library.artistFilter = ''
    if (showFilter.startsWith('genre:') && !genres.includes(showFilter.slice('genre:'.length))) showFilter = 'all'
    filterChanged()
  }
  function resetFilters() {
    extended = false
    query = ''
    library.artistFilter = ''
    library.source = 'all'
    sort = DEFAULT_SORT
    sortDirection = 'ascending'
    showFilter = 'all'
    favoritesOnly = false
    coversOnly = false
    if (digging) resetDig()
    filterChanged()
  }

  let viewportWidth = $state(innerWidth),
    viewportHeight = $state(innerHeight),
    scrollTop = $state(0)
  // Search changes the scrollbar gutters without resizing the outer box.
  // Remeasure immediately on return, before the next ResizeObserver callback.
  $effect(() => {
    if (!extended) viewportWidth = scroller.clientWidth
  })
  let windowWidth = $state(innerWidth)
  const DESIGN_WIDTH = 3312
  const MIN_GAP = 0.2
  const pixelGap = $derived(Math.max(MIN_GAP, (gap * windowWidth) / DESIGN_WIDTH))
  const PHONE_TILE_WIDTH = 120
  const MIN_TILE_WIDTH = 140
  const preferredCols = $derived(docked || digging ? Math.round(cols * Math.min(1, viewportWidth / windowWidth)) : cols)
  const effectiveCols = $derived(
    Math.max(
      1,
      Math.min(
        preferredCols,
        Math.floor(viewportWidth / (phone.current && library.mode === 'albums' ? PHONE_TILE_WIDTH : MIN_TILE_WIDTH)),
      ),
    ),
  )
  const captionHeight = $derived(captions ? CAPTION_HEIGHT : 0)
  const rowStep = $derived(
    Math.max(1, (viewportWidth - pixelGap * (effectiveCols + 1)) / effectiveCols + pixelGap + captionHeight),
  )
  // Once browsing below the top, keep the same origin for scrolling and virtualization.
  // Revealing the toolbar over later rows must not move the album under the pointer.
  let collapsed = $state(false)
  const wallInset = $derived(collapsed ? 0 : filterHeight)
  const totalRows = $derived(Math.ceil(cells.length / effectiveCols))
  // a bounded window of rows is mounted: a couple of viewports each side so a fling lands on mounted rows, while
  // only the normal pool warms beyond it. Mounting more makes every scroll step and warmed update dearer
  const BUFFER_VIEWPORTS = 2
  const bufferRows = $derived(Math.ceil((BUFFER_VIEWPORTS * viewportHeight) / rowStep))
  const firstRow = $derived(
    Math.max(0, Math.min(totalRows, Math.floor((scrollTop - wallInset - pixelGap) / rowStep) - bufferRows)),
  )
  const lastRow = $derived(
    Math.min(totalRows, Math.ceil((scrollTop + viewportHeight - wallInset) / rowStep) + bufferRows),
  )
  $effect(() => {
    if (digging && !soundResults && !covered) {
      const end = Math.ceil((scrollTop + viewportHeight - wallInset) / rowStep) * effectiveCols
      digResults.visit(Math.floor((scrollTop - wallInset) / rowStep) * effectiveCols, end)
    }
  })
  const visibleTiles = $derived(cells.slice(firstRow * effectiveCols, lastRow * effectiveCols))
  // Covers near the viewport load at once; the rest get their src only once warmed into the cache,
  // nearest to the current scroll position first, so a fling meets loaded images instead of a queue.
  const NEAR_VIEWPORTS = 1
  const WARM_PARALLEL = 6
  const limited = window.desktop?.limitCoverWarming || import.meta.env.VITE_KEPT_PI === '1'
  const warmLimit = limited ? 1 : WARM_PARALLEL
  const warmingPaused = $derived(limited && player.audioWaiting)
  const centerRow = $derived((scrollTop - wallInset + viewportHeight / 2) / rowStep)
  const near = (index: number) =>
    index < 0 || Math.abs(Math.floor(index / effectiveCols) - centerRow) <= (NEAR_VIEWPORTS * viewportHeight) / rowStep
  // One pool of background loads outlives list changes: a new list only replaces the queue, a load already in flight
  // finishes and counts for every list (a cover is the same cover), and no URL is loaded twice. Unmount releases them:
  // clearing src drops the reference, Chromium still finishes the request
  const warmed = new SvelteSet<string>(),
    loading = new Map<string, HTMLImageElement>()
  let queue: { i: number; u: string }[] = [],
    workers = 0,
    disposed = false
  // A remix or a refresh can replace the keyed image before load arrives.
  function rememberCover(image: Element) {
    if (!image.isConnected || disposed) return
    const src = image.getAttribute('src')
    if (src) warmed.add(src)
  }
  const preload = (u: string) =>
    new Promise<void>((r) => {
      const i = new Image()
      loading.set(u, i)
      i.onload = i.onerror = () => {
        loading.delete(u)
        r()
      }
      i.src = u
    })
  // the scroll position is read when each cover is picked, so the queue follows the user.
  // ponytail: a scan of the queue per pick; sort it by distance once per list if a 10k library makes this show
  function nearest() {
    const center = untrack(() => centerRow) * untrack(() => effectiveCols)
    let best = 0,
      bestDistance = Infinity
    for (let k = 0; k < queue.length; k++) {
      const d = Math.abs(queue[k].i - center)
      if (d < bestDistance) {
        best = k
        bestDistance = d
      }
    }
    return queue.splice(best, 1)[0].u
  }
  async function warmer() {
    while (queue.length && !disposed && !warmingPaused) {
      const u = nearest()
      if (!u || warmed.has(u) || loading.has(u)) continue
      await preload(u)
      if (!disposed) warmed.add(u)
    }
    workers--
  }
  function startWarmers() {
    if (warmingPaused) return
    while (workers < warmLimit && queue.length) {
      workers++
      void warmer()
    }
  }
  $effect(() => {
    // On Pi, stop after the mounted rows. Refill only when the buffered window
    // moves, keeping absolute indices so nearest() still follows a scroll jump.
    const grid = (mixed || browseLayout === 'grid') && !(limited && extended)
    const tiles = grid ? (limited ? visibleTiles : shown) : []
    const offset = grid && limited ? firstRow * effectiveCols : 0
    untrack(() => {
      queue = tiles.flatMap((t, i) => (t.cover && !warmed.has(t.cover) ? [{ i: offset + i, u: t.cover }] : []))
      startWarmers()
    })
  })
  // Finish an in-flight image during a stall. Resume from the latest list and scroll position.
  $effect(() => {
    if (limited && !warmingPaused) untrack(startWarmers)
  })
  onDestroy(() => {
    disposed = true
    queue = []
    for (const i of loading.values()) i.src = ''
    loading.clear()
  })

  type BrowseSnapshot = {
    mode: Mode
    source: typeof library.source
    query: string
    artist: string
    selectedArtist?: Tile
    artistAlbums?: ReadonlySet<string>
    show: string
    favorites: boolean
    covers: boolean
    sort: string
    top: number
    dig: typeof dig
    search: ReturnType<typeof captureCatalogSearch>
    extended: boolean
    searchKind: string
    flowId: string
  }
  let previousBrowse = $state<BrowseSnapshot>()
  let revealMessage = $state('')
  let wantedAlbum = $state('')
  let navigationGeneration = 0
  let navigationFrame = 0
  function cancelReveal() {
    navigationGeneration++
    wantedAlbum = ''
    cancelAnimationFrame(navigationFrame)
  }
  function finishReveal(index: number) {
    const mine = navigationGeneration
    const id = wantedAlbum
    wantedAlbum = ''
    navigationFrame = requestAnimationFrame(() => {
      if (mine !== navigationGeneration || activeId !== id) return
      if (!mixed && browseLayout === 'flow' && coverFlow?.reveal(id)) return
      scroller.scrollTo({
        top: Math.max(
          0,
          wallInset + pixelGap + Math.floor(index / effectiveCols) * rowStep + rowStep / 2 - viewportHeight / 2,
        ),
        behavior: 'instant',
      })
      scrollTop = scroller.scrollTop
      navigationFrame = requestAnimationFrame(() => {
        if (mine !== navigationGeneration) return
        document
          .querySelector<HTMLButtonElement>(`[data-collection-id="${CSS.escape(id)}"]`)
          ?.focus({ preventScroll: true })
      })
    })
  }
  export function showPlayingAlbum() {
    if (!activeId) return
    cancelReveal()
    revealMessage = ''
    library.details = undefined
    player.queueOpen = false
    player.view = ''
    player.shortcutsOpen = false
    if (searching || !cells.some((tile) => tile.id === activeId)) {
      previousBrowse ??= {
        mode: library.mode,
        source: library.source,
        query,
        artist: library.artistFilter,
        selectedArtist: library.selectedArtist,
        artistAlbums: library.artistAlbums,
        show: showFilter,
        favorites: favoritesOnly,
        covers: coversOnly,
        sort,
        top: scroller.scrollTop,
        dig: { ...dig },
        search: captureCatalogSearch(),
        extended,
        searchKind,
        flowId,
      }
      query = ''
      extended = false
      library.artistFilter = ''
      showFilter = 'all'
      favoritesOnly = false
      coversOnly = false
      library.source = 'all'
      resetDig()
      dig.open = false
      if (library.mode !== 'albums') void setMode('albums')
      revealMessage = 'Showing the playing album. Your previous view is saved.'
    }
    wantedAlbum = activeId
  }
  async function returnToBrowse() {
    const saved = previousBrowse
    if (!saved) return
    cancelReveal()
    const mine = navigationGeneration
    previousBrowse = undefined
    revealMessage = ''
    const changedMode = library.mode !== saved.mode
    if (changedMode) await setMode(saved.mode)
    if (mine !== navigationGeneration) return
    query = saved.query
    extended = saved.extended
    searchKind = saved.searchKind
    flowId = saved.flowId
    restoreCatalogSearch(saved.search)
    if (saved.selectedArtist) {
      onpick(saved.selectedArtist)
      library.artistAlbums = saved.artistAlbums
    } else library.artistFilter = saved.artist
    showFilter = saved.show
    favoritesOnly = saved.favorites
    coversOnly = saved.covers
    sort = saved.sort
    library.source = saved.source
    Object.assign(dig, saved.dig)
    await tick()
    if (mine !== navigationGeneration) return
    scroller.scrollTo({ top: saved.top, behavior: 'instant' })
    scrollTop = scroller.scrollTop
    document.querySelector<HTMLInputElement>('[aria-label="Search library"]')?.focus({ preventScroll: true })
  }
  $effect(() => {
    searchAccount
    session.api
    untrack(() => {
      cancelReveal()
      previousBrowse = undefined
      revealMessage = ''
    })
  })
  $effect(() => {
    if (!wantedAlbum) return
    if (activeId !== wantedAlbum || library.details || library.mode !== 'albums') {
      untrack(cancelReveal)
      return
    }
    const index = cells.findIndex((tile) => tile.id === wantedAlbum)
    if (index >= 0) untrack(() => finishReveal(index))
    else if (!library.loading) {
      wantedAlbum = ''
      revealMessage = 'The playing album is not available in this library.'
    }
  })
  onDestroy(cancelReveal)

  let scroller: HTMLDivElement
  // A resize can arrive in several passes as the dock and toolbar are measured.
  // Keep the same collection through those passes, even when its column changes.
  type WallLayout = { columns: number; step: number; inset: number; gap: number; captionHeight: number }
  let previousLayout: WallLayout | undefined
  let anchor: { index: number; offset: number; top: number } | undefined
  $effect(() => {
    const before = previousLayout
    const after =
      !showingCatalog && (mixed || browseLayout === 'grid')
        ? { columns: effectiveCols, step: rowStep, inset: wallInset, gap: pixelGap, captionHeight }
        : undefined
    previousLayout = after
    const top = untrack(() => scrollTop)
    if (!before || !after || !top) {
      anchor = undefined
      return
    }
    if (!anchor || Math.abs(anchor.top - top) > 1) {
      // A caption may still be visible after its cover has left the viewport.
      // Anchor the first remaining cover when reflow changes the column count.
      const row = Math.max(0, Math.floor((top - before.inset + before.captionHeight) / before.step))
      anchor = { index: row * before.columns, offset: before.inset + before.gap + row * before.step - top, top }
    }
    const row = Math.floor(anchor.index / after.columns)
    scroller.scrollTop = after.inset + after.gap + row * after.step - anchor.offset
    anchor.top = scroller.scrollTop
    scrollTop = anchor.top
  })

  function trackAlbum(track: Track) {
    const album = track.albumInfo ?? catalogSearch.collections.find((tile) => tile.id === track.albumId)
    return album ?? library.tiles.find((tile) => tile.id === track.albumId)
  }
  function listen(track: Track) {
    if (player.song?.id === track.id) void toggle()
    else void playDisplayed(track)
  }
  // subtle whole-grid drift with the mouse; native scroll does the rest
  const drift = new Spring({ x: 0, y: 0 }, { stiffness: 0.05, damping: 0.5 })
  // Both bars follow the app's idle timer. Hover, keyboard focus and open menus keep the top visible.
  const touchAtLoad = matchMedia('(hover: none), (pointer: coarse)').matches
  let touch = $state(touchAtLoad)
  function ontouchstart() {
    touch = true
  }
  // A dedicated play target expresses intent, even while chrome is idle.
  function pick(t: Tile) {
    void playDisplayed(t)
  }
  let rightView = $derived(player.viewFrom === 'right' ? player.view : '')
  let overBrowse = $state(false)
  let controlsFocused = $state(false)
  let pointerNearTop = $state(true),
    pointerObserved = $state(false),
    scrollRevealed = $state(false)
  let scrollRevealTimer: ReturnType<typeof setTimeout> | undefined
  let leaveTimer: ReturnType<typeof setTimeout> | undefined
  // The Share drawer owns the screen: the pointer at the top does not pull the header over it.
  const nearTop = $derived(pointerNearTop && player.view !== 'share')
  const barShown = $derived(
    phone.current ||
      searching ||
      digging ||
      toolbar.selecting ||
      toolbar.mode !== 'library' ||
      controlsFocused ||
      !!rightView ||
      overBrowse ||
      scrollRevealed ||
      (!touch && pointerObserved && nearTop) ||
      (!hidden && !player.topHidden && (touch || nearTop)),
  )
  $effect.pre(() => {
    if (scrollTop <= 0 || phone.current) collapsed = !barShown
  })
  $effect(() => {
    if (covered || !barShown) toolbar.selecting = false
  })
  $effect(() => {
    document.documentElement.style.setProperty('--topbar', `${filterHeight}px`)
  })
  $effect(() => {
    document.documentElement.style.setProperty('--browsebar', `${barShown && !library.details ? filterHeight : 0}px`)
  })

  function chromeFocus(target: EventTarget | null) {
    if (target instanceof Element && target.matches('.grid .tile-play button:focus-visible')) {
      overBrowse = false
      pointerNearTop = false
      scrollRevealed = false
    }
    controlsFocused =
      target instanceof Element && !!target.closest('.browse, .library-select-menu') && target.matches(':focus-visible')
    if (target instanceof Element && target.matches('[aria-label="Search library"]')) {
      library.details = undefined
      toolbar.mode = 'library'
    }
  }
  // Empty: Settings opens where it thinks best.
  let settingsTab = $state('')
  function open(view: 'settings') {
    settingsTab = ''
    player.viewFrom = 'right'
    player.view = rightView === view ? '' : view
    closeModes()
  }
  // Every music folder is on a drive that is not there.
  const foldersAway = $derived.by(() => {
    const states = Object.values(desktop.status?.folderStates ?? {})
    return states.length > 0 && states.every((state) => state === 'disconnected' || state === 'empty')
  })
  async function chooseMusicFolder() {
    try {
      await window.desktop!.changeFolder('add')
      expectScan()
    } catch (error) {
      library.error = (error as Error).message
    }
  }
  function onmove(e: PointerEvent) {
    if (e.pointerType !== 'touch') {
      touch = false
      pointerObserved = true
      // Keep Play and notification controls under the pointer when the toolbar is hidden.
      const overControl = e.target instanceof Element && e.target.closest('.tile-play, .notifications')
      const near = !overControl && e.clientY <= (barShown ? filterHeight + 28 : 48)
      if (near) {
        clearTimeout(leaveTimer)
        leaveTimer = undefined
        pointerNearTop = true
      } else if (!leaveTimer && pointerNearTop)
        leaveTimer = setTimeout(() => {
          pointerNearTop = false
          leaveTimer = undefined
        }, 220)
    }
    drift.target = motion
      ? { x: (e.clientX / innerWidth) * 2 - 1, y: (e.clientY / innerHeight) * 2 - 1 }
      : { x: 0, y: 0 }
  }
  function revealAtTop() {
    scrollRevealed = true
    clearTimeout(scrollRevealTimer)
    scrollRevealTimer = setTimeout(() => (scrollRevealed = false), 1800)
  }
  onDestroy(() => {
    clearTimeout(leaveTimer)
    clearTimeout(scrollRevealTimer)
    mobileLibrary.searching = false
    mobileLibrary.returnToSong = false
    dig.open = false
  })
  function onscroll(e: Event) {
    if (disposed) return
    const next = (e.currentTarget as HTMLElement).scrollTop
    noteCoverScroll(next - scrollTop, rowStep)
    if (next < scrollTop && next <= 4) revealAtTop()
    scrollTop = next
  }
</script>

<div
  class="browse library-bar"
  inert={covered}
  class:docked
  class:extended
  class:hidden={!barShown}
  class:selecting={toolbar.selecting}
  onpointerenter={(event) => (overBrowse = event.pointerType === 'mouse')}
  onpointerleave={() => (overBrowse = false)}
  bind:clientHeight={filterHeight}
  role="region"
  aria-label="Library toolbar"
>
  <div class="bar-content">
    <span id="update-description" hidden>Kept update available in Settings</span>
    <div class="compact-bar" class:mobile={phone.current} class:digging class:phoneSearch class:sorting>
      <div class="library-modes" role="group" aria-label="Library mode">
        {#each BROWSE_MODES as mode (mode)}
          <button
            aria-pressed={mode === 'dig' ? digging : !digging && library.mode === mode}
            aria-label={mode === 'dig' ? 'Dig into your music' : modeLabels[mode]}
            onclick={() => chooseMode(mode)}
          >
            {modeLabels[mode]}
          </button>
        {/each}
      </div>
      {#if phone.current}<div class="mode-break"></div>{/if}
      {#if digging}
        {#if !sectionView || !soundResults}
          <span class="dig-count" role="status">
            {#if soundResults}
              {soundView?.status() || digCounts || 'No matches'}
            {:else}
              {dig.scope === 'updated' && updateError
                ? 'Could not load updates'
                : digCounts || (digResults.loading ? 'Finding songs…' : 'No matches')}{digResults.loading &&
              cells.length
                ? ' …'
                : ''}
              {#if digResults.failed}<button onclick={() => digResults.retry()}>Retry songs</button>{/if}
            {/if}
          </span>
          <button
            class="random-pick"
            disabled={!cells.length}
            onclick={discover}
            title="Reveal a random album or song without playing it"
          >
            <Icon name="dice" size={17} />Random pick
          </button>
        {/if}
      {:else if phone.current && !extended}
        {#if phoneSearch}<button class="icon-button" aria-label="Close search" onclick={closeSearch}>
            <Icon name="close" />
          </button>{/if}
        {#if !phoneSearch}
          <button
            class="icon-button"
            aria-label="Sort options"
            aria-expanded={sorting}
            class:selected={sorting}
            onclick={toggleSort}
          >
            <Icon name={sortDirection === 'random' ? 'shuffle' : sortDirection} />
          </button>
        {/if}
      {/if}
      <label class="browse-search">
        <Icon name="search" /><input
          type="search"
          aria-label="Search library"
          onfocus={() => {
            if (phone.current) {
              sorting = false
              mobileLibrary.searching = true
            }
          }}
          placeholder="Search music"
          maxlength={QUERY_LIMIT}
          bind:this={searchInput}
          value={query}
          oninput={(event) => updateQuery(event.currentTarget.value)}
          onkeydown={searchKeys}
          aria-keyshortcuts="/ Control+k Meta+k"
          autocomplete="off"
          spellcheck="false"
        />
      </label>
      <div class="library-controls" role="group" aria-label="Library filters and sorting">
        {#if extended}
          <div class="collection-filter">
            <LibrarySelect
              {covered}
              label="Search result type"
              bind:value={searchKind}
              onchange={() => scroller?.scrollTo({ top: 0 })}
              options={[
                { value: 'all', label: 'All results' },
                { value: 'song', label: 'Songs' },
                { value: 'album', label: 'Albums' },
                { value: 'artist', label: 'Artists' },
                ...(desktop.status?.capabilities?.playlists === false
                  ? []
                  : [{ value: 'playlist', label: 'Playlists' }]),
              ]}
            />
          </div>
        {:else}
          {#if phone.current && sorting}<div class="line-break"></div>{/if}
          <div class="show-filter">
            <LibrarySelect
              {covered}
              label="Show music"
              bind:value={() => showFilter, chooseMusic}
              options={musicOptions}
              summary={musicSummary}
            />
          </div>
          <div class="sort-filter">
            <LibrarySelect
              {covered}
              label="Sort library"
              bind:value={() => activeSort, selectSort}
              options={[
                { value: 'title', label: library.mode === 'playlists' ? 'Playlist title' : 'Album title' },
                { value: 'artist', label: 'Artist name' },
                { value: 'year', label: 'Release year' },
                { value: 'plays', label: 'Number of plays' },
                { value: 'color', label: 'Cover color' },
                { value: 'random', label: 'Random order' },
                { value: 'recent', label: 'Recently added' },
                { value: 'library', label: 'Library order' },
              ]}
            />
          </div>
          <span class="sort-status" role="status">Sort order {sortDirection}</span>
          <button
            class="sort-direction icon-button"
            aria-label={sortLabel}
            title={sortLabel}
            onclick={() => setDirection(nextDirection[sortDirection])}
          >
            <Icon name={sortDirection === 'random' ? 'shuffle' : sortDirection} />
          </button>
        {/if}
      </div>
      {#if extended}
        <button class="icon-button close-search" aria-label="Back to filtered library" onclick={collapseSearch}>
          <Icon name="back" />Back
        </button>
      {:else}
        <div class="bar-modes" class:sound-mode={showingSound} class:expanded={toolbar.selecting}>
          <button
            class="icon-button"
            class:update-ready={phone.current && updates.current?.notify}
            aria-label="Display"
            aria-describedby={phone.current && updates.current?.notify ? 'update-description' : undefined}
            aria-expanded={toolbar.selecting}
            aria-controls="toolbar-mode-options"
            class:source-active={!!library.artistFilter || (digging && library.source !== 'all')}
            title="Display"
            onclick={() => (toolbar.selecting = !toolbar.selecting)}
          >
            <Icon name="display" />
            {#if showingSound}<span>{soundModes[Number(bySection)].label}</span><span class="display-caret"></span>{/if}
          </button>
          <div
            class="mode-options"
            id="toolbar-mode-options"
            use:keyboardScope={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                closeModes()
              }
            }}
            inert={!toolbar.selecting}
          >
            {#if phone.current}
              {#if assistantAvailable()}<button aria-label="Ask for music" onclick={askForMusic}>
                  <Icon name="assistant" /> Ask for music
                </button>{/if}
            {/if}
            {#if showingSound}
              <div class="sound-options" role="group" aria-label="Match sound">
                {#each soundModes as { label, section, hint }}
                  <button aria-pressed={bySection === section} onclick={() => chooseSoundMode(section)}>
                    {label}<small>{hint}</small>
                  </button>
                {/each}
              </div>
              <div class="sound-options sound-sort" role="group" aria-label="Sort sound results">
                <span>Sort by</span>
                {#each SOUND_SORTS as label}
                  <button
                    aria-pressed={(bySection ? sectionSort : songSort) === label}
                    onclick={() => sortSound(label)}
                  >
                    {label}
                  </button>
                {/each}
              </div>
            {/if}
            {#each displayModes as [mode, label] (mode)}
              <button aria-label={label} aria-pressed={toolbar.mode === mode} onclick={() => showMode(mode as BarMode)}>
                {label}
              </button>
            {/each}
            {#if phone.current}
              <button
                class:update-ready={updates.current?.notify}
                aria-label="Settings"
                aria-pressed={player.view === 'settings'}
                onclick={() => open('settings')}
              >
                <Icon name="settings" /> Settings
              </button>
            {/if}
          </div>
        </div>
        {#if !phone.current}
          {#if assistantAvailable()}<button
              class="icon-button assistant-trigger"
              aria-label="Ask for music"
              title="Ask for music (⌘ or Ctrl J)"
              aria-keyshortcuts="Control+j Meta+j"
              onclick={(event) => openAssistant(event.currentTarget)}
            >
              <Icon name="assistant" />
            </button>{/if}
          <ControlSwitch />
          <button
            class="icon-button settings-trigger"
            class:update-ready={updates.current?.notify}
            aria-label="Settings"
            aria-describedby={updates.current?.notify ? 'update-description' : undefined}
            aria-pressed={player.view === 'settings'}
            title={updates.current?.notify ? 'Settings · Update available' : 'Settings'}
            onclick={() => open('settings')}
          >
            <Icon name="settings" />
          </button>
        {/if}
      {/if}
    </div>
    {#if library.artistFilter && !filtersOpen && !extended}
      <div class="active-artist">
        <button
          aria-label="Remove artist filter {library.artistFilter}"
          onclick={() => {
            library.artistFilter = ''
            filterChanged()
            if (!digging) searchInput.focus({ preventScroll: true })
          }}
        >
          {library.artistFilter}<Icon name="close" size={14} />
        </button>
      </div>
    {/if}
    {#if searching && !extended}
      <div class="matches">
        {#if inlineResults}
          <strong>{searchScope}</strong>
          <span role="status">{broaderSearch ? 'Ignoring collection filters' : ''}</span>
        {:else}
          <strong>
            {#if !view.collections.length}{searchTracks.length}
              {searchTracks.length === 1 ? 'song' : 'songs'} matching{:else}
              {view.collections.length}{' '}{library.mode === 'albums'
                ? view.collections.length === 1
                  ? 'album'
                  : 'albums'
                : view.collections.length === 1
                  ? 'playlist'
                  : 'playlists'} matching{/if}
          </strong>
          <span role="status">
            {broaderSearch && searchTracks.length
              ? 'Songs across ' + searchScope
              : !view.collections.length
                ? searchScope
                : otherMatches
                  ? `Also ${otherMatches}`
                  : catalogSearch.loading || catalogSearch.providerLoading
                    ? 'Searching…'
                    : ''}
          </span>
        {/if}
        {#if !showingCatalog}
          {#each catalogSearch.providerResults.filter((result) => result.offered) as result (result.provider.source)}
            <button
              class="catalog-action"
              onclick={() => {
                result.requestCatalog()
                extendSearch()
              }}
            >
              Search all of {result.provider.state.info.name}
            </button>
          {/each}
        {/if}
        <button onclick={extendSearch} aria-label="View all results" aria-keyshortcuts="Enter">
          View all results <kbd aria-hidden="true">↵</kbd>
        </button>
      </div>
    {/if}
    {#if searching && !showingCatalog && (localFailure || failedProviders.length)}
      <div class="matches search-error" role="alert">
        <span>
          {localFailure ? 'Some library results couldn’t load. ' : ''}{failedProviders
            .map((result) => result.failure)
            .join(' ')}
        </span>
        <button disabled={!localFailure && failedProviders.every((result) => result.cooling)} onclick={retrySearch}>
          Retry search
        </button>
      </div>
    {/if}
    {#if toolbar.mode !== 'library'}
      <div class="secondary-controls">
        <button
          class="icon-button"
          aria-label="Back to library"
          onclick={() => {
            toolbar.mode = 'library'
            toolbar.selecting = false
          }}
        >
          <Icon name="back" />
        </button>
        {#if filtersOpen}
          <div class="filter-tray">
            {#if digging && hasSources}
              <div class="source-filter">
                <span>Source</span>
                <LibrarySelect
                  {covered}
                  label="Source"
                  bind:value={library.source}
                  onchange={changeSource}
                  options={sourceOptions}
                />
              </div>
            {/if}
            {#if !extended && library.mode === 'albums'}<LibrarySelect
                {covered}
                label="Filter by artist"
                bind:value={library.artistFilter}
                onchange={filterChanged}
                options={[
                  { value: '', label: 'All artists' },
                  ...artists.map((name) => ({ value: name, label: name })),
                ]}
              />{/if}
            <Button variant="ghost" size="sm" onclick={resetFilters}><Icon name="reset" /> Reset filters</Button>
            <span class="library-count">{`${view.collections.length} of ${sourceTiles.length} ${library.mode}`}</span>
          </div>
        {:else if toolbar.mode === 'layout'}
          <div class="controls">
            {#if !mixed}<div class="group" aria-label="Library view">
                <button aria-pressed={browseLayout === 'grid'} onclick={() => void changeLayout('grid')}>
                  Grid
                </button><button aria-pressed={browseLayout === 'flow'} onclick={() => void changeLayout('flow')}>
                  Cover Flow
                </button>
              </div>{/if}
            {#if mixed || browseLayout === 'grid'}
              <Button variant="outline" size="sm" aria-pressed={captions} onclick={toggleDetails}>
                {mixed ? 'Album & song details' : library.mode === 'albums' ? 'Album details' : 'Playlist details'}
              </Button>
              {#if advancedLayout}<label class="slider-control">
                  <span>Columns</span><Slider
                    type="single"
                    min={1}
                    max={10}
                    step={1}
                    value={cols}
                    onValueChange={(value) => (cols = value)}
                    aria-label="Album columns"
                  /><output>{phone.current ? effectiveCols : cols}</output>
                </label><label class="slider-control">
                  <span>Gap</span><Slider
                    type="single"
                    min={0}
                    max={160}
                    step={1}
                    value={gap}
                    onValueChange={(value) => (gap = value)}
                    aria-label="Album spacing"
                  /><output>{gap}</output>
                </label>
              {:else}<label class="slider-control">
                  <span>Grid size</span><Slider
                    type="single"
                    min={1}
                    max={10}
                    step={1}
                    value={11 - cols}
                    onValueChange={resizeGrid}
                    aria-label="Advanced grid size"
                  /><output>{effectiveCols} across</output>
                </label>{/if}
              <Button
                variant="outline"
                size="sm"
                aria-pressed={advancedLayout}
                onclick={() => (advancedLayout = !advancedLayout)}
              >
                {advancedLayout ? 'Simple' : 'Advanced'}
              </Button>
            {/if}
            <Button
              variant="outline"
              size="sm"
              aria-label="Glossy sleeves"
              aria-pressed={gloss}
              onclick={() => (gloss = !gloss)}
            >
              Glossy sleeves
            </Button>
          </div>
        {:else if toolbar.mode === 'look'}
          <div class="controls">
            <span class="group" role="radiogroup" aria-label="Background">
              {#each Object.entries(MATERIALS) as [key, label] (key)}<button
                  class="opt"
                  class:on={bg.material === key}
                  role="radio"
                  aria-checked={bg.material === key}
                  disabled={key === 'custom' && !bg.custom}
                  onclick={() => (bg.material = key as keyof typeof MATERIALS)}
                >
                  {label}
                </button>{/each}<button class="opt" onclick={randomBackground}>Random</button>
            </span>
          </div>
        {:else if toolbar.mode === 'theme'}<ComponentStyles />{/if}
      </div>
    {/if}
  </div>
</div>

{#snippet songCard(track: Track)}
  {@const restriction = track.available ? undefined : unavailableLabel(track)}

  {@const ranges = soundResults && track.rawId ? soundView?.ranges(track.rawId) : undefined}
  {@const duration = track.duration ?? 0}
  {@const match = ranges && duration ? coverage(ranges, duration) : undefined}
  {@const sleeve = trackSleeve(track)}
  {@const current = player.song?.id === track.id}
  {@const listening = current && player.playing}
  {@const album = trackAlbum(track)}
  {@const artist = track.artist || track.album || 'Unknown artist'}
  <div
    class="tile-wrap record"
    class:current
    class:listening
    class:revealed={tapped === track.id}
    class:discovered={digging && (discoveryId === track.id || discoveryId === 'pending:' + track.albumInfo?.id)}
    class:coverless={!track.cover && !sleeve}
  >
    <button
      class="tile"
      data-track-id={track.id}
      aria-label="{album ? 'Open' : 'Show'} song {track.title} — {artist}{restriction ? ' · ' + restriction : ''}{match
        ? ', ' + match.percent + '% of the song matches your search'
        : ''}"
      title={match ? undefined : track.title + ' — ' + artist + (restriction ? ' · ' + restriction : '')}
      onclick={(event) => {
        if (revealDetails(event, track.id)) return
        if (!album) {
          tapped = track.id
          return
        }
        cancelReveal()
        selectedTrack = track.id
        library.details = album
        player.queueOpen = false
        player.view = ''
      }}
    >
      {#if sleeve}<img alt="" decoding="async" {@attach generatedCover(sleeve.id, sleeve.title, 'tile', track.cover)} />
      {:else if track.cover}<img alt="" src={track.cover} draggable="false" loading="lazy" />
      {:else}<span class="blank-song">{track.title}</span>{/if}
    </button>
    {#if match && ranges}
      <div
        class="match-ring"
        aria-hidden="true"
        style:--progress={match.percent + '%'}
        style:--mint={MATCH_COLOR}
      ></div>
      <div class="match-preview" aria-hidden="true" style:--mint={MATCH_COLOR}>
        <strong>{match.percent}%</strong>
        <span class="mini-timeline">
          {#each ranges as [from, to]}
            <i style:left={(from / duration) * PERCENT + '%'} style:width={((to - from) / duration) * PERCENT + '%'}
            ></i>
          {/each}
        </span>
      </div>
    {/if}
    <div class="tile-play">
      {#if !album}<button
          class="record-play add-song"
          aria-label="Add {track.title} to queue"
          disabled={!track.available}
          onclick={() => enqueue([track])}
        >
          <Icon name="plus" />
        </button>{/if}
      <button
        class="record-play"
        aria-label="{listening ? 'Pause' : 'Play'} {track.title}"
        disabled={!track.available}
        onclick={() => listen(track)}
      >
        <Icon name={listening ? 'pause' : 'play'} />
      </button>
    </div>
    {#if restriction}<span class="record-restriction">{restriction}</span>{/if}
    <span class="tile-info">
      <span class="tile-title">
        {track.title}<small>{artist}{track.source === 'local' ? '' : ' · ' + providerName(track.source)}</small>
      </span>
    </span>
  </div>
{/snippet}

{#snippet caption(t: Tile)}
  <span class="tile-info">
    <span class="tile-title">
      {t.title}<small>{t.sub}{t.source === 'local' ? '' : ` · ${providerName(t.source)}`}</small>
    </span>
  </span>
{/snippet}

{#snippet collectionCard(t: Tile, index = -1)}
  {@const matched = soundResults && !sectionView ? soundView?.count(t) : undefined}
  {@const cover = t.kind !== 'artist' && hasRemix(t.id) ? '' : t.cover}
  {@const generate = !cover && t.kind !== 'artist' && canGenerate()}
  {@const playback = collectionPlayback(t)}
  <div
    class="tile-wrap"
    class:revealed={mixed && tapped === t.id}
    class:playlist={t.kind === 'playlist'}
    class:coverless={!cover && !generate}
    class:discovered={digging && t.id === discoveryId}
    class:current={playback.current}
    class:listening={playback.listening}
  >
    <button
      class="tile"
      title="{t.title} — {t.sub}"
      class:glossy-sleeve={gloss && !!cover && !showingCatalog}
      class:active={playback.listening}
      data-collection-id={t.id}
      onclick={(event) => {
        if (revealDetails(event, t.id)) return
        cancelReveal()
        library.details = t
        player.queueOpen = false
        player.view = ''
      }}
      aria-label="Open {t.title} — {t.sub}{matched
        ? ', ' + matched + ' of ' + t.count + ' songs match your search'
        : ''}"
      aria-current={playback.current ? 'true' : undefined}
    >
      {#if showingCatalog}
        <span class="result-art" class:glossy-sleeve={gloss && !!cover}>
          {#if cover}<img src={cover} alt="" draggable="false" loading="lazy" />
          {:else if generate}<img
              alt=""
              draggable="false"
              decoding="async"
              {@attach generatedCover(t.id, t.title, 'tile', t.cover)}
            />{/if}
        </span>
        {@render caption(t)}
      {:else if cover && (warmed.has(cover) || near(index))}
        {#key cover}
          <img
            src={cover}
            alt=""
            draggable="false"
            onload={(event) => rememberCover(event.currentTarget)}
            onerror={(event) => event.currentTarget.setAttribute('hidden', '')}
          />
        {/key}
      {:else if generate}
        <img alt="" draggable="false" decoding="async" {@attach generatedCover(t.id, t.title, 'tile', t.cover)} />
      {/if}
    </button>
    {#if matched}
      <span class="match-badge" aria-hidden="true" style:--mint={MATCH_COLOR}>{matched}/{t.count}</span>
    {/if}
    <div class="tile-play">
      <CollectionPlayback
        collection={t}
        compact
        ononly={phone.current || mixed ? undefined : () => onpick(t)}
        onplay={() => {
          if (!t.available) library.details = t
          else pick(t)
        }}
      />
    </div>
    {#if !showingCatalog}{@render caption(t)}{/if}
  </div>
{/snippet}

<!-- an image dropped anywhere becomes the custom background -->
<svelte:window
  ononline={refreshConnectivity}
  onoffline={refreshConnectivity}
  bind:innerWidth={windowWidth}
  onkeydown={(e) => {
    const target = e.target
    const combo = e.ctrlKey || e.metaKey
    if (['PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp', 'Escape'].includes(e.key)) cancelReveal()
    const editing =
      target instanceof Element &&
      !!target.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="combobox"], [role="menu"], [role="radiogroup"], [role="tablist"]',
      )
    if (
      !e.defaultPrevented &&
      !e.isComposing &&
      !e.repeat &&
      !e.altKey &&
      !player.visOpen &&
      !player.view &&
      e.key.toLowerCase() === 'l' &&
      (combo || !editing)
    ) {
      e.preventDefault()
      showPlayingAlbum()
      return
    }
    if (
      e.key === 'Escape' &&
      !e.defaultPrevented &&
      extended &&
      !library.details &&
      !player.view &&
      !player.queueOpen &&
      !player.visOpen &&
      !player.shortcutsOpen
    ) {
      e.preventDefault()
      collapseSearch()
      return
    }
    if (e.key !== 'Escape' || e.defaultPrevented || player.view || player.queueOpen || player.visOpen) return
    if (library.details) void closeDetails()
    else if (toolbar.selecting) closeModes()
    else if (phone.current && sorting) sorting = false
    else if (digging && toolbar.mode === 'library') {
      if (phone.current && sheetOpen) sheetOpen = false
      else chooseMode('albums')
      document.querySelector<HTMLButtonElement>('.library-modes [aria-pressed=true]')?.focus({ preventScroll: true })
    } else if (toolbar.mode !== 'library') {
      backToSelector()
      document.querySelector<HTMLButtonElement>('[aria-label="Display"]')?.focus()
    } else return
    e.preventDefault()
  }}
  onpointerdown={(event) => {
    dismissModes(event)
    if (!(event.target instanceof Element && event.target.closest('.revealed'))) tapped = ''
  }}
  onpointermove={onmove}
  {ontouchstart}
  onfocusin={(e) => chromeFocus(e.target)}
  onfocusout={(e) => chromeFocus(e.relatedTarget)}
  ondragover={(e) => e.preventDefault()}
  ondrop={(e) => {
    e.preventDefault()
    const f = e.dataTransfer?.files[0]
    if (f) importBackground(f)
  }}
/>

{#snippet dock(controls?: Snippet)}
  <aside
    class="dig-dock"
    class:sheet={phone.current}
    aria-label="Dig controls"
    inert={covered}
    bind:clientHeight={panelHeight}
    style:--dig-width={sidebarWidth}
    style:--filter-height="{filterHeight}px"
  >
    {#if controls}
      <button
        class="dig-section"
        aria-expanded={soundOpen && sheetOpen}
        aria-controls="sound-controls"
        onclick={() => {
          sheetOpen = !soundOpen || !sheetOpen
          soundOpen = true
        }}
      >
        <Icon name="listening" size={18} />By sound<Chevron />
      </button>
      <div id="sound-controls" hidden={!soundOpen || !sheetOpen}>
        {@render controls()}
      </div>
      <button
        class="dig-section mood"
        aria-expanded={!soundOpen && sheetOpen}
        aria-controls="dig-mood"
        onclick={() => {
          sheetOpen = soundOpen || !sheetOpen
          soundOpen = false
        }}
      >
        <Icon name="dig" size={18} />By mood & energy<Chevron />
      </button>
    {/if}
    <div id="dig-mood" hidden={!!controls && (soundOpen || !sheetOpen)}>
      <DigPanel
        covered={covered || (!!controls && soundOpen)}
        embedded={!!controls}
        bind:mix
        mobile={phone.current}
        bind:sheetOpen
        bind:fineTune
        {tagged}
        {estimated}
      >
        {#if library.mode === 'albums' && sourceTiles.length}
          <LibrarySelect
            label="Tag an album"
            {covered}
            bind:value={tagChoice}
            onchange={tagAlbum}
            options={sourceTiles.map((tile) => ({ value: tile.id, label: `${tile.title} — ${tile.sub}` }))}
          />
        {/if}
      </DigPanel>
    </div>
  </aside>
{/snippet}
{#if digging}
  {#if moments}
    <div
      class="dig-layout"
      inert={covered}
      style:--filter-height="{filterHeight}px"
      style:--dig-width={sidebarWidth}
      style:--sheet-height="{sheetHeight}px"
    >
      <DigMoments
        bind:this={soundView}
        bind:bySection
        {songSort}
        {sectionSort}
        {acceptsSound}
        bridge={moments}
        bind:seed
        {albumScope}
        {dock}
        open={soundOpen}
        onsubmit={() => {
          scroller?.scrollTo({ top: 0 })
          if (bySection) toolbar.mode = 'library'
          if (phone.current) sheetOpen = false
        }}
      />
    </div>
  {:else}
    {@render dock()}
  {/if}
{/if}

<!-- the material sits on the cards' layer so it scrolls and drifts with them, or on the fixed viewport behind them -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="scroll"
  style:left={sidebarWidth}
  style:bottom="{sheetHeight}px"
  class:extended={showingCatalog}
  inert={covered || (sectionView && soundResults)}
  class:fill={!bg.tile}
  class:m-vinyl={!bg.scroll && bg.material === 'vinyl'}
  class:m-grille={!bg.scroll && bg.material === 'grille'}
  class:m-fabric={!bg.scroll && bg.material === 'fabric'}
  class:m-custom={!bg.scroll && (bg.material === 'custom' || bg.material === 'noise')}
  style:--custom={bg.material === 'noise' ? `url("${noiseBackground}")` : bg.custom ? `url("${bg.custom}")` : 'none'}
  {onscroll}
  onpointerdown={cancelReveal}
  onwheel={(e) => {
    cancelReveal()
    if (e.deltaY < 0 && scrollTop <= 4) revealAtTop()
  }}
  bind:this={scroller}
  bind:clientWidth={viewportWidth}
  bind:clientHeight={viewportHeight}
>
  {#if showingCatalog}
    <CatalogSearch
      inline={!extended}
      scope={searchScope}
      {broaderSearch}
      bind:searchResults
      bind:kind={searchKind}
      top={filterHeight}
      card={collectionCard}
      onclear={() => {
        updateQuery('')
        searchInput.focus({ preventScroll: true })
      }}
      onartist={(artist) => {
        wallTop = 0
        mobileLibrary.searching = false
        updateQuery('')
        onpick(artist)
        showMode('filters')
      }}
    />
  {:else if !mixed && browseLayout === 'flow'}
    <CoverFlow
      {gloss}
      bind:this={coverFlow}
      tiles={view.collections}
      top={filterHeight}
      bind:selectedId={flowId}
      onplay={pick}
      ononly={onpick}
      onopen={(tile) => {
        cancelReveal()
        library.details = tile
        player.queueOpen = false
        player.view = ''
      }}
    />
  {:else}
    <div
      class="grid"
      class:mixed
      class:captions
      style:--caption-height="{CAPTION_HEIGHT}px"
      class:m-vinyl={bg.scroll && bg.material === 'vinyl'}
      class:m-grille={bg.scroll && bg.material === 'grille'}
      class:m-fabric={bg.scroll && bg.material === 'fabric'}
      class:m-custom={bg.scroll && (bg.material === 'custom' || bg.material === 'noise')}
      style:--cols={effectiveCols}
      style:--gap="{pixelGap}px"
      style:margin-top="{wallInset - filterHeight}px"
      style:padding-top="{filterHeight + pixelGap + firstRow * rowStep}px"
      style:padding-bottom="calc(var(--botbar, 60px) + {pixelGap + (totalRows - lastRow) * rowStep}px)"
      style:transform="translate3d({drift.current.x * -8}px, {drift.current.y * -6}px, 0)"
    >
      {#each visibleTiles as t, i (t.id)}
        {#if 'pending' in t && t.failed}
          <button
            class="tile-wrap record retry-song"
            onclick={() => digResults.retry()}
            aria-label="Retry song from {t.album.title}"
          >
            Retry song
          </button>
        {:else if 'pending' in t}<div
            class="tile-wrap record waiting"
            class:discovered={t.id === discoveryId}
            aria-hidden="true"
          >
            {#if t.cover}<img alt="" src={t.cover} loading="lazy" />{/if}
          </div>{:else if 'kind' in t}{@render collectionCard(t, firstRow * effectiveCols + i)}{:else}{@render songCard(
            t,
          )}{/if}
      {/each}
    </div>
  {/if}
</div>

{#if !soundResults && !searching && !view.collections.length && !library.loading && !library.artistLoading}
  <div
    class="empty-library"
    class:dig-empty={digging}
    style:--dig-width={sidebarWidth}
    style:--sheet-height="{sheetHeight}px"
    style:--filter-height="{filterHeight}px"
    inert={covered}
  >
    {#if library.source !== 'all' && !sourceTiles.length}
      <p>No {library.mode} from {selectedSource?.label} in this view.</p>
      <button onclick={resetFilters}>Reset filters</button>
    {:else if library.mode === 'playlists'}
      {#if library.error}
        <h2>Couldn’t load playlists</h2>
        <button onclick={() => void setMode('playlists', true)}>Retry</button>
      {:else if !tiles.length}
        <h2>No playlists yet</h2>
        <p>Playlists from your music server appear here. Create one there, then refresh this view.</p>
        <button onclick={() => void setMode('playlists', true)}>Refresh playlists</button>
      {:else}
        <p>No playlists match these filters.</p>
        <button onclick={resetFilters}>Reset filters</button>
      {/if}
    {:else if window.desktop && !library.tiles.length && !desktop.status?.musicFolder}
      <h2>Your music starts here.</h2>
      <p>Add a music folder to start your collection.</p>
      <button onclick={chooseMusicFolder}>Add music folder</button>
    {:else if window.desktop && desktop.status?.musicFolder && !library.tiles.length && library.mode === 'albums'}
      <p>
        {foldersAway
          ? 'Your music folder is not connected. Connect its drive and your albums will return.'
          : library.scan.error || library.error
            ? 'Your music folder could not be loaded.'
            : !library.scan.checked
              ? 'Checking your music folder…'
              : library.scan.scanning || desktop.status?.nativeIndexing !== undefined
                ? 'Your collection is being indexed. Albums will appear here as they’re found.'
                : 'No music was found in this folder.'}
      </p>
      {#each desktop.status.musicFolders as folder (folder)}<p style:overflow-wrap="anywhere">{folder}</p>{/each}
      <button onclick={chooseMusicFolder}>Add music folder</button>
    {:else}
      <p>
        {library.scan.scanning
          ? 'Your collection is being indexed. Albums will appear here as they’re found.'
          : 'No music matches this view.'}
      </p>
      {#if moodFilter}<p>Try another mood or tag an album to refine your matches.</p>
        <button onclick={resetDig}> Clear Dig </button>{:else if !library.scan.scanning}<button onclick={resetFilters}>
          Reset filters
        </button>{/if}
    {/if}
  </div>
{/if}

{#if revealMessage}
  <Notification {covered} title={revealMessage} expanded>
    {#snippet actions()}
      {#if previousBrowse}<button class="primary" onclick={() => void returnToBrowse()}>
          Return to previous view
        </button>{/if}
      <button
        onclick={() => {
          previousBrowse = undefined
          revealMessage = ''
        }}
      >
        Close
      </button>
    {/snippet}
  </Notification>
{/if}
{#if activeSort === 'color' && (catalog.colorsLoading || !colorApplied)}
  <Notification
    {covered}
    state={catalog.colorsLoading ? 'running' : 'finished'}
    title={catalog.colorsLoading ? 'Reading cover colors' : 'Cover colors ready'}
    summary={colorsReady.toLocaleString() + ' covers ready.'}
    expanded
  >
    {#snippet actions()}
      <button
        class="primary"
        disabled={catalog.colorsLoading}
        onclick={() => {
          applySort()
          colorApplied = true
        }}
      >
        Apply color sort
      </button>
    {/snippet}
  </Notification>
{/if}
<JobsStatus
  covered={activityCovered || player.view === 'settings'}
  indexing={desktop.status?.nativeIndexing !== undefined
    ? desktop.status.nativeIndexing.toLocaleString() + ' songs ready'
    : library.scan.scanning
      ? library.scan.count.toLocaleString() + ' songs indexed'
      : library.scan.pending
        ? 'Starting library scan…'
        : undefined}
  onhistory={() => {
    check.openHistory = true
    player.view = 'songs'
  }}
  onreview={() => {
    check.openReview = true
    player.view = 'songs'
  }}
/>
{#if library.loading || (library.artistLoading && !library.artistAlbums)}
  <Notification {covered} state="running" title="Loading music…" />
{/if}
{#if currentDetails}{#key currentDetails.id}<CollectionDetails
      {selectedTrack}
      matches={soundResults && currentDetails.kind === 'album' ? soundView?.searchMatches() : undefined}
      startTagging={tagId === currentDetails.id}
      tile={currentDetails}
      onclose={closeDetails}
    />{/key}{/if}
{#if library.error || library.scan.error || library.scan.startError}
  <Notification covered={activityCovered} state="failed" title="Library error" expanded>
    <p role="alert">{library.error || library.scan.error || library.scan.startError}</p>
  </Notification>
{/if}
{#if player.view === 'settings'}<Settings
    bind:coversOnly
    bind:motion
    initialTab={settingsTab}
    onpair={session.admin
      ? () => {
          player.queueOpen = false
          player.viewFrom = 'bottom'
          player.view = 'share'
        }
      : undefined}
    onclose={() => {
      if (player.view === 'settings') player.view = ''
    }}
    onmanage={() => {
      settingsTab = 'library'
      player.view = 'songs'
    }}
  />{/if}
{#if player.view === 'songs'}<ManageLibrary
    ondig={() => {
      player.view = ''
      chooseMode('dig')
      resetDig()
      library.source = 'all'
      mix = 0
      dig.scope = 'updated'
    }}
    onclose={() => (player.view = '')}
  />{/if}
{#if window.musicTidy}<TidyCard
    covered={activityCovered}
    onreview={(query) => {
      tidy.query = query
      player.view = 'songs'
    }}
    onsettings={() => {
      settingsTab = 'library'
      player.view = 'settings'
    }}
  />{/if}

<style>
  button.update-ready {
    position: relative;
  }
  button.update-ready::before {
    content: '';
    pointer-events: none;
    position: absolute;
    top: 3px;
    right: 3px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ui-accent);
    box-shadow: 0 0 0 2px var(--ui-surface);
  }
  .scroll {
    --u: calc(100vw / 3312);
    position: fixed;
    inset: 0 var(--sidebar, 0px) 0 0;
    overflow-y: auto;
    overflow-x: hidden;
    scrollbar-width: thin;
    scrollbar-color: #333 #000;
    scrollbar-gutter: stable both-edges;
    /* built-in materials: each is grain + a structure + the same two diagonal light bands */
    --grain: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0.09 0'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url(%23n)'/%3E%3C/svg%3E")
      0 0 / 200px 200px;
    --sheen: repeating-linear-gradient(
      105deg,
      #fff0 0,
      #ffffff0a 160px,
      #ffffff16 270px,
      #ffffff0a 380px,
      #fff0 520px,
      #fff0 780px,
      #ffffff0a 920px,
      #ffffff16 1030px,
      #ffffff0a 1140px,
      #fff0 1300px,
      #fff0 1400px
    );
  }
  .grid {
    overflow-anchor: none;
    display: grid;
    align-content: start;
    grid-template-columns: repeat(var(--cols), 1fr);
    gap: var(--gap);
    padding-inline: var(--gap);
    min-height: 100%;
    box-sizing: border-box;
    will-change: transform;
  }
  /* custom: the imported image as authored, repeated at its own size or stretched to cover */
  .m-custom {
    background: var(--custom) center / auto repeat #000;
  }
  .fill .m-custom,
  .fill.m-custom {
    background-size: cover;
    background-repeat: no-repeat;
  }
  /* vinyl: pressed hairline grooves */
  .m-vinyl {
    background:
      var(--grain), repeating-linear-gradient(to bottom, #fff0 0 2px, #00000033 2px 3px, #ffffff06 3px 4px),
      var(--sheen);
  }
  /* grille: perforated gunmetal, staggered round holes with a lit top edge, brushed base */
  .m-grille {
    background:
      var(--grain),
      radial-gradient(circle at 50% 50%, #000 0 2px, #ffffff10 2.3px 2.7px, #0000 3px) 0 0 / 9px 15.6px,
      radial-gradient(circle at 50% 50%, #000 0 2px, #ffffff10 2.3px 2.7px, #0000 3px) 4.5px 7.8px / 9px 15.6px,
      repeating-linear-gradient(to right, #ffffff05 0 1px, #0000 1px 3px),
      var(--sheen),
      linear-gradient(#1c1c1c, #151515);
  }
  /* fabric: fine crosshatch weave with a soft nap */
  .m-fabric {
    background:
      var(--grain), repeating-linear-gradient(45deg, #ffffff07 0 1px, #0000 1px 4px),
      repeating-linear-gradient(-45deg, #ffffff07 0 1px, #0000 1px 4px),
      repeating-linear-gradient(to bottom, #00000030 0 1px, #0000 1px 4px), var(--sheen),
      linear-gradient(#141414, #0e0e0e);
  }

  .browse {
    position: fixed;
    inset: 0 var(--sidebar, 0px) auto 0;
    z-index: 6;
    color: var(--ui-text);
    background: var(--ui-surface);
    border-bottom: 1px solid var(--ui-border);
    font: 12px/1.4 var(--ui-font);
    will-change: transform;
  }
  /* An open toolbar menu must take clicks ahead of the notification stack. */
  .browse.selecting {
    z-index: 10;
  }
  .matches {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 12px 8px;
    border-top: 1px solid var(--ui-border);
    font-size: 13px;
  }
  .browse .matches button:focus-visible {
    outline-offset: -2px;
  }
  .matches span {
    margin-left: auto;
    color: var(--ui-text-muted);
  }
  .browse .matches button {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 32px;
    padding: 4px 8px;
    background: var(--ui-muted);
    border-radius: var(--ui-radius);
  }
  .browse .matches button:hover {
    background: color-mix(in srgb, var(--ui-accent) 18%, var(--ui-muted));
  }
  .browse .matches button {
    font-weight: 600;
    color: var(--ui-accent);
  }
  kbd {
    font: inherit;
    border: 1px solid var(--ui-border);
    padding: 0 4px;
    border-radius: 4px;
  }
  .scroll.extended {
    background: var(--ui-surface);
    scrollbar-gutter: auto;
  }
  .browse.extended {
    --bar-max-width: var(--search-width);
  }
  .extended .compact-bar {
    --field-height: 44px;
    padding: 12px var(--search-gutter);
    gap: 8px;
    font-size: 16px;
  }
  .extended .close-search {
    display: flex;
    justify-content: center;
    gap: 6px;
    flex-basis: auto;
    width: auto;
    min-height: 44px;
    padding-inline: 8px;
    border-radius: var(--ui-radius);
  }
  .phoneSearch .browse-search input::-webkit-search-cancel-button,
  .extended .browse-search input::-webkit-search-cancel-button {
    display: none;
  }
  .extended .collection-filter {
    max-width: 160px;
  }
  :global(:root) .compact-bar .browse-search,
  :global(:root) .compact-bar :global(.library-select-field) {
    box-sizing: border-box;
    height: var(--field-height);
    border-radius: var(--ui-radius);
  }
  :global(:root) .compact-bar :global(.library-select-field :is(input, button)) {
    height: 100%;
    min-height: 0;
    font: inherit;
  }
  .browse.hidden {
    opacity: 0;
    transform: translateY(-100%);
    pointer-events: none;
  }
  .compact-bar {
    --field-height: 34px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    min-height: 48px;
    font-size: 14px;
    box-sizing: border-box;
  }
  .browse button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    border: 0;
    background: transparent;
    border-radius: 4px;
  }
  .browse button:hover {
    background: var(--ui-muted);
  }
  .browse button:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .browse :is(input, button):focus-visible {
    outline: 2px solid var(--ui-text);
    outline-offset: 2px;
  }
  .browse-search {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 0 9px;
    min-width: 80px;
    flex: 1.15;
    background: var(--ui-muted);
    border: 1px solid var(--ui-border);
    border-radius: 4px;
  }
  .browse-search :global(svg) {
    width: 16px;
    height: 16px;
  }
  .browse-search input {
    width: 100%;
    min-width: 0;
    min-height: 32px;
    padding: 6px 0;
    border: 0;
    color: inherit;
    background: transparent;
    font: inherit;
  }
  :global(:root) .browse .browse-search input[type='search'] {
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    padding: 6px 0;
  }
  :global(:root) .browse .browse-search input[type='search']::placeholder {
    color: var(--ui-text-muted);
    opacity: 1;
  }
  :global(:root) .browse .browse-search input[type='search']:focus-visible {
    outline: none;
  }

  .show-filter,
  .sort-filter,
  .collection-filter {
    flex: 1;
    min-width: 0;
  }
  .collection-filter:only-child {
    flex: 0 1 240px;
  }
  .compact-bar :global(.library-select-field) {
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
  }
  .library-controls {
    display: contents;
  }
  .compact-bar :global(.library-select-field input) {
    padding: 6px 8px;
    font-size: inherit;
  }
  .sort-status {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .icon-button {
    display: grid;
    place-items: center;
    flex: 0 0 34px;
    width: 34px;
    min-height: 34px;
    padding: 0;
  }
  .bar-modes {
    position: relative;
  }
  .compact-bar:not(.mobile) .sound-mode {
    margin-inline-start: auto;
  }
  .compact-bar:not(.mobile) .bar-modes.sound-mode > button {
    min-width: 146px;
  }
  .browse .bar-modes.sound-mode > button {
    display: flex;
    align-items: center;
    justify-content: center;
    width: auto;
    gap: 8px;
    padding-inline: 10px;
    background: var(--ui-muted);
    white-space: nowrap;
    border-radius: var(--ui-radius);
  }
  .display-caret {
    width: 6px;
    height: 6px;
    border: solid currentColor;
    border-width: 0 1.5px 1.5px 0;
    transform: translateY(-2px) rotate(45deg);
  }
  .sound-sort > span {
    font-size: 12px;
    color: var(--ui-text-muted);
    padding: 4px 12px;
  }
  .browse .mode-options .sound-options.sound-sort button {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .sound-sort button[aria-pressed='true']::after {
    content: '✓';
  }
  .sound-mode .mode-options {
    max-height: calc(100dvh - var(--botbar, 60px) - 78px);
    overflow-y: auto;
    width: 212px;
  }
  .sound-options {
    display: grid;
    padding-bottom: 6px;
    margin-bottom: 6px;
    border-bottom: 1px solid var(--ui-border);
  }
  .sound-options small {
    display: block;
    font-size: 12px;
    color: var(--ui-text-muted);
  }
  .browse .mode-options .sound-options button {
    display: block;
    font-weight: 500;
  }
  @media (max-width: 370px) {
    .mobile .sound-mode > button span {
      display: none;
    }
  }
  @media (min-width: 371px) {
    .mobile .sound-mode > button :global(svg) {
      display: none;
    }
  }
  .mode-options {
    z-index: 2;
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    width: 180px;
    padding: 6px;
    display: flex;
    flex-direction: column;
    background: var(--ui-surface);
    box-shadow: var(--menu-shadow);
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius);
    opacity: 0;
    visibility: hidden;
    pointer-events: none;
  }
  .expanded .mode-options {
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
  }
  .mode-options button {
    min-height: 40px;
    padding: 8px 12px;
    text-align: left;
  }
  .mode-options button[aria-pressed='true'] {
    background: var(--ui-muted);
  }
  .secondary-controls {
    display: flex;
    gap: 12px;
    align-items: center;
    padding: 8px 14px;
    border-top: 1px solid var(--ui-border);
  }
  .source-filter {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    color: var(--ui-text-muted);
  }
  .source-active {
    position: relative;
  }
  .source-active::after {
    content: '';
    position: absolute;
    right: 3px;
    top: 3px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ui-accent);
  }
  .filter-tray,
  .controls {
    display: flex;
    align-items: center;
    gap: 16px;
    flex: 1;
    min-width: 0;
    flex-wrap: wrap;
  }
  .library-count {
    margin-left: auto;
    color: var(--ui-text-muted);
  }
  .slider-control {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 240px;
  }
  .slider-control :global([data-slot='slider']) {
    flex: 1;
  }
  output {
    font-variant-numeric: tabular-nums;
    min-width: 3ch;
  }
  .group {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .group button {
    padding: 8px 12px;
    min-height: 36px;
  }
  .group button.on {
    background: var(--ui-muted);
  }
  /* --edge is the outline from Figma, drawn outside the cover: 2px on hover, 8px on a 200px tile (scaled with it) while playing */
  .tile-wrap {
    position: relative;
    isolation: isolate;
    aspect-ratio: 1;
    min-width: 0;
    container-type: inline-size;
    --edge: 2px;
  }
  .tile-wrap.listening {
    --edge: clamp(3px, 4cqw, 8px);
  }
  .tile-wrap:hover,
  .tile-wrap:focus-within,
  .tile-wrap.listening {
    z-index: 1;
  } /* the outline spills over the neighbours */
  .tile-wrap::after {
    content: '';
    position: absolute;
    z-index: 4;
    inset: calc(-1 * var(--edge));
    border: var(--edge) solid #fafafa;
    border-radius: calc(2px + var(--edge));
    pointer-events: none;
    opacity: 0;
  }
  .tile-wrap:hover::after,
  .tile-wrap:focus-within::after,
  .tile-wrap.listening::after {
    opacity: 1;
  }
  @media (prefers-reduced-motion: no-preference) {
    .grid {
      transition: margin-top 280ms cubic-bezier(0.32, 0.06, 0.24, 1);
    }
    .browse {
      transition:
        transform 280ms cubic-bezier(0.32, 0.06, 0.24, 1),
        opacity 90ms ease-out;
    }
    .browse.hidden {
      transition-delay: 0ms, 170ms;
    }
    .tile-wrap::after,
    .tile-play {
      transition: opacity 120ms ease-out;
    }
  }
  .tile {
    all: unset;
    display: block;
    cursor: pointer;
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #191919;
    border-radius: 2px;
    box-shadow: 0 3px 6px #0004;
  }
  .coverless .tile,
  .coverless .result-art,
  .tile:has(> :global(img[hidden])) {
    background: var(--cover-blank);
  }
  .tile img:not([hidden]) {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .tile:focus-visible {
    outline: 2px solid white;
    outline-offset: 3px;
  }
  .tile-play {
    position: absolute;
    z-index: 3;
    top: 8px;
    right: 8px;
    opacity: 0;
    pointer-events: none;
  }
  @container (max-width: 150px) {
    .tile-play {
      top: 4px;
      right: 4px;
    }
  }
  .tile-wrap:hover .tile-play,
  .tile-wrap:focus-within .tile-play,
  .tile-wrap.current .tile-play {
    opacity: 1;
    pointer-events: auto;
  }
  .tile-info {
    position: absolute;
    z-index: 2;
    bottom: 0;
    left: 0;
    right: 0;
    min-height: 50%;
    box-sizing: border-box;
    padding: 30px 8px 8px;
    display: flex;
    align-items: flex-end;
    gap: 8px;
    background: linear-gradient(transparent, #000000b3);
    color: #fafafa;
    pointer-events: none;
    opacity: 0;
    transition: opacity 120ms ease-out;
    font: 14px/1.43 var(--ui-font);
  }
  .tile-wrap:hover .tile-info,
  .tile-wrap:focus-within .tile-info,
  .discovered .tile-info,
  .coverless .tile-info,
  .tile:has(> :global(img[hidden])) ~ .tile-info {
    opacity: 1;
  }
  .tile-title {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 700;
  }
  .tile-title small {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: inherit;
    font-weight: 400;
  }
  .match-ring,
  .match-preview,
  .match-badge {
    position: absolute;
    pointer-events: none;
    z-index: 2;
  }
  .match-ring {
    inset: 0;
    border-radius: 50%;
    background: conic-gradient(var(--mint) var(--progress), #161919cc 0);
    mask: radial-gradient(
      closest-side,
      transparent calc(100% - clamp(2px, 1.65cqw, 4px)),
      black calc(100% - clamp(2px, 1.65cqw, 4px) + 0.6px)
    );
  }
  .match-preview,
  .match-badge {
    color: white;
    background: #101515ed;
    font: 600 clamp(11px, 7cqw, 14px)/1.2 var(--ui-font);
    font-variant-numeric: tabular-nums;
    border-radius: 6px;
    box-shadow: 0 1px 5px #0004;
  }
  .match-badge {
    top: clamp(4px, 4cqw, 9px);
    left: clamp(4px, 4cqw, 9px);
    padding: 4px 7px;
    color: var(--mint);
  }
  .match-preview {
    opacity: 0;
    display: flex;
    align-items: center;
    gap: 5%;
    left: 15%;
    width: 70%;
    box-sizing: border-box;
    top: 41%;
    transform: translateY(-50%);
    padding: 4% 5%;
  }
  .tile-wrap:is(:hover, :focus-within, .revealed, .discovered) .match-preview {
    opacity: 1;
  }
  .mini-timeline {
    position: relative;
    flex: 1;
    background: #ffffff40;
    overflow: hidden;
    border-radius: 2px;
    height: clamp(4px, 3cqw, 7px);
  }
  .mini-timeline i {
    position: absolute;
    inset-block: 0;
    background: var(--mint);
  }
  @container (max-width: 130px) {
    .match-preview {
      top: 49%;
      padding-block: 2%;
    }
    .match-badge {
      padding: 3px 4px;
    }
  }
  .record.retry-song {
    border-radius: 50%;
    color: var(--ui-text);
    background: var(--ui-surface);
  }
  .record.waiting,
  .record.waiting img {
    display: block;
    border-radius: 50%;
    background: var(--ui-muted);
    opacity: 0.5;
    width: 100%;
    object-fit: cover;
    aspect-ratio: 1;
  }
  .record .tile,
  .record.tile-wrap::after,
  .record.discovered {
    border-radius: 50%;
  }
  .record .tile::before,
  .record .tile::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: 50%;
    pointer-events: none;
    z-index: 1;
  }
  .record .tile::before {
    background:
      repeating-radial-gradient(circle, #1111 0 1px, #fff1 1px 2px, #1112 2px 3px),
      conic-gradient(from 25deg, #0002, #fff3 7%, #0001 16%, #0003 35%, #fff3 55%, #0002 70%, #0001);
    box-shadow:
      inset 0 0 0 3px #151515,
      inset 0 0 0 4px #ffffff42;
  }
  .record .tile::after {
    inset: 47%;
    background: #141415;
    border: 1px solid #fff9;
    box-shadow:
      0 0 0 9px #0002,
      0 0 0 10px #fff4;
  }
  .blank-song {
    position: absolute;
    inset: 20% 12% auto;
    text-align: center;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .record .tile-play {
    display: flex;
    gap: 4px;
  }
  .record-restriction {
    position: absolute;
    top: 46cqw;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 3;
    width: max-content;
    max-width: 90%;
    box-sizing: border-box;
    background: #101010ed;
    color: #fff;
    padding: 3px 6px;
    border-radius: var(--ui-radius);
    text-align: center;
    font: 600 clamp(10px, 6cqw, 13px)/1.2 var(--ui-font);
    overflow-wrap: anywhere;
    pointer-events: none;
  }
  .record-play {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border: 0;
    border-radius: 5px;
    background: #101010e6;
    color: #fff;
    cursor: pointer;
  }
  .grid.mixed:not(.captions) .record .tile-info {
    min-height: 50%;
    height: 50%;
    border-radius: 0 0 50% 50% / 0 0 100% 100%;
    text-align: center;
    padding: 0 14% 11%;
    background: linear-gradient(transparent, #000e);
  }
  .grid.mixed:not(.captions) .tile-wrap:is(:hover, :focus-within, .revealed, .discovered) .tile {
    box-shadow: 0 0 24px #ffffff57;
  }
  .grid.mixed:not(.captions) .tile-wrap:is(.revealed, .discovered)::after,
  .grid.mixed .revealed .tile-info,
  .grid.mixed .revealed .tile-play {
    opacity: 1;
    pointer-events: none;
  }
  .grid.mixed .revealed .tile-play {
    pointer-events: auto;
  }
  @media (prefers-reduced-motion: no-preference) {
    .record.listening img {
      animation: record-turn 14s linear infinite;
    }
  }
  @keyframes record-turn {
    to {
      transform: rotate(360deg);
    }
  }
  .discovered {
    outline: 2px solid var(--ui-text);
    outline-offset: 3px;
  }
  .active-artist {
    padding: 4px 8px;
  }
  .browse .active-artist button {
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--ui-muted);
    border-radius: var(--ui-radius);
    min-height: 34px;
    padding-inline: 10px;
    overflow-wrap: anywhere;
  }
  .empty-library {
    position: fixed;
    inset: 35% calc(10% + var(--sidebar, 0px)) auto 10%;
    text-align: center;
    color: var(--ui-text);
    font: 16px/1.5 var(--ui-font);
  }
  .empty-library.dig-empty {
    inset: var(--filter-height) var(--sidebar, 0px) calc(var(--botbar, 60px) + var(--sheet-height)) var(--dig-width);
    overflow: auto;
    padding: 8px 12px;
    align-content: center;
  }
  .empty-library.dig-empty p {
    margin: 4px;
  }
  @media (max-width: 700px) {
    .empty-library.dig-empty p + p {
      display: none;
    }
  }
  .empty-library p + p {
    color: var(--ui-text-muted);
    font-size: 13px;
  }
  .empty-library button {
    color: inherit;
    background: var(--ui-surface);
    border: 1px solid var(--ui-border);
    border-radius: 4px;
    padding: 10px 14px;
    cursor: pointer;
    font: inherit;
    margin: 4px;
  }
  .empty-library h2 {
    margin: 0 0 12px;
    font-size: 24px;
    font-weight: 600;
    letter-spacing: -0.025em;
  }
  .empty-library button {
    min-height: 44px;
  }
  .empty-library button:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: 3px;
  }
  @media (max-width: 1260px) {
    .docked .compact-bar {
      flex-wrap: wrap;
    }
    .docked .library-controls {
      order: 1;
      flex: 1 0 100%;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .docked.extended .library-controls {
      flex: 0 1 160px;
      order: 0;
    }
  }
  @media (max-width: 1100px) {
    .compact-bar {
      gap: 6px;
      font-size: 13px;
    }
  }
  @media (max-width: 900px) {
    .compact-bar {
      flex-wrap: wrap;
      padding: 8px 12px;
    }
    .compact-bar {
      --field-height: 44px;
    }
    .icon-button {
      min-width: 44px;
      min-height: 44px;
    }
    .library-controls {
      order: 1;
      flex: 1 0 100%;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .extended .collection-filter {
      max-width: none;
    }
    .extended .library-controls {
      flex: 0 1 152px;
      order: 0;
    }
    .sort-direction {
      flex: 0 0 44px;
    }
    .compact-bar :global(.control-switch) {
      order: 2;
      flex: 1 0 auto;
      justify-content: center;
    }
    .collection-filter:only-child {
      flex: 1;
    }
  }
  @media (max-width: 700px) {
    .compact-bar {
      font-size: 12px;
    }
    .matches {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 2px 6px;
      font-size: 12px;
    }
    .browse .matches button:focus-visible {
      outline-offset: -2px;
    }
    .matches strong:has(+ span:empty) {
      grid-row: 1 / 3;
    }
    .matches span:empty {
      display: none;
    }
    .matches span {
      margin: 0;
    }
    .browse .matches button {
      grid-column: 2;
      grid-row: 1 / 3;
      min-height: 44px;
    }

    .browse .matches .catalog-action {
      grid-column: 1 / -1;
      grid-row: auto;
      justify-content: center;
    }
    .collection-filter {
      flex: 0.9;
    }
    .sort-filter {
      flex: 1.1;
    }
    .compact-bar :global(.library-select-field input) {
      padding-inline: 6px 0;
    }
    .source-filter {
      width: 100%;
    }
    .secondary-controls {
      align-items: flex-start;
    }
    .filter-tray,
    .controls {
      gap: 10px;
    }
    .filter-tray :global(.library-select-field) {
      flex: 1;
      min-width: 150px;
      width: auto;
    }
    .slider-control {
      min-width: 0;
      width: 100%;
    }
    .library-count {
      margin: 0;
    }
    .mode-options {
      right: -40px;
    }
    .tile-info {
      font-size: 11px;
    }
  }
  .mobile.compact-bar {
    --field-height: 44px;
    padding: calc(4px + env(safe-area-inset-top)) max(8px, env(safe-area-inset-right)) 4px
      max(8px, env(safe-area-inset-left));
    gap: 0 4px;
    flex-wrap: wrap;
    font-size: 16px;
  }
  .extended .mobile {
    padding-inline: var(--search-gutter);
    row-gap: 6px;
  }
  .mobile:not(.digging) .library-controls:has(.show-filter) {
    display: contents;
  }
  .mobile .line-break {
    order: 1;
    flex-basis: 100%;
    height: 4px;
  }
  .mobile .show-filter {
    flex: 0 1 32%;
    order: -1;
  }
  .mobile .sort-filter,
  .mobile .sort-direction {
    order: 2;
  }
  .mobile:not(.sorting) .sort-filter,
  .mobile:not(.sorting) .sort-direction,
  .digging .browse-search,
  .digging .library-controls {
    display: none;
  }
  .mobile .library-modes,
  .mobile .bar-modes {
    order: -3;
  }
  .mobile .mode-break {
    order: -2;
    flex-basis: 100%;
    height: 4px;
  }
  .mobile .browse-search {
    min-width: 0;
    order: -1;
  }
  .mobile .icon-button:not(.close-search) {
    flex-basis: 44px;
    width: 44px;
    min-height: 44px;
  }
  .mobile .selected,
  .mobile .expanded > button {
    background: var(--ui-muted);
  }
  /* A hidden menu still extends the scrollable toolbar on phones. */
  .mobile .bar-modes:not(.expanded) .mode-options {
    display: none;
  }
  .mobile .mode-options {
    right: 0;
    top: calc(100% + 4px);
    z-index: 2;
    max-height: calc(100dvh - var(--botbar) - 82px);
    overflow-y: auto;
  }
  .mobile .mode-options button {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    font-size: 15px;
  }
  @media (max-width: 700px), (pointer: coarse) and (max-height: 500px) and (max-width: 999px) {
    .scroll {
      scrollbar-gutter: auto;
      scroll-padding-block: var(--topbar) var(--botbar);
    }
    .tile-play {
      opacity: 1;
      pointer-events: auto;
      top: auto;
      bottom: 6px;
      right: 6px;
    }
    .extended .tile-play {
      top: 4px;
      bottom: auto;
    }
    .tile-play :global(button.compact) {
      border-radius: 50%;
      width: 44px;
      height: 44px;
      min-height: 44px;
      background: #101010cc;
    }
    .grid:not(.captions) .tile-play {
      top: 6px;
      bottom: auto;
    }
    .filter-tray :global(.library-select-field input) {
      height: 44px;
      font-size: 16px;
    }
    .filter-tray :global(.library-select-field button) {
      flex-basis: 44px;
    }
    .filter-tray :global([data-slot='button']) {
      min-height: 44px;
    }
    .browse:not(.selecting) {
      max-height: calc(100dvh - var(--botbar, 68px));
      overflow-y: auto;
    }
  }
  @media (max-width: 460px) {
    .extended .library-controls {
      flex: 1 0 100%;
      order: 1;
    }
    .extended .compact-bar :global(.library-select-field input) {
      padding-inline: 10px;
    }
    .extended .compact-bar :global(.library-select-field button) {
      flex-basis: 40px;
    }
  }
  /* Search captions sit below the sleeve. The wall retains its full-bleed artwork. */
  .extended .tile-wrap {
    aspect-ratio: auto;
    align-self: start;
  }
  .extended .tile-wrap .tile {
    height: auto;
    background: transparent;
    box-shadow: none;
  }
  .result-art {
    position: relative;
    display: block;
    aspect-ratio: 1;
    background: #191919;
    overflow: hidden;
    border-radius: 2px;
  }
  .result-art img {
    position: absolute;
    inset: 0;
  }
  .extended .tile-info {
    position: static;
    opacity: 1;
    padding: 8px 0 2px;
    min-height: 0;
    background: none;
    font-size: 13px;
  }
  .extended .tile-title small {
    color: var(--ui-text-muted);
    font-size: 12px;
  }
  .extended .tile-wrap::after {
    bottom: auto;
    aspect-ratio: 1;
  }
  @media (hover: none) {
    .grid .tile-wrap .tile-info {
      opacity: 1;
      min-height: 0;
      padding: 20px 6px 6px;
      background: linear-gradient(transparent, #000e);
    }
    @container (max-width: 115px) {
      .grid .tile-title small {
        display: none;
      }
    }
  }
  @media (hover: none) {
    .tile-play {
      opacity: 1;
      pointer-events: auto;
    }
  }
  @media (max-width: 700px), (hover: none) {
    .grid.mixed:not(.captions) .tile-wrap:not(.revealed, .discovered) .tile-info,
    .grid.mixed:not(.captions) .tile-wrap:not(.revealed, .discovered, .current) .tile-play {
      opacity: 0;
      pointer-events: none;
    }
    .grid.mixed:not(.captions) .tile-wrap:has(:focus-visible) :is(.tile-info, .tile-play) {
      opacity: 1;
    }
    .grid.mixed:not(.captions) .tile-wrap:has(:focus-visible) .tile-play {
      pointer-events: auto;
    }
    .grid.mixed:not(.captions) .tile-info {
      font-size: 12px;
      line-height: 16px;
    }
    .grid.mixed .tile-title small {
      display: block;
    }
    .grid.mixed .tile-play {
      right: 4px;
    }
    .record .tile-play {
      display: flex;
      gap: 4px;
    }
    .record-play {
      height: 44px;
      width: 44px;
    }
  }
  .grid.captions .tile-wrap {
    align-self: start;
    margin-bottom: var(--caption-height);
  }
  .grid.captions .tile-wrap .tile-info {
    top: 100%;
    bottom: auto;
    height: var(--caption-height);
    min-height: 0;
    opacity: 1;
    align-items: start;
    padding: 8px 0 0;
    background: none;
    font: 14px/18px var(--ui-font);
    text-shadow: 0 1px 3px #000;
  }
  .grid.captions .tile-title small {
    display: block;
    font-size: 13px;
    color: #e4e4e7;
  }
  @media (prefers-reduced-motion: reduce) {
    .browse,
    .browse.hidden,
    .tile-info {
      transition: none;
      transform: none;
    }
  }
  .compact-bar:not(.mobile) :is(.show-filter, .sort-filter) {
    flex: 0 1 168px;
  }
  .compact-bar:not(.mobile) .show-filter {
    margin-left: auto;
  }
  .browse:not(.extended) .compact-bar:not(.mobile) .browse-search {
    max-width: 330px;
  }
  .compact-bar:not(.mobile) :is(.sort-filter, .show-filter) :global(.library-select-field:not(:focus-within, :hover)) {
    background: transparent;
    border-color: transparent;
    box-shadow: none;
  }
  .library-modes {
    display: flex;
    background: var(--ui-muted);
    padding: 3px;
    border-radius: 9px;
    gap: 2px;
  }
  .library-modes button {
    flex: 1;
    padding: 0 12px;
    min-height: 34px;
    color: var(--ui-text-muted);
    font-weight: 500;
    border-radius: 6px;
  }
  .library-modes button[aria-pressed='true'] {
    background: color-mix(in srgb, var(--ui-text) 20%, var(--ui-muted));
    color: var(--ui-text);
    box-shadow: 0 1px 3px #0004;
  }
  .mobile .library-modes {
    flex: 1;
  }
  .mobile .library-modes button {
    min-height: 44px;
    font-size: 15px;
    padding-inline: 6px;
  }
  .dig-count {
    flex: 1;
    color: var(--ui-text-muted);
    padding-inline: 6px;
    font-size: 14px;
  }
  .browse .random-pick {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 0 11px;
    min-height: var(--field-height);
    border: 1px solid var(--ui-border);
    background: var(--ui-muted);
    color: var(--ui-text);
    border-radius: var(--ui-radius);
    font-weight: 500;
    white-space: nowrap;
  }
  .browse .random-pick:enabled:hover {
    background: color-mix(in srgb, var(--ui-text) 9%, var(--ui-muted));
  }
  .browse .random-pick:enabled:active {
    background: color-mix(in srgb, var(--ui-text) 17%, var(--ui-muted));
    filter: none;
  }
  .dig-layout {
    display: contents;
  }
  .dig-section {
    display: flex;
    align-items: center;
    width: 100%;
    padding: 17px 18px;
    gap: 10px;
    background: transparent;
    border: 0;
    color: var(--ui-text);
    font: 600 16px/1.3 var(--ui-font);
    cursor: pointer;
  }
  .dig-section.mood {
    border-top: 1px solid var(--ui-border);
  }
  .dig-section:hover {
    background: var(--ui-muted);
  }
  .dig-section:focus-visible {
    outline: 2px solid var(--ui-accent);
    outline-offset: -3px;
  }
  .dig-section[aria-expanded='false'] {
    color: var(--ui-text-muted);
  }
  .dig-section[aria-expanded='true'] {
    margin-bottom: 12px;
  }
  .sheet .dig-section {
    padding: 10px 16px;
    font-size: 15px;
  }
  .dig-dock {
    position: fixed;
    top: var(--filter-height);
    bottom: var(--botbar, 60px);
    left: 0;
    width: var(--dig-width);
    background: var(--ui-surface);
    border-right: 1px solid var(--ui-border);
    overflow: auto;
    overscroll-behavior: contain;
    z-index: 4;
    box-sizing: border-box;
  }
  .dig-dock.sheet {
    top: auto;
    width: auto;
    right: 0;
    max-height: max(64px, calc(100dvh - var(--filter-height) - var(--botbar, 68px) - 60px));
    border-radius: 18px 18px 0 0;
    border-top: 1px solid var(--ui-border);
  }
  @media (prefers-reduced-motion: no-preference) {
    .dig-dock:not(.sheet) {
      animation: slide-in 320ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    @keyframes slide-in {
      from {
        transform: translateX(-100%);
        opacity: 0.5;
      }
      to {
        transform: translateX(0);
        opacity: 1;
      }
    }
  }
</style>

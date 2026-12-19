<script lang="ts">
  import Notification from './notification.svelte'
  import { canGenerate, hasRemix, generatedCover, noteCoverScroll } from './sleeves.svelte'
  import { phone, mobileLibrary } from './mobile.svelte'
  import { wideQueue } from './queue-layout'
  import { keyboardScope } from './keyboard'
  import { onDestroy, onMount, untrack, tick } from 'svelte'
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
  import { expectScan, library, playDisplayed, setMode, type Mode, type Tile } from './library.svelte'
  import { session } from './api.svelte'
  import CatalogSearch from './CatalogSearch.svelte'
  import { providerName, providers } from './providers.svelte'
  import {
    catalogSearch,
    startCatalogSearch,
    captureCatalogSearch,
    restoreCatalogSearch,
  } from './catalog-search.svelte'
  import { player, collectionPlayback } from './player.svelte'
  import CollectionPlayback from './CollectionPlayback.svelte'
  import CoverFlow from './cover-flow.svelte'
  import './sleeve-finish.css'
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
    metadata,
    hasTraitReadings,
    traitReadings,
    warmColors,
    coverRevision,
  } from './discovery.svelte'
  import CollectionDetails from './CollectionDetails.svelte'
  import ManageLibrary from './manage-library.svelte'
  import TidyCard from './tidy-card.svelte'
  import { tidy } from './tidy.svelte'
  import Settings from './Settings.svelte'
  import { assistantAvailable, openAssistant } from './assistant.svelte'
  import { desktop } from './desktop.svelte'
  import { bg, importBackground, MATERIALS, randomBackground } from './background.svelte'

  let {
    tiles,
    onpick,
    activeId,
    hidden,
  }: { tiles: Tile[]; onpick: (t: Tile) => void; activeId?: string; hidden: boolean } = $props()

  // Cover wall from Figma Current: quiet chrome, square artwork, separate open and play controls.
  function savedNumber(key: string, fallback: number, min: number, max: number) {
    const value = Number(readPreference(key, String(fallback)))
    return Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback
  }
  let cols = $state(savedNumber('grid.cols', 6, 1, 10))
  const CAPTION_HEIGHT = 50
  let captions = $state(readPreference('grid.details', readPreference('grid.cols') ? '0' : '1') === '1')
  $effect(() => {
    writePreference('grid.details', captions ? '1' : '0')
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
      document.querySelector<HTMLButtonElement>('[aria-label="Choose toolbar mode"]')?.focus()
    toolbar.selecting = false
  }
  let sorting = $state(false)
  let searchButton = $state<HTMLButtonElement>()

  function showMode(mode: BarMode) {
    if (phone.current) {
      sorting = false
      dig.open = false
    }
    toolbar.mode = mode
    player.view = ''
    closeModes()
  }
  async function toggleSearch() {
    if (phoneSearch) {
      if (query) updateQuery('')
      mobileLibrary.searching = false
      await tick()
      searchButton?.focus({ preventScroll: true })
    } else {
      showMode('library')
      mobileLibrary.searching = true
      await tick()
      searchInput.focus({ preventScroll: true })
    }
  }
  function toggleSort() {
    const next = !sorting
    showMode('library')
    sorting = next
  }
  function toggleDig() {
    if (!phone.current) {
      dig.open = !dig.open
      toolbar.mode = 'library'
      toolbar.selecting = false
      return
    }
    const next = !dig.open
    showMode('library')
    dig.open = next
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
    if (phone.current && toolbar.selecting && event.target instanceof Element && !event.target.closest('.bar-modes')) {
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
  let query = $state('')
  let searchInput: HTMLInputElement
  let searchKind = $state('all')
  const searching = $derived(!!query.trim())
  let extended = $state(false)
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
  const searchAccount = $derived(JSON.stringify([session.base, session.username]))
  const catalogRevision = $derived(library.revision)
  $effect(() => {
    const term = query.trim().slice(0, 500),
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
  const DEFAULT_SORT = 'artist'
  const nextDirection = { ascending: 'descending', descending: 'random', random: 'ascending' } as const
  let sort = $state(DEFAULT_SORT)
  let sortDirection = $state<keyof typeof nextDirection>('ascending')
  let sortRevision = $state(0)
  let randomSeed = $state(0)
  const activeSort = $derived(sortDirection === 'random' ? 'random' : sort)
  const sortLabel = $derived(`Sort order: ${sortDirection}. Switch to ${nextDirection[sortDirection]}`)
  let showFilter = $state('all')
  let collectionMode = $derived<string>(library.mode)
  const collectionOptions = [
    { value: 'albums', label: 'Albums' },
    { value: 'playlists', label: 'Playlists' },
  ]
  function chooseCollection() {
    showFilter = 'all'
    changeMode(collectionMode === 'albums' ? 'albums' : 'playlists')
  }
  const sourceOptions = $derived([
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
  const searchLabel = $derived(
    library.source === 'all' || !selectedSource ? 'Search all music' : `Search ${selectedSource.label}`,
  )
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
  const activeFilters = $derived(Number(!!library.artistFilter) + Number(showFilter !== 'all') + Number(digActive()))
  function discover() {
    const candidates = shown.filter((t) => t.id !== discoveryId)
    if (!candidates.length) return
    const tile = candidates[Math.floor(Math.random() * candidates.length)]
    discoveryId = tile.id
    const index = shown.findIndex((t) => t.id === tile.id)
    if (browseLayout === 'flow') {
      coverFlow?.reveal(tile.id)
      return
    }
    scroller?.scrollTo({ top: Math.floor(index / effectiveCols) * rowStep, behavior: 'instant' })
  }
  let filterHeight = $state(110)
  $effect(() => {
    const mode = library.mode
    untrack(() => {
      if (mode === 'playlists' && sort === 'recent') sort = 'library'
    })
  })
  const modeLabels: Record<Mode, string> = { albums: 'Albums', playlists: 'Playlists' }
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
    if (!covered && dig.open && !player.view && !player.visOpen) {
      document.querySelector<HTMLInputElement>('.dig-panel .library-select-field input')?.focus({ preventScroll: true })
    }
  }
  $effect(() => {
    if (!library.details) {
      tagId = ''
      mobileLibrary.returnToSong = false
    }
  })
  const genres = $derived([...new Set(sourceTiles.flatMap((tile) => metadata(tile).genres))].sort(collator.compare))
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
  const view = createBrowseView(() => ({
    artistAlbums: library.artistAlbums,
    tiles,
    source: library.source,
    query,
    artist: library.artistFilter,
    show: showFilter,
    favoritesOnly,
    coversOnly,
    sort: activeSort,
    direction: sortDirection === 'descending' ? -1 : 1,
    randomSeed,
    colorOrder,
    digActive: digActive(),
    metadata,
    score: digScore,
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
      dig.moodOn,
      dig.mood,
      dig.energy,
      dig.familiarity,
      dig.acoustic,
      dig.vocal,
    ]),
  }))
  const shown = $derived(view.collections)
  onMount(() =>
    registerWallRest(() => !extended && !query.trim() && !library.details && (!scroller || scroller.scrollTop === 0)),
  )
  let searchResults = $state.raw<BrowseItem[]>([])
  onMount(() => registerBrowseSource(() => (extended ? searchResults : view.collections)))
  onMount(followJobs)
  function filterChanged() {
    cancelReveal()
    previousBrowse = undefined
    revealMessage = ''
    scrollTop = 0
    library.details = undefined
    player.view = ''
    scroller?.scrollTo({ top: 0 })
  }
  function changeMode(mode: Mode) {
    library.artistFilter = ''
    favoritesOnly = false
    filterChanged()
    void setMode(mode)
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
    resetDig()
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
  const MIN_TILE_WIDTH = 140
  const preferredCols = $derived(docked ? Math.round(cols * Math.min(1, viewportWidth / windowWidth)) : cols)
  const effectiveCols = $derived(Math.max(1, Math.min(preferredCols, Math.floor(viewportWidth / MIN_TILE_WIDTH))))
  const captionHeight = $derived(captions ? CAPTION_HEIGHT : 0)
  const rowStep = $derived(
    Math.max(1, (viewportWidth - pixelGap * (effectiveCols + 1)) / effectiveCols + pixelGap + captionHeight),
  )
  const totalRows = $derived(Math.ceil(shown.length / effectiveCols))
  // a bounded window of rows is mounted: a couple of viewports each side so a fling lands on mounted rows, while
  // only the normal pool warms beyond it. Mounting more makes every scroll step and warmed update dearer
  const BUFFER_VIEWPORTS = 2
  const bufferRows = $derived(Math.ceil((BUFFER_VIEWPORTS * viewportHeight) / rowStep))
  const firstRow = $derived(
    Math.max(0, Math.min(totalRows, Math.floor((scrollTop - filterHeight - pixelGap) / rowStep) - bufferRows)),
  )
  const lastRow = $derived(
    Math.min(totalRows, Math.ceil((scrollTop + viewportHeight - filterHeight) / rowStep) + bufferRows),
  )
  const visibleTiles = $derived(shown.slice(firstRow * effectiveCols, lastRow * effectiveCols))
  // Covers near the viewport load at once; the rest get their src only once warmed into the cache,
  // nearest to the current scroll position first, so a fling meets loaded images instead of a queue.
  const NEAR_VIEWPORTS = 1
  const WARM_PARALLEL = 6
  const limited = window.desktop?.limitCoverWarming
  const warmLimit = limited ? 1 : WARM_PARALLEL
  const warmingPaused = $derived(limited && player.audioWaiting)
  const centerRow = $derived((scrollTop - filterHeight + viewportHeight / 2) / rowStep)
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
    const grid = browseLayout === 'grid' && !(limited && extended)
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
      if (browseLayout === 'flow' && coverFlow?.reveal(id)) return
      scroller.scrollTo({
        top: Math.max(
          0,
          filterHeight + pixelGap + Math.floor(index / effectiveCols) * rowStep + rowStep / 2 - viewportHeight / 2,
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
    if (searching || !shown.some((tile) => tile.id === activeId)) {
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
    const index = shown.findIndex((tile) => tile.id === wantedAlbum)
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
      !extended && browseLayout === 'grid'
        ? { columns: effectiveCols, step: rowStep, inset: filterHeight, gap: pixelGap, captionHeight }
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
      dig.open ||
      toolbar.selecting ||
      toolbar.mode !== 'library' ||
      controlsFocused ||
      !!rightView ||
      overBrowse ||
      scrollRevealed ||
      (!touch && pointerObserved && nearTop) ||
      (!hidden && !player.topHidden && (touch || nearTop)),
  )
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
      // Moving onto an exposed transport must not summon the menu over it.
      const overPlay = e.target instanceof Element && e.target.closest('.tile-play')
      const near = !overPlay && e.clientY <= (barShown ? filterHeight + 28 : 48)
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
    <div class="compact-bar" class:mobile={phone.current} class:phoneSearch class:sorting class:filtering={filtersOpen}>
      {#if phone.current && !extended}
        <button
          class="icon-button"
          bind:this={searchButton}
          aria-label={phoneSearch ? 'Close search' : 'Search music'}
          aria-expanded={phoneSearch}
          onclick={toggleSearch}
        >
          <Icon name={phoneSearch ? 'close' : 'search'} />
        </button>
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
          <button
            class="icon-button"
            aria-label="Filter options"
            aria-expanded={filtersOpen}
            class:selected={filtersOpen}
            class:source-active={showFilter !== 'all' ||
              !!library.artistFilter ||
              library.source !== 'all' ||
              digActive()}
            onclick={() => showMode(filtersOpen ? 'library' : 'filters')}
          >
            <Icon name="filter" />
          </button>
        {/if}
      {:else if !extended}
        <button
          class="dig-trigger"
          disabled={searching}
          title={searching ? 'Clear search to use Dig' : undefined}
          aria-label="Dig into your music"
          aria-expanded={dig.open}
          aria-controls="dig-controls"
          class:selected={dig.open || digActive()}
          onclick={toggleDig}
        >
          <Icon name="dig" /><span>Dig{digActive() ? ` · ${shown.length}` : ''}</span>
        </button>
      {/if}
      <label class="browse-search">
        <Icon name="search" /><input
          type="search"
          aria-label="Search library"
          placeholder={phone.current
            ? 'Search music'
            : extended
              ? searchLabel
              : library.mode === 'albums'
                ? 'Filter albums'
                : 'Filter playlists'}
          maxlength="500"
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
                { value: 'playlist', label: 'Playlists' },
              ]}
            />
          </div>
        {:else}
          {#if phone.current && (sorting || filtersOpen)}<div class="line-break"></div>{/if}
          <div class="show-filter">
            <LibrarySelect
              {covered}
              label="Show music"
              bind:value={showFilter}
              onchange={filterChanged}
              options={[
                { value: 'all', label: 'All music' },
                { value: 'favorites', label: 'Favorites' },
                { value: 'mood', label: 'Tagged for Dig' },
                ...genres.map((genre) => ({ value: `genre:${genre}`, label: genre })),
              ]}
            />
          </div>
          <div class="collection-filter">
            <LibrarySelect
              {covered}
              label="Collection type"
              bind:value={collectionMode}
              onchange={chooseCollection}
              options={collectionOptions}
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
        {#if browseLayout === 'grid'}<label class="inline-size">
            <Icon name="display" /><Slider
              type="single"
              min={1}
              max={10}
              step={1}
              value={11 - cols}
              onValueChange={resizeGrid}
              aria-label="Grid size"
            />
          </label>{/if}
        <div class="bar-modes" class:expanded={toolbar.selecting}>
          <button
            class="icon-button"
            aria-label="Choose toolbar mode"
            aria-expanded={toolbar.selecting}
            aria-controls="toolbar-mode-options"
            class:source-active={library.source !== 'all'}
            title={library.source === 'all' ? 'Display options' : `Source · ${selectedSource?.label}`}
            onclick={() => (toolbar.selecting = !toolbar.selecting)}
          >
            <Icon name={phone.current ? 'more' : 'filter'} />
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
              <button aria-label="Dig into your music" aria-expanded={dig.open} onclick={toggleDig}>
                <Icon name="dig" /> Dig{digActive() ? ` · ${shown.length}` : ''}
              </button>
              {#if assistantAvailable()}<button aria-label="Ask for music" onclick={askForMusic}>
                  <Icon name="assistant" /> Ask for music
                </button>{/if}
            {/if}
            {#each [['library', 'Library'], ['filters', 'Filters'], ['layout', 'Layout'], ['look', 'Background'], ['theme', 'Theme']] as [mode, label] (mode)}
              <button
                aria-label={label === 'Filters' ? 'Library filters' : label}
                aria-pressed={toolbar.mode === mode}
                onclick={() => showMode(mode as BarMode)}
              >
                {label}
              </button>
            {/each}
            {#if phone.current}
              <button aria-label="Settings" aria-pressed={player.view === 'settings'} onclick={() => open('settings')}>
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
            aria-label="Settings"
            aria-pressed={player.view === 'settings'}
            title="Settings"
            onclick={() => open('settings')}
          >
            <Icon name="settings" />
          </button>
        {/if}
      {/if}
    </div>
    {#if searching && !extended}
      <div class="matches">
        <strong>
          {shown.length}{' '}{library.mode === 'albums'
            ? shown.length === 1
              ? 'album'
              : 'albums'
            : shown.length === 1
              ? 'playlist'
              : 'playlists'} matching
        </strong>
        <span role="status">
          {otherMatches
            ? `Also ${otherMatches}`
            : catalogSearch.loading || catalogSearch.providerLoading
              ? 'Searching…'
              : ''}
        </span>
        <button onclick={extendSearch} aria-label={searchLabel} aria-keyshortcuts="Enter">
          {searchLabel} <kbd aria-hidden="true">↵</kbd>
        </button>
      </div>
    {/if}
    {#if dig.open && !searching}<DigPanel
        matches={shown.length}
        total={sourceTiles.length}
        {tagged}
        {estimated}
        onrandom={discover}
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
      </DigPanel>{/if}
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
            {#if sourceOptions.length > 2}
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
            <span class="library-count">{`${shown.length} of ${sourceTiles.length} ${library.mode}`}</span>
          </div>
        {:else if toolbar.mode === 'layout'}
          <div class="controls">
            <div class="group" aria-label="Library view">
              <button aria-pressed={browseLayout === 'grid'} onclick={() => void changeLayout('grid')}>
                Grid
              </button><button aria-pressed={browseLayout === 'flow'} onclick={() => void changeLayout('flow')}>
                Cover Flow
              </button>
            </div>
            {#if browseLayout === 'grid'}
              <Button variant="outline" size="sm" aria-pressed={captions} onclick={() => (captions = !captions)}>
                {library.mode === 'albums' ? 'Album details' : 'Playlist details'}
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

{#snippet caption(t: Tile)}
  <span class="tile-info">
    <span class="tile-title">
      {t.title}<small>{t.sub}{t.source === 'local' ? '' : ` · ${providerName(t.source)}`}</small>
    </span>
  </span>
{/snippet}

{#snippet collectionCard(t: Tile, index = -1)}
  {@const cover = t.kind !== 'artist' && hasRemix(t.id) ? '' : t.cover}
  {@const generate = !cover && t.kind !== 'artist' && canGenerate()}
  {@const playback = collectionPlayback(t)}
  <div
    class="tile-wrap"
    class:playlist={t.kind === 'playlist'}
    class:coverless={!cover && !generate}
    class:discovered={t.id === discoveryId}
    class:current={playback.current}
    class:listening={playback.listening}
  >
    <button
      class="tile"
      title="{t.title} — {t.sub}"
      class:glossy-sleeve={gloss && !!cover && !extended}
      class:active={playback.listening}
      data-collection-id={t.id}
      onclick={() => {
        cancelReveal()
        library.details = t
        player.queueOpen = false
        player.view = ''
      }}
      aria-label="Open {t.title} — {t.sub}"
      aria-current={playback.current ? 'true' : undefined}
    >
      {#if extended}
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
    <div class="tile-play">
      <CollectionPlayback
        collection={t}
        compact
        ononly={phone.current ? undefined : () => onpick(t)}
        onplay={() => {
          if (!t.available) library.details = t
          else pick(t)
        }}
      />
    </div>
    {#if !extended}{@render caption(t)}{/if}
  </div>
{/snippet}

<!-- an image dropped anywhere becomes the custom background -->
<svelte:window
  onpointerdown={dismissModes}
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
    else if (phone.current && toolbar.selecting) closeModes()
    else if (phone.current && sorting) sorting = false
    else if (dig.open) {
      dig.open = false
      document
        .querySelector<HTMLButtonElement>(phone.current ? '.bar-modes > button' : '[aria-label="Dig into your music"]')
        ?.focus()
    } else if (toolbar.mode !== 'library') {
      backToSelector()
      document.querySelector<HTMLButtonElement>('[aria-label="Choose toolbar mode"]')?.focus()
    } else return
    e.preventDefault()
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

<!-- the material sits on the cards' layer so it scrolls and drifts with them, or on the fixed viewport behind them -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="scroll"
  class:extended
  inert={covered}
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
  {#if extended}
    <CatalogSearch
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
  {:else if searching && !shown.length && !library.loading}
    <div class="no-filter-results" style:padding-top="{filterHeight}px">
      <p role="status">No {library.mode === 'albums' ? 'albums' : 'playlists'} match in this view.</p>
      <button
        onclick={() => {
          updateQuery('')
          searchInput.focus({ preventScroll: true })
        }}
      >
        Clear filter
      </button>
    </div>
  {:else if browseLayout === 'flow'}
    <CoverFlow
      {gloss}
      bind:this={coverFlow}
      tiles={shown}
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
      class:captions
      style:--caption-height="{CAPTION_HEIGHT}px"
      class:m-vinyl={bg.scroll && bg.material === 'vinyl'}
      class:m-grille={bg.scroll && bg.material === 'grille'}
      class:m-fabric={bg.scroll && bg.material === 'fabric'}
      class:m-custom={bg.scroll && (bg.material === 'custom' || bg.material === 'noise')}
      style:--cols={effectiveCols}
      style:--gap="{pixelGap}px"
      style:padding-top="{filterHeight + pixelGap + firstRow * rowStep}px"
      style:padding-bottom="calc(var(--botbar, 60px) + {pixelGap + (totalRows - lastRow) * rowStep}px)"
      style:transform="translate3d({drift.current.x * -8}px, {drift.current.y * -6}px, 0)"
    >
      {#each visibleTiles as t, i (t.id)}
        {@render collectionCard(t, firstRow * effectiveCols + i)}
      {/each}
    </div>
  {/if}
</div>

{#if !searching && !shown.length && !library.loading && !library.artistLoading}
  <div class="empty-library" class:dig-empty={dig.open} style:--filter-height="{filterHeight}px" inert={covered}>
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
              : library.scan.scanning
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
      {#if digActive()}<p>Try another mood or tag an album to refine your matches.</p>
        {#if !dig.open}<button onclick={() => (dig.open = true)}>Open Dig</button>{/if}<button onclick={resetDig}>
          Clear Dig
        </button>{:else if !library.scan.scanning}<button onclick={resetFilters}>Reset filters</button>{/if}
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
{#if library.scan.scanning || library.scan.pending}
  <Notification
    covered={activityCovered}
    state="running"
    title={library.scan.scanning ? 'Indexing music' : 'Starting library scan…'}
    summary={library.scan.scanning ? library.scan.count.toLocaleString() + ' songs indexed.' : undefined}
  />
{/if}
<JobsStatus covered={activityCovered || player.view === 'settings'} />
{#if library.loading || (library.artistLoading && !library.artistAlbums)}
  <Notification {covered} state="running" title="Loading music…" />
{/if}
{#if currentDetails}{#key currentDetails.id}<CollectionDetails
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
    onclose={() => {
      if (player.view === 'settings') player.view = ''
    }}
    onmanage={() => {
      settingsTab = 'library'
      player.view = 'songs'
    }}
  />{/if}
{#if player.view === 'songs'}<ManageLibrary onclose={() => (player.view = '')} />{/if}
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

  .dig-trigger {
    display: flex;
    gap: 5px;
    align-items: center;
    min-height: 34px;
    padding: 5px 9px;
    white-space: nowrap;
  }
  .dig-trigger.selected {
    background: var(--ui-muted);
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
  .inline-size {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 0 0 140px;
  }
  .inline-size :global(svg) {
    width: 16px;
    height: 16px;
  }
  .inline-size :global([data-slot='slider']) {
    width: 100%;
    min-width: 70px;
  }
  .bar-modes {
    position: relative;
  }
  .mode-options {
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
  .discovered {
    outline: 2px solid var(--ui-text);
    outline-offset: 3px;
  }
  .no-filter-results {
    display: grid;
    justify-items: center;
    gap: 8px;
    margin: 24px auto;
    font: 14px/1.5 var(--ui-font);
    color: var(--ui-text);
  }
  .no-filter-results p {
    margin: 0;
    padding: 8px 12px;
    border-radius: var(--ui-radius);
    background: var(--ui-surface);
  }
  .no-filter-results button {
    cursor: pointer;
    min-height: 44px;
    padding: 8px 14px;
    background: var(--ui-accent);
    color: #111;
    border: 0;
    border-radius: var(--ui-radius);
    font: inherit;
  }
  .empty-library {
    position: fixed;
    inset: 35% calc(10% + var(--sidebar, 0px)) auto 10%;
    text-align: center;
    color: var(--ui-text);
    font: 16px/1.5 var(--ui-font);
  }
  .empty-library.dig-empty {
    inset: var(--filter-height) var(--sidebar, 0px) var(--botbar, 60px) 0;
    overflow: auto;
    padding: 8px 12px;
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
  @media (max-width: 1460px) {
    .docked .inline-size {
      display: none;
    }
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
    .inline-size {
      display: none;
    }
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
    .icon-button,
    .dig-trigger {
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
    .matches span {
      margin: 0;
    }
    .browse .matches button {
      grid-column: 2;
      grid-row: 1 / 3;
      min-height: 44px;
    }

    .dig-trigger {
      justify-content: center;
    }
    .dig-trigger span {
      display: none;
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
  .mobile:not(.phoneSearch) .library-controls {
    display: contents;
  }
  .mobile:not(.phoneSearch) .collection-filter {
    order: -1;
    flex: 1;
  }
  .mobile:not(.phoneSearch) .collection-filter :global(.library-select-field) {
    background: transparent;
    border-color: transparent;
    box-shadow: none;
  }
  .mobile:not(.phoneSearch) .collection-filter :global(input) {
    font-size: 18px;
    font-weight: 700;
    padding-left: 4px;
  }
  .mobile .line-break {
    order: 1;
    flex-basis: 100%;
    height: 4px;
  }
  .mobile .show-filter,
  .mobile .sort-filter,
  .mobile .sort-direction {
    order: 2;
  }
  .mobile:not(.sorting) .sort-filter,
  .mobile:not(.sorting) .sort-direction,
  .mobile:not(.filtering) .show-filter,
  .mobile:not(.phoneSearch) .browse-search,
  .mobile.phoneSearch .bar-modes,
  .mobile.phoneSearch .library-controls:has(.show-filter),
  .mobile .inline-size {
    display: none;
  }
  .mobile.phoneSearch .browse-search {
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
</style>

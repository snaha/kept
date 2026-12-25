---
name: Music
description: Square album artwork with quiet controls for browsing, discovery, and playback.
colors:
  ui-surface: "#18181b"
  ui-muted: "#27272a"
  ui-border: "#ffffff26"
  ui-text: "#fafafa"
  ui-accent: "#e4e4e7"
  ui-text-muted: "color-mix(in srgb, var(--ui-text) 72%, var(--ui-surface))"
  classic-surface: "#111"
  classic-muted: "#222"
  classic-border: "#ffffff40"
  classic-accent: "#eee"
  neon-surface: "#151427"
  neon-muted: "#292442"
  neon-border: "#a78bfa55"
  neon-accent: "#c4b5fd"
  coss-surface: "#161616"
  coss-muted: "#202020"
  coss-border: "#ffffff0f"
  coss-text: "#f5f5f5"
  playback-bar: "#0d0d0d"
  playback-text: "#fff"
  playback-muted: "#b6b6b6"
  playback-line: "#ffffff24"
  artwork-fallback: "#191919"
typography:
  title:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.4
  settings-title:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: "18px"
    fontWeight: 650
    lineHeight: "24px"
    letterSpacing: "-.02em"
  section:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: "16px"
    fontWeight: 600
    letterSpacing: "-.015em"
  body:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: "14px"
    lineHeight: 1.4
  settings-body:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: "14px"
    lineHeight: "20px"
  label:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: "12px"
    lineHeight: 1.4
  caption:
    fontFamily: '"Avenir Next", "Segoe UI", system-ui, sans-serif'
    fontSize: "11px"
  coss-body:
    fontFamily: '"Inter Variable", ui-sans-serif, system-ui, sans-serif'
    fontSize: "14px"
    lineHeight: "20px"
rounded:
  artwork: "2px"
  classic: "3px"
  compact-control: "4px"
  compact-play: "5px"
  studio: "6px"
  coss: "8px"
  neon: "16px"
  slider-track: "99px"
spacing:
  compact: "6px"
  control-gap: "8px"
  row-gap: "12px"
  panel-gap: "16px"
  section-gap: "24px"
  album-columns: "48px"
components:
  button-primary:
    backgroundColor: "{colors.ui-accent}"
    textColor: "{colors.classic-surface}"
    rounded: "{rounded.studio}"
    padding: "8px 14px"
    height: "36px"
  button-outline:
    backgroundColor: "{colors.ui-surface}"
    textColor: "{colors.ui-text}"
    rounded: "{rounded.studio}"
    padding: "8px 14px"
    height: "36px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ui-text}"
    rounded: "{rounded.studio}"
    padding: "8px 14px"
    height: "36px"
  library-search:
    backgroundColor: "{colors.ui-muted}"
    textColor: "{colors.ui-text}"
    rounded: "{rounded.compact-control}"
    typography: "{typography.label}"
    padding: "0 9px"
  preset-chip:
    backgroundColor: "{colors.ui-muted}"
    textColor: "{colors.ui-text}"
    rounded: "{rounded.compact-control}"
    padding: "6px 9px"
    height: "32px"
  preset-chip-selected:
    backgroundColor: "{colors.ui-text}"
    textColor: "{colors.ui-surface}"
    rounded: "{rounded.compact-control}"
    padding: "6px 9px"
    height: "32px"
  artwork-card:
    backgroundColor: "{colors.artwork-fallback}"
    rounded: "{rounded.artwork}"
  compact-play:
    backgroundColor: "#101010e6"
    textColor: "{colors.playback-text}"
    rounded: "{rounded.compact-play}"
    size: "36px"
  settings-tab:
    backgroundColor: "transparent"
    textColor: "{colors.ui-text-muted}"
    typography: "{typography.settings-body}"
    rounded: "{rounded.studio}"
    padding: "0 10px"
    height: "34px"
---

# Design System: Music

## Overview

**Creative North Star: "Artwork leads"**

The approved direction is the Music Figma file's [Current page](https://www.figma.com/design/OfsKpzlMZkLzzoHMWA4FHg/Music?node-id=52-871): square cover artwork, a restrained charcoal ground, compact neutral controls, and direct playback. “Artwork leads” repeats the supplied direction; it is not a newly invented brand metaphor. Descriptive token names and the named rules below are documentation labels inferred from the implemented system.

This records the Svelte interface shared by web and Electron after the five scored implementation fixes received a ship disposition. Ground truth is `frontend/src/components.css`, `app.css`, `coss.css`, `Grid.svelte`, `album-view.svelte`, `CollectionDetails.svelte`, `CollectionPlayback.svelte`, `Queue.svelte`, `Bar.svelte`, `DigPanel.svelte`, and the Settings implementation. Preserve the sectioned Settings structure. Studio is the fresh-install component preset; saved Classic, Neon, Coss, materials, density, and motion preferences remain supported.

Album detail follows the Music Figma album frame on its own `album-view.svelte` shell: the top row over the list column, the full-height cover beside it, stacked on phone with a compact (96px) cover so controls remain near the top; scrolled, the heading goes and the title moves into the row while rows fade under it (Figma 109:21480). The desktop playback bar opens the playing album or source playlist and follows playback. A track with no linked collection leaves the last view in place until the next linked track. The bar body stays inactive for unlinked tracks. Opening a collection from the library, opening its menu, focusing track search, changing its cover or reviewing a track keeps that selection in place. The bottom-right queue key toggles Playing next and History and shows X while open. The two tabs remember their scroll positions and playback options remain in the header overflow menu anchored below its measured trigger. Share closes the expanded player before opening its drawer.

Evidence is the source. No approved comp or comp-diff exists; this is an implementation record, not a pixel-match certification or a product requirements document (see `PRODUCT.md`). Physical touch, 60 fps performance, physical audio output, delayed history-write execution, history timing under load, queue mutation, live-provider behavior, and native Mac rendering remain untested. The ship disposition covers the five scored fixes, not a complete surface certification.

**Key Characteristics:**

- Square album artwork dominates the viewport.
- Neutral chrome gives feedback through focused, hovered, selected, pending, and confirmed playback states.
- Album detail and the expanded player adapt their ground to artwork while the playback bar stays neutral.
- Background work preserves the user's wall order, view, scroll position, and queue.
- Discovery states its manual-tag and listening-history data sources.

## Colors

The control palette is charcoal with near-white text and a neutral accent; artwork supplies the dominant color.

### Primary

- **Control accent** (`ui-accent`): primary button fill, focus outlines, active sliders, and selected controls. Read the value from frontmatter; the active preset supplies the live CSS variable.
- **Neon accent** (`neon-accent`): the existing user-selected lavender preset. It is an optional control treatment, not the default wall identity.

### Neutral

- **Control surface / muted surface** (`ui-surface`, `ui-muted`): toolbar, popovers, Settings, fields, and hover/pressed fills.
- **Control foreground / muted foreground** (`ui-text`, `ui-text-muted`): primary text and readable subordinate text. The muted foreground is the source's live color mix, including placeholders at full opacity.
- **Control edge** (`ui-border`): thin field edges, section boundaries, and scrollbar treatment.
- **Classic, Neon, Coss neutrals**: the prefixed tokens record actual preset overrides. Classic changes the shared radius to `classic`; Neon to `neon`; Coss to `coss` and the alternate font stack. Coss text and accent share `coss-text`. The later shared muted-foreground declaration wins over Coss's earlier muted-text declaration.
- **Playback neutrals** (`playback-*`): the fixed slim player has its own neutral foreground, metadata, and progress edge, independent of an album's colors.
- **Artwork fallback** (`artwork-fallback`): the tile base while cover content is absent.

**The Artwork Ground Rule.** Keep the library control layer neutral; derive album-detail color from its artwork rather than treating fixture colors as brand colors.

Album detail and the expanded player share the artwork palette, sampled asynchronously with a fallback immediately available. The dominant region is tinted toward light or dark according to luminance; separate text, muted text, accent, and line colors follow that choice. Keep these generated `--play-*` roles together. The Dig map's muted purple, ochre, and teal gradients encode its spatial mood/energy axes; they are local to that component. Sidecar tonal ramps are synthesized preview aids and are not additional implementation tokens.

## Typography

**Body / control font:** Avenir Next, Segoe UI, system-ui, sans-serif through the shared UI font. **Coss font:** Inter Variable, ui-sans-serif, system-ui, sans-serif. **Root fallback:** system-ui, sans-serif. No separate display or mono identity is established.

Text remains compact so artwork carries the composition. The frontmatter captures roles used by the components; it does not introduce a new display hierarchy.

- **Title:** album header; narrows to (18px) on phone.
- **Settings title:** modal heading with its distinct weight and tighter tracking.
- **Section:** the name of the open Settings section. Group headings inside it are (13px / 600).
- **Body / Settings body:** track content and modal content.
- **Label:** compact toolbar, playback bar, and tile information. Dig uses (12px / 1.5).
- **Caption:** subordinate metadata; tile artist text drops to (10px) on phone. Settings help text uses (13px / 20px) and a (68ch) maximum; Dig explanation uses a (65ch) maximum.

**The Legible Control Rule.** Use the active theme's muted foreground for secondary control text and the library Search placeholder at opacity 1; a quiet control still needs visible text.

## Layout

The wall is a fixed scrolling viewport with square, cropped cover images. Default density is six columns; saved column preferences win. Effective columns are capped by available width at roughly (140px) per column, giving two columns at the captured (390px) phone width. Gaps scale from the saved density value against viewport width; do not replace this with a fixed desktop gap. Virtualized rows retain spacer geometry and keyed tile identity.

Playlist covers retain a centered title label without hover. The toolbar and playback bar span the library. Their controls share a 1080px maximum width and center within the library area beside the queue. The compact toolbar has a (48px) minimum desktop height. At (1100px) and below grid sizing moves into Layout. At (900px) and below the filters and sort direction share a second row with larger controls. The toolbar slides away in 280ms. The first row reserves the toolbar height and one regular gap so both play actions stay reachable and revealing controls preserves scroll position. New profiles get a 50px caption area beneath each album. Layout → Album details toggles it. Existing grid preferences start in artwork-only mode. Extended search centers its toolbar and results in a 960px column. Its 44px controls use inset focus styling and its cover gap stays at 12px regardless of wall density. Search results and expanded panels retain space for their controls. Hover, keyboard focus, open menus and Dig keep it available. Clicking a dropdown label opens its options immediately and leaves the input ready to filter.

Album detail follows the Music Figma file's ALBUM, PLAYLIST & ARTIST PAGES album frame: equal desktop columns with the track list on the left and the full-height cover on the right. The list column owns a stacked header — bordered back button and overflow menu row, (30px/36px) title, artist left with genre • year right — then the actions row (primary Play pill, Favorites and a working shuffle toggle, right-aligned (288px) album search), compact single-line track rows with a direct Add to queue action, and an "N songs • M min" count. The cover keeps object-fit contain at `min(100%, calc(100dvh - var(--botbar, 60px) - 64px))`, centered in its column, and independently scrollable. Opening an editor shrinks the cover to at most 128px (64px on phone). The expanded player (Queue/Recently played) keeps the shared artwork view above the playback bar: header spanning both columns, artwork left, (60px) two-line rows. At (700px) and below both stack with one scrolling body; album artwork is compact (96px), while queue artwork stays large; album search gets its own full-width row. Track paging updates the existing surface.

The playback bar is (80px) high on desktop and (68px) on phone. Desktop transport is centered; cover and metadata occupy the left, output/volume/menu the right. Between (701px) and (1100px), the hidden provider must leave volume aligned right, clear of transport. Phone uses inline transport, hides previous and the volume slider, and retains mute/menu controls. Safe-area bottom padding is supported.

Settings is centered, bounded to (860px) width and (720px) height, with viewport margins. Its section list is a (176px) side column; at (720px) and below it becomes a tab row above the settings and the outer margins shrink. The list and section name remain fixed; one body scrolls with a stable scrollbar gutter. Choosing a section explicitly resets that body's scroll to the top.

**The Stable Wall Rule.** Background refresh replaces tiles in place and appends new matches; only explicit filtering, sorting, or density actions may change the user's browsing arrangement. Apply warmed cover-color order through the explicit Apply action.

## Elevation & Depth

The interface combines tonal layers and small ambient shadows. Album covers have a low shadow at rest; hover and focus are shown by the cover's edge, information and transport, not by more depth. Floating menus and Settings use depth to separate them from the wall. The default ground is restrained noise; existing Vinyl, Grille, Fabric, Custom, and Viz materials remain selectable. Their physical effects are optional appearance choices, not requirements for new controls.

- **Cover rest:** (`0 3px 6px #0004`).
- **Menus:** (`0 10px 28px #0006`), shared as `--menu-shadow`.
- **Settings modal:** (`0 24px 72px #0009`) with a dark translucent backdrop.

**The State Depth Rule.** Keep strong separation on floating surfaces and direct interaction states; do not add decorative elevation to every toolbar control.

## Shapes

Artwork stays square with the `artwork` corner token. Compact toolbar and album actions use the small `compact-control` radius; tile transport uses `compact-play`. Shared primitives inherit their preset radius; Settings uses that live radius plus (4px), and its frame clips to the same shape. Slider tracks are pill shaped and thumbs circular. Borders remain thin; the three-pixel white playing outline is a state indicator, not a generic card border.

## Components

### Buttons

Neutral controls with immediate state feedback. Shared primary buttons fill with the theme accent and dark text; outline buttons use the theme surface and edge; ghost buttons start transparent. Defaults use the frontmatter padding and minimum height, while small variants use (5px 10px) and a (30px) minimum. Hover brightens shared buttons; disabled controls dim and stop accepting input. Keyboard focus is a visible (2px) outline. Coss retains its existing inset edge and distinct hover/active treatments. Phone/coarse-pointer variants use the component's larger targets, typically (44px).

### Inputs / Fields

One visible field boundary per search. Library Search has a wrapper border/background, an unbordered transparent inner input, readable placeholder, and a wrapper focus outline. Searchable dropdowns use the same theme roles, a scrollable floating menu, highlighted rows, and selected text treatment. Album search is a quiet underline on the artwork-derived ground. Preserve keyboard searching, selection, and dismissal.

### Chips

Dig preset chips use muted fill at rest and inverted foreground/surface when selected. They scroll horizontally and retain their explicit pressed state. Random pick and Reset communicate disabled state when no action is available.

### Cards / Containers

The cover button opens album detail. A separate upper-right transport button controls playback; its click must never open the queue. Hover or keyboard focus reveals metadata and transport; the current origin retains transport for Resume, and touch layouts expose transport directly. Cover images crop to the square without inventing metadata.

**The Confirmed Playback Rule.** Show the thick white outline and listening bars only for confirmed playing at that origin. Paused current items offer Resume; pending items show a distinct cancellable loading control. Hover/focus replaces listening bars with Pause.

### Navigation

The compact toolbar supplies search, Dig, collection/music filters, sort direction, grid size, display modes, and Settings. Cmd/Ctrl+K and `/` consistently target visible library Search, closing album detail first. Settings opens on Library and has five sections by task: Library, Online (everything that can send something to a service), Appearance, Activity and About. They are a side list on wide windows and a tab row on phones, with roving tab focus and arrow/Home/End navigation. ESC, the close button, and backdrop dismissal return focus to a connected prior control.

Typing filters the current wall. Enter or Search all music shows grouped results with scrollable cover previews and a result type selector. Closing extended search keeps the query. Clearing it restores the original wall.

### Album detail

Artwork-derived color on the album layout: bordered back button and overflow-menu row, (30px) title with artist and genre • year, a Play pill, Favorites and a working shuffle toggle plus right-aligned album search, then single-line (48px) rows — number or playing indicator, title, duration, and a direct Add to queue button. The count line reports songs and minutes; Favorites retains local overrides. Shuffle uses the player’s actual order; repeat is omitted until the player supports it. Partial loading, inaccessible collections, source recovery, and no-match states remain explicit. Album preferences & Dig tags stay in the overflow menu and appear under the cover.

### Playing next / History

The 360px queue docks beside the library and transport at widths of 1000px and above. On smaller screens it covers the library above the transport. Playing next and History use a filled selected segment, counts, independent scroll positions and arrow/Home/End navigation. Queue rows retain reorder/removal and availability states; the current track toggles pause/resume, with listening bars only for confirmed playback and a distinct pending state. History retains search, paging, replay, clear, and retry. Track action menus return focus to their trigger, and their Escape dismissal stays local.

Show in library is available from Playback options and the L shortcut. It reveals the playing album independently of layout, temporarily clearing a hiding query/filter and offering Return to previous view. A newer navigation or scroll cancels a pending reveal; background work cannot trigger a later jump.

### Dig

The spatial control maps Sad→Happy horizontally and Calm→Intense vertically. Pointer capture supports dragging; arrow keys adjust by (5) and Home centers it. Familiar→Forgotten, Acoustic→Electric, and Vocal→Instrumental use the existing sliders. Mood and sound are manual album tags because current providers do not supply audio traits. Familiarity and play sorting use confirmed, durably persisted history aggregates; browser totals are separate from the rolling history display. Untagged albums stay in All music; zero matches explain the tag requirement. Do not present manual tags as inferred audio analysis.

### Playback bar

The player remains mounted once a song exists, including paused/loading states. With an empty queue, the central Play action draws from the current view. Desktop progress displays elapsed and remaining time below the centered controls. Phone progress runs across the bar with times on hover or focus. Keyboard seeking uses (10-second) steps. Output-aware volume is disabled with an explanation when unsupported. Preserve source recovery, queue state, and output status. The bottom cover/title opens the playing collection, independent of the current library mode. The bottom-right Queue and history button toggles the expanded player and shows X while open. Opening it from album detail replaces that view. Q, Escape, and the header back button remain available. Share, Recently played, visualizer, shortcuts, random playback, and order controls live in the expanded header overflow menu, positioned below its measured trigger even when a title wraps. Share closes the expanded player before opening its drawer. Menus remain keyboard accessible, return focus on dismissal, and handle nested Escape locally. Neutral bar tokens intentionally override album-derived roles.

### Settings

Keep the centered modal, fixed section list, single scrolling body and ESC/X close. Every setting is one `setting-row`: its label, state and help on the left, its control on the right (buttons go below on phones). On/off settings are switches. Spacing is 4px from label to help, 8px between controls, 12px inside a row and 32px from one group to the next heading. Help text in Settings is brighter than muted text elsewhere. Library leads with actions: each row keeps one short line that says what it does or what it leaves alone, longer explanations open with Details, and rare choices (Full rescan, Replace, which album list to browse) sit under Advanced. What a service receives is said in the row that turns it on. Folders are in Library, the profile and diagnostics in About. Labels and device fields wrap within the panel instead of widening it.

Motion supports state feedback: shared control color changes settle in (120ms), slider hover/focus grows the thumb in (140ms), and menus arrive in (160ms). Values update synchronously. Respect reduced motion by removing the implemented movement/animations; the optional whole-grid drift starts off by default. A pending spinner stays distinguishable when its rotation is disabled.

## Do's and Don'ts

### Do:

- **Do** keep square artwork dominant and the control layer neutral.
- **Do** preserve saved component styles, materials, columns, and motion preferences.
- **Do** keep cover opening and playback as distinct controls with visible keyboard feedback.
- **Do** preserve wall order, scroll, and queue while background data settles.
- **Do** state the manual-tag and confirmed-history basis of Dig.
- **Do** preserve the fixed Settings section list and single scrolling body.

### Don't:

- **Don't** show confirmed-playing decoration for paused, suspended, or pending playback.
- **Don't** let volume collide with centered transport at intermediate desktop widths.
- **Don't** focus library Search underneath an open album view.
- **Don't** promote fixture artwork colors or synthesized sidecar ramps into brand tokens.
- **Don't** turn source gaps or untested native/live-provider behavior into certified design claims.

Cover Flow is an optional Library layout, with native horizontal scrolling, a centered
album title, direct Play and Details actions, and a position slider for large libraries.
Only nearby covers mount; the selected cover requests larger artwork. Grid column and
spacing preferences remain independent. Search remains a readable flat result list.
Reduced motion removes the perspective transform. There is no endless loop or tilted
wall; navigation has a clear beginning and end.

Glossy sleeves is an optional, persistent finish shared by the grid and Cover Flow.
It adds a restrained static laminate band and edge highlight to artwork only; labels,
focus outlines and playback controls remain unobscured. No image filters, animated
noise or pointer-driven painting are used. Plain artwork remains the default, and
forced-colors mode removes the decoration.

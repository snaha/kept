# Manage library

The advanced metadata editor, opened from Settings → Library, and the work it rests on: more metadata, sound
identification, folder grouping, and folders that come and go. Music files are never modified. Every edit is a receipt
in the ledger.

## Editing rules

- **Album fields** are the title, album artist, compilation and cover. **Song fields** are the title, artist, track,
  disc, genre, year, BPM, composer and comment.
- **Part of an album.** Changing an album field with only some of its songs selected asks first: change it for the whole
  album, or give these songs their own album. Nothing is chosen in advance. Whether a selection is a whole album is
  decided against every member, including songs on a disconnected drive, and checked again when the change commits.
- **Album artist** corrections carry the songs whose artist was the old album artist, in the same change.
- **Genre and year.** A song shows its own value, else its album's override, else the value most of the album's own tags
  agree on. That consensus reads only tags and song overrides, never an inherited value.
- **Several songs** commit on Enter or Apply, never on blur. A draft is never applied by changing the selection.

## Columns

- A header is dragged to move its column and its edge to resize it; a double click on the edge fits the text. The Columns
  menu hides, moves (Alt with ↑ ↓) and resizes (Alt with ← →) with the keyboard, and resets everything.
- Columns share the window until one is resized. From then on each keeps its own width, so resizing one never moves the
  edges of another. The cover stays first. The layout is kept on the device.

## Value states

| State | Meaning | Shown as |
|---|---|---|
| From the file | What the tags say | Plain |
| Suggested | Applied by Kept, with a receipt | Blue, with a text label |
| Confirmed | Set or confirmed by the user; nothing automatic changes it | A check beside the label |
| Offered | A candidate that was not applied | A dot, with "Use" |

- Tidy-up applies a value only to an empty or junk field, from deterministic sources that agree on one value, when the
  candidate is not marked weak and the field is not confirmed. Everything else is offered.
- Confirming stores the shown value together with its lock, so a later scan cannot change it. Clearing a field stores an
  explicit empty value.
- **Revert to file data** removes overrides and locks and restores the file's numbers, as one change that can be undone.
  It does not undo moves between albums. A value that was reverted or undone is offered afterwards, never applied again.
- Missing means empty or junk, by the same test tidy-up uses.

## Data

- The scan keeps the BPM, composer, comment, compilation, and each song's own year, genre and album artist.
- The editor lists songs from a projection with one row per song. The worker keeps the ordered list of a query, so
  scrolling is random access and an edited row stays in place until the query runs again. Songs that disconnect stay
  listed, dimmed, until then; they are never part of a write.
- Counts are distinct songs, so a filter's number is always the number of rows it lists.
- An edit larger than one change set is a batch: several receipts with one ID and one Undo, which skips and reports the
  songs that were edited since.

## Folders

- Navidrome always reads Kept's folder of links, so adding or removing a folder is a link and a rescan. The window, the
  server and the music keep going. IDs, playlists and stars survive the move to links and a folder that leaves and returns.
- Roots are probed off the main thread, with a timeout. A root that is absent or empty is disconnected: its songs are
  hidden, its pending lookups stop, and it returns by itself. A missing drive does not stop Kept from starting.
- Songs without an album tag form one album per folder; `CD1` and `Disc 2` join their parent. New songs in that folder join
  the same album. A generic folder name (`Downloads`) labels the album but its title still counts as missing and is never
  looked up. This grouping happens after a scan, like the other album repairs, and is undoable.

## Sound identification

- Chromaprint's `fpcalc` fingerprints one file at a time at low priority and gives way to playback. What AcoustID answered
  is kept for a month by audio content; the fingerprint is not kept.
- AcoustID needs an application key, the user's own key (from 1 January 2027) and its own consent. Without any of them the
  route is unavailable and everything else works. Only the fingerprint and the length are sent.
- `ACOUSTID_APPLICATION_KEY` in `shared/third-party.js` is Kept's own key, registered for non-commercial use. It identifies
  the app and is public. If it is empty `fpcalc` is neither downloaded nor shipped and the setting is hidden.
- A song's title and artist are suggested when the match is strong and its recordings agree. An album is suggested only
  when most of a group's songs share a release.

## Tidy up

- `desktop/tidy-up.js` goes through the songs with a missing title, artist, album, track or year, for the library or the
  chosen songs. It asks about a song first and then about its album, since an album is found by its songs.
- The asking is background jobs, so playback comes first. A failed question is not waited for again: the queue retries it
  later and its answer is kept for the next run. Several in a row stop the run with what it has.
- A run is one batch, with one Undo. Stop keeps what was filled in and Resume goes on from there. A run does not survive a
  restart; starting again uses the answers already kept.
- For chosen songs, an album is only looked up when all its songs are chosen, since what is found changes all of it. No
  other album is touched.
- Where the sources name different things, nothing is filled in. Stop also drops repairs that are still running.
- An album title Kept made from a folder name is not sent to a service unless a tag or the user says it too, or the
  folder is named "Artist - Album" after the album's artist.
- The card also says once that songs without an album were grouped by folder, with Review and Undo.
- A value that is likely but not sure enough to fill in is offered under the field of a single song, with "Use".

## Left out

Play counts, covers for single songs, fetching covers online, a filter for offered values, writing tags to files, assistant
offers in tidy-up, and the full table on phones.

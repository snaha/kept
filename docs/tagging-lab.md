# The tagging lab

How Kept's metadata repair is measured and improved. The tagger has to work on anyone's library, so it is
never tuned against one: it is measured on invented libraries whose truth is known, and a real library is
only a final check, reported as totals.

## What it measures

`desktop/tagging-lab/` builds what the track review would show for every track, with the app's own code
(the music server's reading of the tags, the automatic title cleanup, the local suggestion source and
`compareField`), and scores it against the truth. A fresh library is assumed: values a user already set are
not modelled. Copies of one recording in different folders are one catalog asset, as the audio hash makes them, and
are named by the catalog's own projection over all of them (`tagObservations`, scanned in path order); each copy's
damage is still judged on its own tags. A real library run groups copies by the app's own audio hash.

- `generate.js` invents albums, multi-disc albums, compilations, loose folders, folders of copies and other
  editions (the same recordings, well tagged, under another album and numbering) from made-up syllables. It names
  the files by a grammar drawn apart from the damage (the order of the parts, what follows a number, what joins
  words, the padding) and damages the tags. Clean folders are the controls. For every field it records where the
  truth still survives (`tags`, `file-name`, `folder`, `siblings`, `copies`: another copy's tags), written whole
  and in its own case.
- **dev** is the split the tagger's author looks at. **holdout** comes from `sealed/holdout.js`, written by
  a reviewer who does not work on the tagger (in this project, Codex). The author of a tagger change does not
  read that file; it is only run. When a reviewer judges the holdout has leaked into the tagger, they replace it.
- **clean** is the negative control: a library nobody damaged, in every family's layouts, drawn from its own
  stream. Every change there is a false change.
- **transfer** is a family of conventions and damage dev never has (other orders and separators, a title before
  its act, bitrate tags, underscores, numbers in the title tag), written by the tagger's author and so softer than
  the holdout. It tells whether a rule learned conventions or memorised dev's: no rule is written by reading it.
- Every library is also reviewed scanned the other way round (files in reverse order, copies in reverse order):
  a field whose outcome changes is **unstable**. Before the copies step, copies of a recording were named by
  whichever the scan listed last, so the order showed. The local source sorts a folder's files itself, so within a folder the reversal
  changes nothing; it exercises the order of copies across folders.
- Read, not gated: where each recoverable field that is not fixed is lost (**absent**: no option is the truth;
  **outranked**: another value is suggested or ranked first; **unsure**: the truth ranks first but is not
  suggested), and what each rule's changes came to (fixed, wrong, miscased, partial, false), with the rule named.
  Absent means the next step must generate candidates; unsure means it must choose them.
- `score.js` judges each title and artist by what the user ends up with by accepting what Kept suggests,
  against what the catalog showed before Kept changed anything:

| Number | Meaning | Direction |
|---|---|---|
| fix | damaged fields ending exactly right, share of the recoverable ones | up |
| fixAll | the same over all damaged fields (online sources can know more than the file) | up |
| offer | recoverable damaged fields with the right value among the top 3 options | up |
| wrong | fields changed to other words, per 100 damaged | never up |
| miscased | fields changed to the right words in the wrong case, per 100 damaged | never up |
| partial | an artist whose whole credit is written nowhere, given as exactly its act without the guest ("feat. …"), where the value it replaced named none of it; per 100 damaged. Neither fixed nor wrong; any other cut credit stays wrong | reported |
| false | healthy fields changed, automatically or by a suggestion, per 100 healthy (case-only in brackets) | never up |
| noise | wrong options shown next to the value, per 100 fields | not much up |
| ece | gap between the stated confidence of the top new option and how often it is right (with its sample size) | down |
| eceOver | the same, counting only where it is surer than it is right | never up |
| bulkMiss | suggestions sure enough for album-wide accept that are not the truth, per 100 such suggestions | never up |
| harm | wrong, miscased and false changes together, per 100 known fields | down |
| unstable | fields whose outcome depends on the order a scan lists files in, per 100 fields | never up |

## The loop

1. Branch from the last kept step. Make one change, in the shared code the app runs.
2. `node tagging-lab/run.js --compare tagging-lab/baseline.json` (seconds, seeds 1–5). Both runs use the same
   seeds and generator version, or the comparison refuses. **KEEP** when a split gains a point of fix, fixAll or
   offer and the gain holds across libraries (at least three seeds measured on both sides, and the mean of the
   per-seed gains less two standard errors stays above zero), and no split loses any of them, wrong, miscased,
   false or bulkMiss rise by more than 0.5 per 100, noise by more than 5 per 100, unstable rises at all, or
   eceOver by more than 0.05 (with at least 30 options measured on both sides). Under-confidence is not gated: it
   costs fixes, which are counted. Route **safety**: a change that only makes Kept safer is kept when harm falls
   by 0.25 per 100 in a split, the fall holds across libraries and harm rises in no split, nothing else gets worse,
   no fix, fixAll or offer falls by more than half a point, and every fix lost (recoverable or not) is paid for by
   two harms avoided in its split.
   A rule states how likely its value is; `bulk: false` keeps an inference out of album-wide accept, so no rule
   understates its confidence to stay out of it. This policy was fixed before any skipped step was measured again.
3. Check other seeds (`--seeds 11,12,13`) so the gain is not one library's luck, and read the funnel, the damage,
   evidence and rule tables for what is still unsolved.
4. Locally, a real library: `node tagging-lab/run.js --library <folder> [--key <answer-key.json>]`, totals only.
   The answer key and the library stay out of the repository. Three measurements: `checked` against the answer
   key; `real-clean`, every track whose title and artist say something taken as right, so any change there is
   false; `self-damage`, those tags damaged in memory the way dev is damaged (three times), so the repair meets
   the library's own layouts. Both take what is written as right, which is not always the truth.
   With `--online` it also asks MusicBrainz itself by album, as the app does with consent: only album titles and
   acts are sent, answers stay in memory for the run, and it prints how many tracks were asked and answered.
   A change that asks MusicBrainz is measured on the synthetic libraries with `--online` against the local
   baseline: `provider.js` is an invented MusicBrainz made from the lab's truth, as imperfect as the real one
   (releases missing, editions with bonus tracks or another order, albums of the same name by other acts, lengths
   a little or far off, titles written another way).
5. Every synthetic run is a look at the holdout. Looks are logged, uncommitted, in `fixtures/local/`, and the run
   warns past 40 looks at one holdout: then the reviewer writes a fresh one. Decide a change before looking.
6. Kept: `--write-baseline tagging-lab/baseline.json` in the same commit; `tagging-lab.test.js` applies the same
   rule in CI, so a later change cannot fall behind. Skipped: the branch stays as a record, and the next step
   builds on the last kept one.
7. Codex validates the step (tests, measurements, a review of the change) before it is kept, and adds a line
   to the log below.

Rules that keep it honest: never add a rule for one track of a real library; new damage seen in the wild goes
into `generate.js` with invented names before it is fixed; the holdout is never read by the tagger's author.

## Log

Generator 8, seeds 1–5: a fresh holdout. The one before it had been looked at 141 times against a budget of 40. The
new one was written by a reviewer who did not read the rules and checked by another who did not write it, so holdout
numbers below this table do not compare with it.

| Step | Branch | dev fix / offer / wrong / false / unstable | holdout fix / offer / wrong / false / unstable | transfer fix / offer / wrong / false | real self-damage fix / wrong; real-clean false | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| Review of the whole stack, and the fresh holdout | `feat/tagging-review-fixes`, `feat/tagging-fresh-holdout` | 82.2% / 88.0% / 0.79 / 0.11 / 0 | 16.0% / 16.0% / 3.60 / 0 / 0 | 47.8% / 50.0% / 2.27 / 0.23 | 69.2% / 1.21; 0.37 | New baseline. On damage no rule was written for, what holds is a name taken from another copy (422 fixed, 58 wrong) and a track number taken off a title (108 fixed, 0 wrong); Tagsmith's own readings got 62 wrong and none right. Every other damaged field there is absent: no source offers its value. The review's fixes moved nothing offline; a copy whose tags name another track no longer changes an album in bulk. Before any of this work (Tagsmith's rules alone, under the old comparison) the real collection's self-damage run fixed 5.8%, 0 wrong, with no healthy tag changed |

Generator 7, seeds 1–5. Real library: a private 149-track collection (19 checked fields), measured as before.
Half the compilations are filed under whoever compiled them (a DJ, a label, an orchestra), not Various Artists.
`--without <rule,...>` runs the same libraries without some rules, to read what a rule earns by what is lost without it.

| Step | Branch | dev fix / offer / wrong / false / unstable | holdout fix / offer / wrong / false / unstable | transfer fix / offer / wrong / false | real self-damage fix / wrong; real-clean false | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| Lab: compilations filed under a curator, rules measured by removal | `feat/tagging-album-safety` | 65.7% / 87.0% / 0.86 / 0.15 / 0 | 21.5% / 22.0% / 1.54 / 0 / 0 | 30.4% / 36.6% / 4.21 / 0.27 | 55.8% / 0.91; 0.37 | New baseline (and two albums never share a folder, nor two tracks of a disc a title). Without the album rules (album-artist, album-consensus) dev fix falls 7.8 points and transfer wrong rises 2.3 per 100: they earn their place, and curated compilations cost them little (dev 0 wrong, 33 partial). The harm left is in rules read from names: on transfer the template makes 139 wrong and splitting a title 80 |
| 4 (plan). A folder pattern replayed on the folder's tagged files | `feat/tagging-album-safety` | 65.8% / 87.0% / 0.79 / 0.15 / 0 | 21.5% / 21.6% / 1.52 / 0 / 0 | 31.6% / 36.6% / 2.40 / 0.27 | 55.8% / 0.91; 0.37 | KEEP (safety); seeds 11–13 KEEP (safety). Counterfactual replay: the pattern reads each file whose tags already say what it would fill as if they said nothing, and fills nothing in a folder where it is shown, at 95% (upper Wilson bound), to read them right less often than it is sure of itself (0.74). A reading agrees when its words stand whole in the written title. Every file's pattern is worked out in one pass (a 200-file folder in about 0.2 s, not 27). Transfer wrong 4.21 → 2.40 and fix +1.2; dev and holdout barely move (holdout offer −0.4). The real library is unchanged. Splitting a title at a dash is left: it reads the title tag itself, which a tagged file cannot replay |
| 5 (plan). A title split only when its first half could be the act | `feat/tagging-name-anchors` | 65.8% / 87.0% / 0.79 / 0.15 / 0 | 21.5% / 21.6% / 1.52 / 0 / 0 | 31.6% / 36.6% / 2.31 / 0.27 | 55.8% / 0.91; 0.37 | SKIP. 'Kite - Velo' is not split when the folder knows Velo (its files' artists, album artists, path), when its other titles repeat Velo at the end, or when another folder of the library tags Velo. Transfer wrong −0.09 (−0.12 with the library's acts): the splits that go wrong are in compilations and download folders, where each track has its own act, no folder knows it, and only 36 of 116 such acts are tagged anywhere else in the lab's library. Real library unchanged |
| 6 (plan). A file name's case trusted over a shouted tag | `feat/tagging-case-from-file` | 76.9% / 87.0% / 0.79 / 0.11 / 0 | 21.5% / 21.6% / 1.52 / 0 / 0 | 31.6% / 36.6% / 2.40 / 0.27 | 61.0% / 0.91; 0.37 | KEEP (gain); seeds 11–13 KEEP (dev fix +13.3). The case was offered (76% of shouted titles) but never suggested: the rule's 0.7 sat under the bar. It had the case right in every measured instance, 562 of 562 on dev (where file names are written from the truth, so the lab alone proves nothing) and 17 of 17 in the real collection's self-damage, whose file names are the owner's own; 0.8 sits below that count's lower 95% bound (0.82). Dev fix +11.1, real self-damage fix 55.8% → 61.0%, real-clean false unchanged (no stylised name changed). Only a name that differs in case alone is taken ('SUN!' stays beside a file called 'Sun'), and track by track, never with a whole album: a case is how someone chose to write a name, and one collection is weak evidence for every library, so 0.8 is provisional. Holdout and transfer do not move: their names do not carry the case |
| 7 (plan). MusicBrainz by album (with consent) | `feat/tagging-musicbrainz-album` | 77.3% / 87.6% / 1.01 / 0.11 / 0 | 21.5% / 21.6% / 1.52 / 0 / 0 | 35.3% / 40.3% / 2.65 / 0.27 | 61.0% / 0.91; 0.37 | KEEP (gain), measured `--online` against the local baseline; seeds 11–13 KEEP (dev fix +1.3, transfer +2.3). A track whose title says nothing ('Track 4') is named by the release its album points to: by the album's titled tracks under album reconstruction's acceptance policy, or, with fewer than three titles, by the numbers and lengths of the whole tracklist (each within 3 s, 80% of them). Every release that holds as many of the album's tracks as the best must be an edition of one release group and give the same title at its number; any other release that fits must not name it otherwise, and may say nothing of it only as a shorter release of the same tracks. No titled track took the slot, its own length fits, and its disc is its own or the one its album's matched tracks lie on (by lengths, a track fits a number on one disc only). Suggested track by track, never album-wide (a release writes some titles its own way, which album-wide accept took wrongly: bulkMiss +1.4 per 100). An answer is kept with the album it read and dropped once the album reads otherwise; an album's placeholders share one search for ten minutes, stopped only when every job waiting on it has gone. Transfer fix +3.7 with wrong +0.25 per 100, dev +0.4 with wrong +0.22 (inside the gate: the template already reads most dev placeholders), holdout unchanged. The invented MusicBrainz is built from the truth (with shorter releases and same-named albums that outlive a missing one, editions in another order, search results in no order), so this is a synthetic gain only. Real library: 14 tracks asked, none answered, results unchanged: the releases MusicBrainz finds for its album titles and acts are other albums |
| 8. Over a blank tag, the server's stand-in, and the grammar between act and title | `feat/tagging-blank-tags` | 79.1% / 87.7% / 0.79 / 0.11 / 0 | 21.5% / 21.6% / 1.52 / 0 / 0 | 32.8% / 37.7% / 2.27 / 0.27 | 65.5% / 1.21; 0.37 | KEEP (gain); seeds 11–13 KEEP. A blank title shows the file's name, the music server's stand-in, which replacing loses nothing. The local source, which reads the file, marks its answers for a field the file leaves blank; the mark stands when every copy read leaves it blank and the catalog shows one of the recording's file names there (a title from another copy, a provider or the user is no stand-in). Over it the junk bar holds for a reading no other contests and something confirmed: a tagged file of the folder agreed with the pattern, or the act it reads is the file's artist or album artist (another rule reading the same name is no confirmation). Lowering the bar alone was SKIP (dev wrong +0.68): the template read 'Velo - 1. Kite' and 'Velo — Tidewater — 01 Kite' as '1. Kite' and 'Tidewater — 01 Kite'. It now drops what the folder's names put between act and title: an album nearly every other name repeats there (80%), then a number the folder could number a track with (with its disc, '1-01'; not one the track tag contradicts, nor '99' in a small folder). Dev fix +2.2, transfer +1.2 with wrong −0.12; real self-damage 61.0% → 65.5% (wrong +0.3, one field). Without the confirmation, real self-damage reached 68.6% for two more wrong fields: those readings wait for a review that asks the user |
| 9. 'Act - Title' with no artist, the act confirmed by the folder's tags | `feat/tagging-act-prefix` | 82.2% / 88.0% / 0.79 / 0.11 / 0 | 21.5% / 21.6% / 1.52 / 0 / 0 | 35.7% / 37.8% / 2.27 / 0.34 | 69.2% / 1.21; 0.37 | KEEP (gain); seeds 11–13 KEEP. A title 'Velo - Kite' on a track with no artist was split only when its file name or the folder's pattern backed the split (0.6, which ties with the tag it replaces). When the album artist is the act it starts with, or more than half of the folder's other artists are (written the same, case aside: 'Home' is not 'Home and Away', nor 'U.P.' 'Up'; never junk or 'Various Artists'), it is split at 0.8, track by track (read off other tracks; album-wide it missed 0.9 per 100). A file named with the whole tag is split only in a folder whose other names start with the act: in one named by title alone the name says the title is the whole tag ('Velo - Reprise'). Dev fix +3.1, transfer +2.9, dev false 0, transfer false +0.07. Real self-damage 65.5% → 69.2%, wrong and real-clean unchanged. A looser first version (any one artist of the folder, sameArtist's folding) reached 71.6% but split real titles in compilations. The same split on a track whose artist tag is the act ('Velo - Kite' by Velo) reached 85.7% on the real collection, but changed the lab's real titles that start with their act (clean false +1.0): that waits for a review that asks |
| 10. A quality tag at a title's end, and a zero-padded track number | `feat/tagging-title-cleanups` | 82.2% / 88.0% / 0.79 / 0.11 / 0 | 21.5% / 21.6% / 1.52 / 0 / 0 | 47.8% / 50.0% / 2.27 / 0.23 | 69.2% / 1.21; 0.37 | KEEP (gain); seeds 11–13 KEEP. A title ending in '[320kbps]', '(128 kbps)', '[FLAC]' or another file format loses it (0.85: what the file is, never what it is called); words a title may carry as its own ('[V2]', '(16 Bit)', '(Live 1999)') stay. '03 Kite' loses its number when the track is 3 by its tag ('3/12' is 3) or, with no tag, by its file name; a number with no leading zero stays ('7 Rings'). A title with both ('03 Kite [FLAC]') gets one answer that cleans it whole. Transfer fix +12.1 with false −0.11; nothing else moves, the real collection included. In-sample: the transfer family's damage is what these rules were written for, so it no longer tests them; their evidence is that no clean title, lab or real, changed. Underscores for spaces ('Low_Tide') were dropped: replacing them fixed every transfer case and got 105 holdout fields wrong, and every number written with a space ('19 Words' at track 19) made 29 clean titles false |

### Archived: generator 6, seeds 1–5, every compilation under Various Artists

| Step | Branch | dev fix / offer / wrong / false / unstable | holdout fix / offer / wrong / false / unstable | transfer fix / offer / wrong / false | real self-damage fix / wrong; real-clean false | Verdict |
|---|---|---|---|---|---|---|
| Lab: conventions by grammar, transfer family, editions, copies as evidence | `feat/tagging-lab-conventions` | 66.8% / 87.7% / 1.46 / 0.39 / 5.43 | 18.0% / 18.7% / 1.42 / 0.11 / 5.47 | 31.1% / 37.9% / 3.53 / 0.19 | 55.8% / 0.91; 0.37 | New baseline. Today's rules carry badly to other conventions: on transfer, splitting a title at a dash takes the title for the act (99 wrong) and the template reads titles as acts (53). New dev layouts show 38 wrong readings from the template and Tagsmith. Copies are now ranked by what the music server shows (a blank title as its file name), as in the app, which makes naming by the last copy scanned less stable still |
| 3 (plan). Copies named and reviewed together | `feat/tagging-copies` | 69.1% / 89.5% / 0.75 / 0.17 / 0 | 20.4% / 21.1% / 1.21 / 0 / 0 | 33.9% / 40.7% / 3.54 / 0.33 | 55.8% / 0.91; 0.37 | KEEP (gain); seeds 11–13 KEEP. A recording is named by the cleanest reading any copy gives ('03 - Kite' read as 'Kite' only when another copy's track tag says 3 and the copy numbers itself no otherwise), so no scan order changes it (unstable 5.4 → 0 on dev); its one review pools the local answers of its first four available copies in path order. A local answer read from other files than the recording has now is dropped, and a scan that finds, moves or loses a copy forgets the kept one. Dev wrong 1.46 → 0.75. The real library has no copies |

### Archived: generator 5, seeds 1–5, copies as one asset

| Step | Branch | dev fix / offer / wrong / false / unstable | holdout fix / offer / wrong / false / unstable | real self-damage fix / wrong; real-clean false | Verdict |
|---|---|---|---|---|---|
| Lab v2 baseline (steps 1 and 3) | `feat/tagging-lab-v2` | 56.4% / 83.2% / 1.07 / 0.11 / 1.45 | 16.3% / 16.3% / 1.43 / 0.04 / 1.89 | 55.8% / 0.91; 0.37 | Checked 4 of 19, 0 wrong. Funnel: dev 752 absent, 303 outranked, 899 unsure; holdout 4697 absent, 1 unsure. Of the wrong changes, all but two come from naming a recording by a copy |
| Keep policy: only over-confidence is harm, a safety route, `bulk: false` | `feat/tagging-policy` | unchanged | unchanged | unchanged | No outcome changes (measures and the gate only) |
| 4 again. Titles read by the folder's file-name pattern, unchanged, under the policy | `feat/tagging-tiny-parser-v2` | 64.9% / 95.0% / 1.07 / 0.11 / 1.45 | 16.3% / 17.0% / 1.43 / 0.04 / 1.89 | 55.8% / 0.91; 0.37 | KEEP (gain); seeds 11–13 KEEP (dev +5.1, holdout wrong −0.03); real library unchanged, as no folder there has the layouts it reads |

### Archived: generator 4, seeds 1–3, each file on its own

| Step | Branch | dev fix / offer / wrong / false | holdout fix / offer / wrong / false | Verdict |
|---|---|---|---|---|
| Baseline | `feat/tagging-lab` | 9.6% / 37.2% / 0 / 0 | 0% / 0.1% / 0 / 0 | — |
| 1. Junk tags and file-based repairs | `feat/tagging-junk-tags` | 51.0% / 77.6% / 0 / 0 | 11.4% / 11.5% / 0.05 / 0 | KEEP; seeds 11–13 KEEP; real library fixes 1 → 4 of 19, 0 wrong. A repair needs corroboration from the file name, the track tag or a pattern in at least three other files of the folder (a file never backs itself). Everything read from the files is one witness. An underscore rule was dropped (0 right, 70 wrong on the holdout) |
| 2. Measured confidence per rule | `feat/tagging-evidence-confidence` | 51.0% / 77.6% / 0 / 0 | 11.4% / 11.5% / 0.05 / 0 | SKIP, kept as a record: no fix gained once a blank title (shown as its file name) stopped counting as junk; see that branch |
| 3. The act from the album | `feat/tagging-whole-album` | 58.1% / 84.6% / 0 / 0 | 15.9% / 15.9% / 0.05 / 0 | KEEP; seeds 11–13 KEEP (dev +7.4, holdout +4.8, holdout wrong down); real library unchanged (4 of 19). A missing artist takes the album-artist tag unless the other files contradict it, or the act more than any other and at least half of three or more other files agree on; a folder name only corroborates, as whole words. Below SUGGEST_FROM, so never taken album-wide. Partial (act without an unwritten guest): 0.59 dev, 0 holdout per 100 |
| Copies modelled as one asset (lab change on `feat/tagging-library-duplicates`) | — | 58.1% / 84.6% / 1.14 / 0.09 | 15.9% / 15.9% / 1.41 / 0.02 | New baseline for step 5: the projection today names a recording by whichever copy a scan lists last, so a poor copy renames its well-tagged original |
| 4. Titles read by the folder's file-name pattern | `feat/tagging-tiny-parser` | 65.9% / 95.8% / 0 / 0 | 15.9% / 16.2% / 0.05 / 0 | SKIP by the calibration gate only (seeds 11–13 ece +0.052), as it is under-confident; see that branch |
| 5. Copies named by their best-tagged file | `feat/tagging-library-duplicates` | 58.0% / 84.6% / 1.46 / 0.02 | 15.9% / 15.9% / 1.44 / 0 | SKIP: stable naming, but no repair reads one copy to clean another; see that branch |

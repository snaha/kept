# The tagging lab

How Kept's metadata repair is measured and improved. The tagger has to work on anyone's library, so it is
never tuned against one: it is measured on invented libraries whose truth is known, and a real library is
only a final check, reported as totals.

## What it measures

`desktop/tagging-lab/` builds what the track review would show for every track, with the app's own code
(the music server's reading of the tags, the automatic title cleanup, the local suggestion source and
`compareField`), and scores it against the truth. A fresh library is assumed: values a user already set are
not modelled.

- `generate.js` invents albums, multi-disc albums, compilations, loose folders and folders of copies from
  made-up syllables, names the files in one of several layouts and damages the tags. Clean folders are the
  controls. For every field it records where the truth still survives (`tags`, `file-name`, `folder`,
  `siblings`), written whole and in its own case.
- **dev** is the split the tagger's author looks at. **holdout** comes from `sealed/holdout.js`, written by
  a reviewer who does not work on the tagger (in this project, Codex). The author of a tagger change does not
  read that file; it is only run. When a reviewer judges the holdout has leaked into the tagger, they replace it.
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

## The loop

1. Branch from the last kept step. Make one change, in the shared code the app runs.
2. `node tagging-lab/run.js --compare tagging-lab/baseline.json` (seconds). Both runs use the same seeds and
   generator version, or the comparison refuses. **KEEP** when a split gains a point of fix, fixAll or offer
   and no split loses any of them, wrong, miscased or false rise by more than 0.5 per 100, noise by more than
   5 per 100, or ece by more than 0.05.
3. Check other seeds (`--seeds 11,12,13`) so the gain is not one library's luck, and read the damage and
   evidence tables for what is still unsolved.
4. Locally, a real library: `node tagging-lab/run.js --library <folder> --key <answer-key.json>`, totals only.
   The answer key and the library stay out of the repository.
5. Kept: `--write-baseline tagging-lab/baseline.json` in the same commit; `tagging-lab.test.js` applies the same
   rule in CI, so a later change cannot fall behind. Skipped: the branch stays as a record, and the next step
   builds on the last kept one.
6. Codex validates the step (tests, measurements, a review of the change) before it is kept, and adds a line
   to the log below.

Rules that keep it honest: never add a rule for one track of a real library; new damage seen in the wild goes
into `generate.js` with invented names before it is fixed; the holdout is never read by the tagger's author.

## Log

| Step | Branch | dev fix / offer / wrong / false | holdout fix / offer / wrong / false | Verdict |
|---|---|---|---|---|
| Baseline | `feat/tagging-lab` | 9.6% / 37.2% / 0 / 0 | 0% / 0.1% / 0 / 0 | — |
| 1. Junk tags and file-based repairs | `feat/tagging-junk-tags` | 51.0% / 77.6% / 0 / 0 | 11.4% / 11.5% / 0.05 / 0 | KEEP; seeds 11–13 KEEP; real library fixes 1 → 4 of 19, 0 wrong. A repair needs corroboration from the file name, the track tag or a pattern in at least three other files of the folder (a file never backs itself). Everything read from the files is one witness. An underscore rule was dropped (0 right, 70 wrong on the holdout) |
| 2. Measured confidence per rule | `feat/tagging-evidence-confidence` | 51.0% / 77.6% / 0 / 0 | 11.4% / 11.5% / 0.05 / 0 | SKIP, kept as a record: no fix gained once a blank title (shown as its file name) stopped counting as junk; see that branch |
| 3. The act from the album | `feat/tagging-whole-album` | 58.1% / 84.6% / 0 / 0 | 15.9% / 15.9% / 0.05 / 0 | KEEP; seeds 11–13 KEEP (dev +7.4, holdout +4.8, holdout wrong down); real library unchanged (4 of 19). A missing artist takes the album-artist tag unless the other files contradict it, or the act more than any other and at least half of three or more other files agree on; a folder name only corroborates, as whole words. Below SUGGEST_FROM, so never taken album-wide. Partial (act without an unwritten guest): 0.59 dev, 0 holdout per 100 |

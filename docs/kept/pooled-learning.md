# Learning from many libraries (planned, opt-in)

Status: a plan, not built. The tagging lab (docs/tagging-lab.md) tunes Kept on an invented library; each
user's Kept can also learn which of its rules hold on their own library. This note is how those lessons
could, with the user's permission, improve the defaults for everyone, without anything about a library
leaving the computer.

## What is learned locally first

Every repair Kept suggests comes from a rule in a context: "title read from the file name, layout
`NN - Title`, overriding a placeholder". The user's accepts, edits and undos, and the hide-and-recover check
(hide a confirmed value, see if Kept finds it again), give each rule a local record: how often it was
right. Kept uses that record for this library alone, offline. Nothing is shared at this stage.

## What could be shared

Only counts per rule and context, never a value:

```json
{ "version": 3, "rule": "filename-title", "context": "layout:nn-title|over:placeholder", "right": 41, "wrong": 2 }
```

No names, paths, tags, hashes, fingerprints, durations, or anything that identifies a track, a folder or the
user. Contexts come from a fixed list the app ships, so free text cannot slip in. Counts are rounded and
sent only above a minimum, so a rare context cannot single out one library.

## Consent and control

- Off by default; asked once, separately from online lookups, with the exact payload shown.
- Settings shows what was sent and when, and can stop it at any time.
- A failed or refused send changes nothing in the app.

## How the defaults improve

The shared counts become a prior: a new user's Kept starts from what held on many libraries, and its own
record takes over as it accumulates. A release only changes a default after the lab agrees: the pooled
numbers propose, the synthetic holdout and the CI baseline decide.

## Before building it

- The local record and the hide-and-recover check must exist and prove useful first.
- A small receiving service, the one network dependency, which scores it last on the tagging rubric.
- A privacy review of the payload, and the private-data guard extended to cover it.

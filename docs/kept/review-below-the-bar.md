# Readings below the bar: ask the user, or a model (planned)

Status: a plan, not built. Kept suggests a value only when its sources together are sure enough
(`SUGGEST_FROM`, 0.75), or 0.5 over junk, and over a blank tag's stand-in for a reading that something confirmed and
nothing contests. Many readings are right more often than not but are not suggested. The tagging lab counts two
kinds of these: `unsure`, where the right value is the top option but under the bar or tied, and `outranked`, where
another option is ahead of it. This note is how Kept could put such readings to use without lowering the bar.

## What waits below the bar

Measured in the lab and on a private 149-track collection (counts only), these readings are held back on purpose.
Only the first is offered today, and only as an option under the bar. The others were measured and then left out
of the rules, so offering them means emitting them again, below the bar:

- A file-name template that nothing in the folder confirmed: no tagged file agreed with it, and the act it reads
  is not the file's artist or album artist. On the private collection it would have fixed about ten more fields
  and got two wrong.
- 'Velo - Kite' on a track whose artist tag is Velo. In one measurement, together with a looser form of the act
  rule kept in step 9, the private collection's damage-and-repair run reached 86% fixed against 66%. The lab's real
  titles that start with their act ('Velo - Live') changed too. Its gain over the rules kept since has not been
  measured on its own.
- Underscores for spaces, and a track number written without a leading zero ('19 Words' at track 19).

Each is a rule in a context, with a measured record. That is what the two routes below work from.

## 1. Ask the user, a pattern at a time

The track review gains a quiet "Check these" group, under the suggestions, for readings above an offer floor
and below the bar. It is never applied by itself. Readings are grouped by rule and folder, so one answer covers
many tracks: "12 files here are named 'Velo - Title'. Take the part after the dash as the title?" Accept, reject,
or open the tracks to decide one by one. It is the same per-track, never album-wide, rule as today: an accept is
one change set the user can undo.

Every answer is recorded against its rule and context. That local record is the first stage of
[pooled learning](pooled-learning.md): a rule this user keeps confirming in this kind of folder can be raised
for this library alone, and one they keep rejecting can be lowered.

## 2. Ask a model, when the user allows it

The optional assistant already has two back ends: a local model (Ollama, llama.cpp) and Claude with the user's
own key. Its privacy scan already keeps paths and audio from leaving. A validator would reuse them, the local
model first.

- **What it sees:** one field at a time, with the current value, the candidate values, the file's name without
  its folder, and the folder's other titles and artists. Nothing else.
- **What it may answer:** one of the given candidates, or none. Never text of its own, just as the assistant
  only chooses tools.
- **What its answer is worth:** one more witness, with a basis of its own (`model`). It combines with the
  reading as independent witnesses do: a 0.74 reading and a model at 0.4 make 0.84. It is still never taken
  album-wide.
- **Consent:** off by default, asked separately from online lookups, with what is sent shown. It is rate-limited
  and stops when the user withdraws consent, as MusicBrainz lookups do.

The model's worth is measured, not assumed. The lab runs the validator over the `unsure` and `outranked` readings
of the dev and transfer splits, with a local model and no network, and records how often its choice is right. Its
witness confidence is set from the Wilson lower bound of that record, as the case-from-file rule's was. It is
remeasured whenever the model changes. CI has no model, so these runs are logged in `docs/tagging-lab.md` like any
other step. A validator that does not beat the reading alone is not shipped.

## Order

1. Show the readings below the bar in the review, grouped by pattern. This is local, cheap, and useful on its own.
2. Record answers per rule and context, and use that record for the library itself.
3. The model validator, the local model first, measured in the lab before it counts as a witness.

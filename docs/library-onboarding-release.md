# Kept 0.9 · From a folder to a playable library

Product direction for the next desktop release. Keep the existing navigation and make the cover wall the first useful screen.

## One listening session

A listener opens a folder and starts an album. The minimized bar shows that Kept is checking songs. While exploring Dig, they see **12 songs to review**. Clicking that text takes them directly to those songs in Manage library. They accept two title corrections and dismiss a third. Closing Manage library returns to the same Dig results and playing song. **Dig into updated songs** is available if they want to explore what changed. The next folder scan brings back only new or changed suggestions.

A listener can open a folder, play a song, understand what Kept has checked, verify a suggestion by ear and undo it. Someone with a well-tagged collection should get straight to listening.

## First use

Keep the existing folder chooser. Preselect Music when available, show removable locations by name and path, allow removal, and keep the empty-library route. Never scan a newly attached drive until the user adds it.

> **Start with your music**
>
> Choose the folders you want in Kept. You can listen while we check for missing titles and artists. Your files stay where they are and their tags stay untouched.
>
> **Open my library**   ·   Add folder

Open the cover wall immediately. Show the first playable albums as they arrive. Preserve the current order, scroll position, selection and queue as more results arrive. With no playable songs, explain whether the folder is empty, disconnected, inaccessible or contains unsupported formats. Offer the relevant fix.

For returning users, keep folders, edits, dismissals, accounts and playback preferences. Offer a single dismissible **Check my library** invitation. Explain when older scan data needs a local refresh. Never silently enable a service or download a pack.

## The existing notification bar owns live progress

Extend notification-stack.svelte and jobs-status.svelte. Keep a single library summary in the existing bar on the wall, in Dig and in the embedded Manage library header. Combine indexing, identification and optional analysis without counting the same work twice. Preserve unrelated errors and notices. No new menu destination.

| State | Illustrative copy | Interaction |
| --- | --- | --- |
| Finding files | 326 songs ready · Finding music | Expand for folder progress |
| Checking a fixed batch | Checking 420 of 800 · Review 12 songs | Review opens Manage library directly |
| Waiting | Drive disconnected · 12 songs to review | Expand for reconnect details |
| Complete | Review 24 songs | Dismiss without rejecting suggestions |
| Nothing actionable | Check complete | Fade out and retain the result in Library settings |

The chevron expands **Library activity** in place. Show one row per task with its own unit, state and applicable controls. Use the existing notification details for exceptions, retries and pause or resume. Never average unrelated percentages. Minimize to the same line, remember that choice across updates and avoid stealing focus. On narrow screens retain one primary action and a labeled disclosure. Keep playback controls reachable.

Show a count until the total is known. Show a fraction only for a fixed set of eligible songs. Distinguish playable songs, checked songs and suggested changes. Group arrivals into one updating count. Dismissing a notice acknowledges that batch. Only new results or an actionable failure should bring it back. A disconnected drive retains its last known results marked unavailable. Reconnection rechecks changed content.

## Settings → Library owns health

Use existing setting rows in this order.

1. Music folders and **Add music folder**.
2. **Manage library** for editing.
3. **Library health** with the last successful check, a brief live status and four clickable song counts. Keep engine, playlist and analysis preferences below it.

Health is a persistent summary, including when the bar is dismissed. Reuse the same progress data. Each count opens the matching song filter in Manage library. Show skipped files and inaccessible sources separately with links to folder settings. Label the scope **Titles and artists** because the editor also tracks other missing metadata.

Count files at import and distinct catalog songs during review. A second copy can be a second file without being a second song. Explain the difference in the details view. For each completed check, assign each eligible song exactly one outcome, in priority order.

1. **Needs review** if any proposed field requires judgment.
2. **Recommended only** if all proposed fields are recommended.
3. **Still missing details** if a target field is absent and there is no active suggestion. Distinguish dismissed items from insufficient evidence.
4. **Already complete** if both fields are present and protected.

Show pending, failed and unavailable work separately. The outcome counts must sum to successfully checked songs. Show field counts on apply, for example **Apply 12 changes to 9 songs**. Updating a title is not proof of recording identity. Keep a last-run summary of accepted changes distinct from current outstanding work.

## Manage library owns review and history

Keep the existing song table and editor. Reuse **Tidy up library** for a filtered review, with the current before-and-after selection controls. Add a **Change history** action beside it that shows the existing activity-panel.svelte in the same workspace. Keep one view active at a time. Avoid nested dialogs or another navigation sidebar.

- **Review** opens the exact result set from the bar or health count. Show the proposed change, evidence and existing value first. Reveal more evidence on demand. Let the listener audition, correct, dismiss, restore or apply selected fields. Preserve their queue and offer a way back after auditioning.
- **Change history** shows who changed what, when, the source, before and after, undo for a field or batch, older entries and retry on failure. Preserve access to manual edits and service-driven changes as well as offline suggestions. Remove Settings → Activity once all existing entry points can reach history. Keep a fallback where the catalog exists without the song editor.
- **Close** returns to the opening surface, scroll position, focus, selection and filters. Never add incoming results to an active selection or reorder a review in progress. Show **5 more songs available** until the user asks to include them.

Keep duration-only suggestions unchecked. Show the matching album, how many track lengths agree, whether order was known and where editions disagree. Suppress conflicting fields. No percentage confidence claims without calibration. Preserve prior corrections across rescans and revalidate the evidence before an atomic apply. Keep Undo accessible from both the result and Manage library after restarting.

## Dig owns rediscovery

Offer **Recently added** and **Recently updated** as optional scopes within Dig. Preserve the existing mood presets and familiarity control. An update means an accepted change to a song, never a pending guess. Hide empty scopes and exclude reverted changes. Make the current review batch available through **Dig into updated songs** after Apply. Opening a scope does not start playback or change the queue. Returning from Manage library preserves the current Dig session until the listener explicitly refreshes it.

## Order the background work by value

1. Read tags, expose playable songs on the wall and make them searchable. Never wait for metadata repair or analysis to play a file.
2. Run inexpensive local filename checks. Check album context only once the relevant folder and disc are stable. Publish results incrementally. Only accepted edits change the wall.
3. Try an installed duration pack for unresolved eligible groups. Optional audio analysis for Dig yields to playback and visible work. No large download on first launch.
4. Offer permitted services separately when the user requests more help. Repeat only the affected steps for additions, changes or reconnects.

Start with bundled offline checks. If eligible unresolved groups remain, explain which could benefit from a duration catalog before offering the optional download. Show actual size, storage location, version, cancellation, checksum verification and removal. Keep the prior verified pack until replacement succeeds. The existing installer can support preview testing. A hosted pack and in-app download manager are separate delivery work.

Separate online lookup from artist and title review. Explain the provider, data sent and whether it can write to the catalog before consent. The current service path can automatically fill fields. Keep that behavior clearly labeled and separate until providers can return previewable suggestions. Do not bundle service setup into onboarding.

## Implementation and rollout

1. **Background check and activity.** Move scan ownership out of the Tidy up dialog to a profile-scoped job. Build on desktop/title-recovery.js and the existing job status UI. Store run identity, catalog revision, per-album evidence, progress and compact results locally. Start checking each complete album as its folder settles. Recheck changed groups only. Ignore superseded results. Closing the view detaches the observer. On restart, resume valid work and expire stale proposals. Keep the last successful summary through failures.
2. **First-use and upgrade paths.** Adapt Startup.svelte, Grid.svelte and the Library tab in Settings.svelte. Test first play, empty folders, denied permissions, unplugged drives and an existing profile. Make all activity reachable by keyboard, announce stage changes without reading each count and honor reduced motion.
3. **Review and rediscovery.** Move the existing change ledger into Manage library. Page results as they become available. Add evidence details, deliberate listening, explicit selection scope and a route to the updated music. Test late arrivals, stale evidence, dismissals, restart and Undo. Keep optional pack distribution outside the release gate.
4. **Preview before stable.** Separate production changes from research scripts and local fixtures. Validate an isolated fresh profile and an upgrade from the previous stable release with an intact backup. Use the repository desktop validation gate and inspect the four viewport captures. Verify actual packaged builds on each shipping OS, playback during scans and offline behavior with networking disabled. Release only after a small preview group can explain the counts, verify a suggestion and undo it unaided.

Measure time to first playable song, time to first reviewable suggestion, scan interruptions and resumptions, songs improved, corrections and undos. Use local diagnostics and volunteer feedback. Compare first-play latency with the current stable build on the same machine and collection. Treat any unsolicited file change, unexpected network access during offline identification, loss of prior decisions or playback interruption as a release blocker.

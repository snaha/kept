# Should Kept still ship Navidrome?

Decision proposal · 20 December 2026 · Kept 7cd2527 · Navidrome 0.64.2

**Keep the bundled server for now. Build Kept's own command interface first. Test a native path to the first playable track before deciding whether to make the server optional.** There is no evidence yet that changing servers improves listening or agent accuracy. A private desktop player and a music server for a community of clients have different jobs. Kept can choose how much of each to own.

## Where the boundary actually lies

| Responsibility | Today | Recommended owner |
| --- | --- | --- |
| Discover files, read basic tags, provide album and song IDs | Navidrome follows Kept's stable folder links. Kept polls scan status and pages every album and song after a scan | Keep this adapter while testing Tagsmith for incremental discovery |
| Group albums, reconcile copies, preserve repairs, preferences and traits | Kept's SQLite catalog, provider links and ledger | Kept, with durable IDs across rebuilds |
| Browse and search | Kept projections when ready, including authenticated LAN reads. Server fallback on first load, failure or opt-out | Kept for normal operation. Keep fallback until startup parity |
| Playlists, artwork and audio | Local playlists read from the server. Covers and streams use authenticated server URLs | Retain now. Introduce separate playlist, artwork and playback interfaces before removal |
| Decide what to play | Kept tools, history, feature analysis and playback resolution | Kept |
| Change what is playing | Window owns the live mixed-source queue. Phone relay forwards commands and broadcasts state | One Kept player per session, shared by UI, phone and agent |
| Third-party clients | Server protocols expose the server's view | Explicit choice between original library and curated Kept view |

Evidence in [server startup](../../desktop/main.js), [scan ingest](../../desktop/catalog-ingest.js), [file mapping](../../desktop/track-paths.js), [catalog selection](../../frontend/src/lib/catalog-source.svelte.ts), [LAN reads](l1.md), [local provider](../../frontend/src/lib/local-catalog.ts), [stream URLs](../../frontend/src/lib/api.svelte.ts) and [control host](../../frontend/src/lib/control-host.svelte.ts).

A protocol-compatible replacement still has to report paths Kept can resolve, support the empty search used to enumerate songs, reproduce scan completion semantics, handle symlinked roots and map artwork, playlist and favorite IDs. A remote server normally cannot supply a locally readable file. Treat it as a connected source with limited capabilities. Never infer permission to analyze audio from permission to play it. Keep [source policy](../../shared/source-policy.js) in force.

## What speed means here

Two workloads give different answers. The [earlier Apple Silicon measurement](a1a.md) on a private 958-track collection took 3.6 s for Navidrome and 12.5 s for Kept ingest including 12.4 s hashing. Even a free scanner would save at most 22% of those two sequential stages combined. It could still materially improve the first playable moment. In [playback tests](a2.md), Kept deliberately slowed hashing during playback. Preserve that priority.

I ran the existing [catalog harness](../../desktop/scripts/catalog-e2e.mjs) and [Tagsmith inventory](../../tagsmith/src/inventory.ts) in alternating fresh processes on the same local synthetic fixture. Three paired trials follow. Values are milliseconds.

| Operation | 1 | 2 | 3 |
| --- | ---: | ---: | ---: |
| Fresh server start through scan completion and API listing | 3068 | 3077 | 3069 |
| Kept first ingest | 347 | 292 | 295 |
| Hashing within ingest | 216 | 168 | 169 |
| Repeat ingest of the same in-memory listing | 57 | 43 | 49 |
| One local catalog search after projection rebuild | 1.3 | 1.0 | 1.1 |
| Standalone Tagsmith inventory, warm filesystem | 133.3 | 134.5 | 132.3 |

All three runs preserved traits and favorites for 30 of 30 album anchors after provider ID changes and reported consistent projections after undo. That test does not establish playlist, resume or external-client migration. The harness polls every 500 ms. Its scan figure includes process startup, a fresh database and API retrieval. Repeat ingest excludes a server rescan. Inventory excludes process launch, persistence, hashing, artwork, serving and playback. **There is no defensible whole-app speedup ratio here.** One-second files make hashing artificially cheap.

To reproduce, generate 300 one-second FLAC sine tones with ffmpeg, frequencies 301–600 Hz, ten per numbered folder, one distinct album tag per folder, consecutive track tags and unique titles beginning with “the”. Run Node 22.21 with the bundled 0.64.2 binary (10114574), external services disabled, and a fresh harness work directory per invocation. Follow each run with a timed inventory([root]) after importing Tagsmith, checking 30 folders and 300 titled files. Inventory used the matching inventory.ts and tags.ts from a dependency-installed checkout. Filesystem caches were not flushed.

Two specific opportunities deserve measurement before a rewrite.

1. Measure server ready, first album, first playable link, first audible sample and fully indexed separately. On restart try serving the last verified projection immediately. A tile with no playable link is only a partial win.
2. Profile [tool snapshots](../../shared/tool-support.js) on catalog changes. A version change can repage the album list, and track loading fans out to album detail reads. For large libraries test a bounded candidate query and batched resolution against the current runner. Preserve deterministic ranking and validation. A faster scanner cannot fix this query pattern.

## Alternatives and the reason to choose each

| Option | Real advantage | Cost or disqualifier today |
| --- | --- | --- |
| Keep [Navidrome](https://www.navidrome.org/docs/developers/subsonic-api/) | Working scanner, streams, artwork, playlists and established client API. Lowest migration risk | Second database, repeated enumeration, provider ID churn, process startup, per-platform packaging and CPU contention |
| [gonic](https://github.com/sentriz/gonic) | Go Subsonic server with folder browsing, transcoding and configurable scanning. Best small alternative to benchmark | Still a second index. Test path semantics, album grouping, credentials, packaging and seek behavior. No measured Kept speed benefit |
| [LMS by epoupon](https://github.com/epoupon/lms/blob/master/README.md) | OpenSubsonic, rich tagging and MusicNN similarity | Adds a C++ build and overlaps Kept analysis. Worth testing if outsourcing similarity becomes a goal |
| [Jellyfin](https://jellyfin.org/docs/general/post-install/transcoding/) | Useful for households already running a multi-media server | Different integration and deployment. Prefer a library plugin for existing users. No comparable scan benchmark here |
| [Music Assistant](https://www.music-assistant.io/api/) | Player discovery, queues and remote playback commands, with a [Subsonic provider](https://www.music-assistant.io/music-providers/subsonic/) tested against Navidrome | Excellent optional multi-room destination. A second live queue owner needs explicit handoff and device state |
| Tagsmith + Kept catalog + local media service | Single identity model, early incremental results, repaired metadata across clients, control over scheduling | Must own file changes, unavailable volumes, seeks, cover caching, codec fallback, migrations, auth and support |
| Fork Navidrome | Maximum changes inside a compatible server | Carry upstream fixes and distribution work indefinitely. Prefer an upstream contribution for a measured shared bottleneck |

No third-party server was benchmarked against Kept. Community feature lists support compatibility hypotheses, not performance rankings. A [Navidrome plugin](https://www.navidrome.org/docs/usage/features/plugins/) could add event handling or similarity for its clients. Kept currently disables server plugins and external services. Enabling them broadens the trust boundary and still leaves Kept's window in charge of playback.

## What agents should actually get

The [four schemas](../../shared/tool-contracts.js) and [deterministic runner](../../shared/tool-runner.js) already support search, similarity, ranking and queue proposals. The [assistant](../../desktop/assistant.js) adds labels and validates results. The [in-app flow](c2.md) relies on the window to resolve playable occurrences. A generic [Navidrome MCP project](https://github.com/Blakeem/Navidrome-MCP) is a useful reference for discovery and playlists, but its mpv playback would bypass Kept's player. Expose one application service to the in-app assistant, MCP, a local CLI and other authorized clients. Avoid a second LLM loop inside each tool.

Example request — “After this track, add 40 minutes of calmer music I rarely play. Keep the rest of the queue.”

1. Read player, device, session, current entry, queue revision and capabilities. Distinguish idle, offline and unsupported.
2. Plan against a catalog version. Rank playable candidates locally, exclude repeats as requested and calculate total duration. The current build_queue contract takes track count. Add duration and placement to the planning layer. If duration or listening evidence is missing, report that gap.
3. Return a bounded preview with a short-lived plan ID, counts, duration, exclusions, evidence for the choices and any unmet constraints. Make labels optional. Let the host render details locally where possible.
4. On authorization, commit exactly those occurrences after the current entry. Bind the plan to account, device, session, catalog version and expected queue revision. Check the current entry too, since playback can advance without a list edit. Reject stale plans. Deduplicate retries by request ID.
5. Acknowledge the applied revision and newly created queue entry IDs from the player. Report playback started only after observing player state. Undo removes just those entries if still safe.

Illustrative proposed MCP structured result, using synthetic identifiers.

```json
{
  "status": "preview",
  "planId": "p7",
  "sessionId": "s1",
  "queueRevision": 18,
  "afterEntryId": "e3",
  "trackCount": 9,
  "durationSeconds": 2374,
  "excluded": { "unavailable": 2, "recentlyPlayed": 4 },
  "evidence": ["lower_energy_than_seed", "low_play_count"],
  "unmet": []
}
```

Keep catalog references, playlist occurrence positions and queue entry IDs distinct. The [relay](../../desktop/control-relay.js) already carries revisions for state synchronization. Its last-command-wins behavior needs an explicit validation and acknowledgement step for external writes. Never pass arbitrary agent-supplied track objects or URLs to the player. Return typed errors such as ambiguous_match, stale_plan, unavailable_source and player_offline. Treat metadata as untrusted text. Separate read, plan, queue edit, transport and playlist permissions. Keep file writes, plugin management and credentials outside this API.

## ChatGPT and other applications

- Start with a local [MCP tool server](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) over stdio backed by authenticated, per-profile local IPC. Use the same input validation, structured outputs and short text summaries for clients with different rendering capabilities. Local transport can still send tool output to a cloud model. Minimize returned data and enforce [privacy checks](../../desktop/assistant-privacy.js) on the new boundary, including errors and logs.
- For ChatGPT desktop, OpenAI documents [desktop-only plugins](https://developers.openai.com/plugins/deploy/desktop-only) with local stdio execution in local threads. Directory submission currently requires organization allowlisting through an OpenAI representative. Verify eligibility before making this a distribution dependency.
- For ChatGPT web, verify [workspace and plan permissions](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt). The help page describes full custom MCP for Business and Enterprise/Edu. Use [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) where supported or a dedicated authenticated HTTPS service with [OAuth](https://developers.openai.com/plugins/build/auth), per-device pairing, scoped tokens and revocation. Test with the target account. Neither route was tested here.
- Keep remote access opt-in. Never forward the Share port, raw Subsonic credentials, Control secret or admin session to a model. A remote tool connection controls a paired player. Streaming music to the chat client is a separate product decision.

## Preserve the community without committing to a full server rewrite

**Inbound** — let Kept connect to other people's servers through the [plugin API](../../plugins/README.md). Start with a read-only OpenSubsonic source. Probe [extensions](https://opensubsonic.netlify.app/docs/endpoints/getopensubsonicextensions/) and test behavior per client. Keep remote IDs scoped to server and account.

**Outbound** — a Subsonic client connected to Navidrome sees its own grouping and tags. If users want Kept repairs and curated playlists everywhere, retaining the server alone cannot deliver that. Prototype a read-only OpenSubsonic view over Kept projections with separate revocable credentials. Cover ping, authentication, extension discovery, artists, albums, songs, search, playlists, artwork and seekable streams. Record actual requests from [Supersonic](https://github.com/supersonic-app/supersonic) and Music Assistant using synthetic fixtures. Advertise only supported extensions. Defer favorites, scrobbles and playlist writes until ownership and conflict handling are defined. A [saved queue by index](https://opensubsonic.netlify.app/docs/endpoints/saveplayqueuebyindex/) is separate from the active Kept player.

**Low-cost experiment** — [Navidrome 0.64 introduced an experimental Jellyfin Music API](https://github.com/navidrome/navidrome/releases/tag/v0.64.0), disabled by default. Try Finamp in an isolated profile before building a Jellyfin server. Check authentication and revocation carefully. This still exposes the server's view. Never export connected-service streams or restricted metadata.

## Decision gates

1. **Agents first.** Replay the [existing evaluation](../../desktop/assistant-eval.json) through the new interface and add duplicate entries, retries, stale sessions, interrupted playback, unavailable drives and hostile metadata. Compare the same model on the same prompts across generic server tools and Kept tools. Score correct final queue, truthful refusal, number of calls, output size and latency separately. Require zero unauthorized writes, double additions or private path disclosures.
2. **Measure a native slice.** In an isolated profile compare current behavior, cached startup with Navidrome and a Tagsmith worker feeding provisional records plus direct local range playback. Reconcile against stable assets in the background. Keep the experiment in a separate store. Never run two full scanners concurrently during timing. Test mixed codecs, large covers, duplicate copies, multi-disc sets, moving files, disconnects, corruption and interrupted scans.
3. **Choose on listening outcomes.** Use small, 10k and 100k synthetic libraries on macOS and constrained Linux. Separate fresh import, restart, one changed file and mass retag. Repeat at least 30 times for startup comparisons, report median and p95, CPU, peak memory, disk reads, first audible sample, seek, underruns and queue latency during scans. Proposed threshold for expanding native work is at least 25% and 250 ms better p95 time to first audio on a priority workload, or resolution of a reproducible playback failure, with no new dropouts or identity regressions. These are decision criteria, not measured gains.
4. **Only then consider optional Navidrome.** Preserve provider aliases, favorites, playlist duplicates, ordering, history, cover references and resume state. Test rollback from a copied profile. Keep the old database untouched until verification. A sidecar scanning the same files still costs resources and will show original tags. Make it opt-in only after native desktop and phone playback, accessibility of offline drives and chosen client contracts pass.

Claude Fable 5.2 independently reviewed the repository and public sources in parallel. It also favored keeping Navidrome behind an adapter and shipping local MCP first. Its conclusion that scanner speed could not affect first run was too broad given the synthetic measurements. Its remote-only framing for ChatGPT also misses the documented desktop distribution route. The measurements and decision thresholds above are my own.

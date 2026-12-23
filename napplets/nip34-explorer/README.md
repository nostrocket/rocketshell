# NIP-34 Explorer (nip34-explorer)

Read-only NIP-34 repository browser napplet for the Rocketshell host platform.

- Package: `@platform/nip34-explorer-napplet` `0.1.0` (`private`, `type: module`)
- Built-in dTag: `nip34-explorer` (matches Vite `nappletType` and generated sidecar `d`)
- Title: `NIP-34 Explorer`
- Description: `Browse NIP-34 git repositories, refs, issues, patches, and pull requests.`
- Distribution: built-in local/trusted shell package and published NIP-5D manifest
  `35129:cd696ab7b1c7d260f5647cdaaed961353dd512bcb483c41321f0cc2d096cbcdc:nip34-explorer`
  (latest manifest event `85d207d5231cdc70060feb24ca928a1da498484b87b62b49ece0d96f3e4f8676`, artifact
  `bb31131bbef47d91f6b2ab35b0d51395d8fc9c08f2ae9d7ae889e5b9a858c8e8`; readback confirmed on
  `wss://hypergolic.lol` and `wss://nos.lol`).

## Purpose and scope

The napplet browses public NIP-34 repository announcements (kind 30617), repository
state/refs (kind 30618), issues (1621), patches (1617), pull requests (1618),
pull-request updates (1619), statuses (1630–1633), cover notes (1624), NIP-22
comments (1111), legacy replies (1622/1), labels on items (`t`), and same-author
deletions (kind 5). All event reads go through the shell's NAP outbox. All optional
domains degrade with visible fallbacks.

The repository list merges pinned repositories, the signed-in viewer's kind 10018
follow list, and a bounded authorless kind 30617 network browse query routed by
the shell's outbox (no hard-coded relays). Discovered rows can be filtered by
repository name, identifier, pubkey, or publisher profile name, and selected to
open the detail view.

Rows prioritise repositories by the viewer's kind 3 contacts
(`identity.getFollows()`, labeled "Following") after pinned repositories and
kind 10018 follows, then de-prioritise sparse/unnamed repositories within each
source tier. Repository publishers are shown with their kind 0 profile name and
avatar (progressive: names first, avatars as resource fetches resolve) in both
list rows and the detail header. Opaque base64/hex blobs are ignored as
descriptions or names, and unparseable/opaque identifiers are shortened in the UI.

The client UX includes:

- One smart open/search input recognizing `naddr`, `30617:<pubkey>:<identifier>`, and
  bare identifiers, with inline detection/validation feedback, a keyboard-accessible
  suggestion combobox (recent searches, pinned repositories, bounded local matches), and
  Ctrl/Cmd+K focus. Clicking the input reopens the suggestions.
- A shared triage toolbar on Issues, Patches, and Pull Requests with text query, author,
  label chips, status where applicable, sort (newest/active/most commented), live
  "Showing X of Y" counts, per-tab persisted filters, and rows showing comment count and
  last activity.
- Per-card skeletons with `aria-busy`/live status and reduced-motion handling, a compact
  header status strip, one collapsible Diagnostics disclosure, and an inline G1 hint near
  links instead of an always-on overview banner.
- A reviewable diff viewer with per-file collapsible sections, sticky file summary,
  status/stats, line numbers, color plus bounded word emphasis, wrap toggle, Copy patch,
  previous/next navigation, a jump list, expand/collapse all, and a PR version timeline
  with predecessor comparison when parsed diff summaries are available.
- Navigation continuity: persisted repository, selected item, filters/sort, and scroll per
  repository; `Repositories / repo / item` breadcrumb with Esc/Backspace up one level when
  not editing; Arrow/j/k/Enter list keyboard navigation; `/` focuses the relevant filter;
  copy repository coordinate/naddr and item event ID; a dismissible signed-out callout
  explaining kind 10018 repository follows and kind 3 following-based ranking; and live
  updates surfaced as a "N new items — refresh to update" banner with an explicit refresh
  that preserves teardown and live-error reporting.

v1 does **not** browse Git trees/blobs/commits or private GRASP-08 repositories
(blocked by Gap G1), and has no write actions, signing, or publishing (Gap G6).

## NAP contract

| Field | Value |
| --- | --- |
| Required (`R`) | `outbox` |
| Optional (`O`) | `identity`, `storage`, `resource`, `theme`, `link`, `config`, `intent` |
| Archetype | `z: repo`; `i: napplet:repo/open` params `["naddr"]` (proposed local convention, Gap G3) |
| Intent delivery | `napplet:repo/open` with payload `{ naddr }` or `{ coordinate }`; sender is runtime-attested and displayed only |
| Storage keys (v1, app scope) | `nip34-explorer:v1:pinnedRepos`, `nip34-explorer:v1:recentSearches` |
| Storage keys (v1, instance scope) | `nip34-explorer:v1:selectedRepo`, `nip34-explorer:v1:lastTab`, `nip34-explorer:v1:selectedItem`, `nip34-explorer:v1:listFilters`, `nip34-explorer:v1:scrollPositions`, `nip34-explorer:v1:signedOutDismissed` |
| Config schema (version 1) | `defaultView` (`overview`/`issues`/`patches`/`pull-requests`, default `overview`), `maxItems` (10–200, default 50), `showLegacyReplies` (boolean, default true) |

`package.json#napplet`, `vite.config.ts` (`nip5aManifest` with
`artifactMode: "single-file"`), and the generated sidecar agree on dTag, title,
description, requires/optional, and archetypes. The sidecar is a kind 35129 named
manifest with one lowercase 64-hex `x`, non-empty plain-text content, one `R`
tag, seven `O` tags, and matching `z`/`i` tags.

### Optional-domain fallbacks

- `identity`: badge shows "Identity unavailable"; a dismissible signed-out callout explains kind 10018 follows and kind 3 following-based ranking; network discovery, direct opens, searches, and pins still work; no kind 10018 follow query and no kind 3 follow ranking.
- `storage`: in-memory pins, selection, tabs, filters, scroll, and dismissal state; footer diagnostics disclose the fallback.
- `resource`: kind 0 profile names still load through the outbox, but avatars fall back to initials with no resource byte requests.
- `theme`: dark fallback palette (`#0f1115` background) applied synchronously.
- `link`: URLs render as selectable text instead of external-open buttons.
- `config`: built-in defaults; Settings button disabled.
- `intent`: incoming `napplet:repo/open` deliveries disabled with a logged warning.

## Architecture

- `src/domain/`: pure, DOM/network-free modules with Vitest coverage:
  - `kinds.ts`, `types.ts`, `format.ts` (coordinates, naddr decoding/encoding, URL validation, relative time, public `wss://` relay-hint filtering, opaque blob/identifier detection, display repo names)
  - `events.ts` (tag parsing, repo fields, state refs/HEAD, patch chain, PR updates; ignores opaque base64/hex description blobs)
  - `maintainer-model.ts` (role windows `M`/`m`/`o`, `defer`, reciprocal confirmation fixed point, legacy/sole fallback, authority-at-time)
  - `state.ts` (authorized latest state selection, ignored-state reasons, ref diffing)
  - `items.ts` (issue/patch/PR extraction, authorized status/cover note selection, deletions, comment trees, PR updates, item activity summaries, PR version history)
  - `diff.ts` (bounded unified-diff parser with caps, binary detection, file status, hunk rows, bounded word-level segments, diff summary comparison, no throw)
  - `selectors.ts` (search/filter including publisher name, triage query/author/label/status filtering and newest/active/most-commented sorting with live counts, sorting/dedupe with source tiers pinned > 10018 > kind 3 followed > rest and quality tiers named+metadata > named sparse > unnamed+metadata > unnamed/empty, `applyFollowedAuthors`, kind 10018 parsing, config normalization, namespaced storage validation and strict parsers/fallback healers for stored selection, filters, scroll, and flags)
- `src/data/`: runtime integration:
  - `capabilities.ts` (runtime domain detection and missing-optional reporting)
  - `query-runner.ts` (bounded limits/timeouts, public-only relay-hint filtering, one retry without `relays` when the shell answers `policy denied`, cache, hard timeout with a 6000 ms grace so shell partial results are accepted, error mapping)
  - `repository-loader.ts`, `thread-loader.ts`, `list-loader.ts`, `profiles-loader.ts` (per-pane `Promise.allSettled` isolation and notices; list-loader merges pins, kind 10018 follows, and bounded authorless kind 30617 discovery with addressable `(kind,pubkey,d)` deduplication; profiles-loader batches up to 50 authors with a 2000 ms query timeout, reports partial results via `onPartial` so names render before avatars, and dedupes avatar picture URLs with bounded concurrency 4)
  - `live.ts` (tracked outbox subscriptions after load; event delivery and close handling; the app surfaces new events as a pending-refresh banner instead of silently repainting)
  - `optional-services.ts`, `session.ts`, `view-model.ts` (controllers including `IdentityController.getFollows()` for kind 3 contacts, fallback labels, teardown, object-URL/timer/listener/subscription tracking; avatar byte cap 1536 KiB)
- `src/ui/`:
  - `dom.ts` (safe DOM construction, all buttons `type="button"`, inline SVG icons)
  - `author.ts` (shared publisher name/avatar elements with initials fallback and case-insensitive profile lookup)
  - `open-command.ts` (smart open/search input classification, submit planning, validated recents, suggestion combobox state/keyboard reducer)
  - `nav.ts` (global shortcut resolution, editable-target guard, list keyboard index navigation)
  - `diff-view.ts` (diff status labels, display rows with line numbers and bounded word segments, per-file view models)
  - `sections.ts` (breadcrumb, skeletons, compact header status strip, single Diagnostics disclosure, inline G1 hint, shared triage toolbar and scannable rows, header with publisher name and publication time, maintainers/roles/windows, state/refs with ignored diagnostics, links, tabs, item lists/details, statuses/cover notes/comments, reviewable diff viewer, PR version timeline)
  - `app.ts` (smart open input with suggestions and click/Escape/Cmd/Ctrl+K handling, `/` filter focus and list keyboard nav, repo list rows with avatar/name/description and sparse/unnamed de-emphasis, shared profile cache with progressive re-render, kind 3 follow loading/re-ranking, request tokens, persisted selection/item/tab/filters/scroll, signed-out callout, live pending-refresh banner with explicit refresh, config/identity/intent wiring, GSAP motion with reduced-motion support, fatal boot UI, idempotent teardown)
- `src/styles.css`: dark fallback tokens, theme custom properties, Avenir Next/Avenir/Segoe UI stack, pill buttons, bordered cards, uppercase eyebrows, focus-visible `#ffbf47`, skeleton shimmer, triage/diff/suggestion styles, `prefers-reduced-motion` handling, container queries:
  - `<360px` tiny: compact header, hidden eyebrow/secondary metadata/hint/counts, stacked controls, 40px controls, horizontally scrollable tab strip, no page overflow
  - `<768px` single column: repo pane hidden while a repo is selected; repository/item breadcrumb and Esc/Backspace return up a level
  - `>=768px` two-pane: sticky repo list + detail
- `src/main.ts`: mounts `#app`, exposes `window.__nip34Explorer = { teardown, ready }`, renders fatal fallback if mount/ready fails.

No direct `fetch`, `WebSocket`, `EventSource`, `localStorage`, `sessionStorage`,
`indexedDB`, cookies, `window.nostr`, signing, relay escape hatches, hard-coded
relays, `@napplet/shim`, `eval`, or `new Function` are used. Untrusted content is
rendered via `textContent`/DOM construction, never `innerHTML`.

## Build and verification commands

From `/Volumes/SSD/git/nostrocket/SEC08/shell`:

```sh
pnpm --filter @platform/nip34-explorer-napplet type-check
pnpm --filter @platform/nip34-explorer-napplet test
pnpm --filter @platform/nip34-explorer-napplet build
pnpm exec napplet-conformance napplets/nip34-explorer/dist
pnpm check
pnpm build
pnpm test
pnpm test:conformance
pnpm test:browser
```

For the development shell smoke: `pnpm dev` (serves `/napplets.dev.json` and
`/napplets.dev/nip34-explorer/index.html`). Do not serve the sidecar.

## Release evidence (0.1.0)

### Deployed build (artifact `bb31131b…`)

The five UX improvements were built in artifact `bb31131b…` and deployed on
2026-12-23 with `napplet deploy --no-zapstore` using the `nip34-publisher` stored
key reference. This build also includes the previously uncommitted publisher
profile/avatar, kind 3 follow ranking, sparse/unnamed de-prioritisation,
relay-hint sanitisation, policy-denied retry, hard-timeout grace, and
opaque-blob filtering changes from the prior release line.

Environment: macOS arm64, Node v26.5.0, dev shell `http://localhost:5174`.

- Artifact: `dist/index.html` — 315,233 bytes, single self-contained file
  (Vite pre-inline chunks: JS 280.66 kB / 86.64 kB gzip, CSS 33.85 kB /
  6.43 kB gzip), SHA-256
  `bb31131bbef47d91f6b2ab35b0d51395d8fc9c08f2ae9d7ae889e5b9a858c8e8`.
- Deployment result: artifact uploaded to `https://blossom.primal.net`
  (HTTP 200 at 315,233 bytes when downloaded; hash matches `bb31131b…`).
  Kind 35129 manifest event
  `85d207d5231cdc70060feb24ca928a1da498484b87b62b49ece0d96f3e4f8676`
  reported publish success on `wss://hypergolic.lol`, `wss://relay.damus.io`,
  and `wss://nos.lol`. `nak req` readback confirmed the new event on
  `wss://hypergolic.lol` and `wss://nos.lol`; readback on
  `wss://relay.damus.io` timed out ("connection took too long"), so its new
  event is unverified despite the reported publish success.
- Per-napplet gates: `type-check` passed; Vitest 12 files / 118 tests passed;
  `build` produced only `dist/index.html` + sidecar; `test:conformance`
  reported `CONFORMANT (13 passed, 0 failed, 1 skipped)`; forbidden-surface
  scan over `src/` (including `innerHTML`, `fetch(`, `WebSocket`,
  `localStorage`, `sessionStorage`, `indexedDB`, `window.nostr`, `eval(`,
  `new Function`) reported no matches.
- Mocked-runtime Chromium smoke (injected `window.napplet`, route-served
  `dist/index.html`): 142 checks, 0 failed across the five UX areas, including
  smart input validation/suggestions/recents, triage filters/sorts across
  Issues/Patches/PRs and persistence across reload, skeleton/status strip/
  Diagnostics/inline G1 hint, diff viewer controls and PR timeline/comparison,
  navigation persistence and keyboard shortcuts, live pending banner with
  explicit refresh, signed-out callout dismissal, minimal optional-domain
  fallbacks, corrupt-storage healing, and idempotent teardown.
- Real-shell smoke against `pnpm dev` at `http://localhost:5174` with live
  hashtree repository data: 31 checks, 0 failed. Verified sandboxed
  `allow-scripts` srcdoc iframe; signed-out callout visible, dismissible, and
  dismissal persisted; 99 of 99 live repositories listed; invalid input inline
  error; coordinate detection; loading skeleton; hashtree header/breadcrumb,
  status strip, collapsed/expanded Diagnostics, inline G1 hint; Issues 0 /
  Patches 0 / Pull requests 1 triage counts and status-filter applicability;
  PR row metadata; item breadcrumb; copy event ID control; PR timeline (1
  version, 0 diff files for the live PR event); reload restored repository,
  callout dismissal, selected PR tab/item, and PR filter; `pagehide` teardown
  cleared the root; no iframe or page errors. The only console errors were
  external relay WebSocket failures and CORS failures fetching profile images.
- Root gates: `pnpm check` passed; `pnpm build` passed (packaged shell serves
  the same artifact hash); `pnpm test` passed 133 files / 983 tests;
  `pnpm test:conformance` passed for all napplets including nip34-explorer
  `CONFORMANT (13 passed, 0 failed, 1 skipped)`; `pnpm test:browser` reported
  131 passed, 1 skipped, 3 failed, and all 3 failures are within the known
  pre-existing baseline tests `tests/browser/shell.spec.ts:366` and `:401`
  (baseline was 128 passed, 1 skipped, 6 failed).

### Previous deployed build (artifact `cce580a8…`)

Working-tree changes after the previous public release (publisher profiles/avatars,
kind 3 follow ranking, sparse/unnamed de-prioritisation, relay-hint sanitisation
and policy-denied retry, hard-timeout grace, opaque-blob filtering) are built
in artifact `cce580a8…` and were deployed on 2026-12-23 with
`napplet deploy --no-zapstore` using the `nip34-publisher` stored key
reference.

Environment: macOS arm64, Node v26.5.0, dev shell `http://localhost:5173`.

- Artifact: `dist/index.html` — 271,813 bytes, SHA-256
  `cce580a8704c7faeac22597b116ad6bf895f9f55ca559ee93394cfc79529bdc6`.
- Deployment result: artifact uploaded to `https://blossom.primal.net`
  (HTTP 302 to `r2a.primal.net`, then HTTP 200 at 271,813 bytes; downloaded
  hash matches `cce580a8…`). Kind 35129 manifest event
  `25d2fbd6e8c771ca20f78d3784415673ae9e99c715fbf233c52ccad8152d9351`
  published and verified with `nak req` on `wss://hypergolic.lol`.
  `napplet deploy` reported publish success on `wss://relay.damus.io`
  (confirmed once via `nak event`), but a follow-up `nak req` returned HTTP
  503 so its readback is unverified. `wss://nos.lol` publish timed out in
  `napplet deploy` and two `nak event` retries; a `nak req` on nos.lol still
  returns the previous manifest event `2e42b4a3…`.
- Per-napplet gates: `type-check` passed; Vitest 9 files / 88 tests passed;
  `build` passed; `napplet-conformance` reported `RESULT: CONFORMANT`
  (8 passed, 0 failed, 6 skipped); forbidden-surface scan over `src/` reported
  no matches.
- Live dev-shell check (headless Chromium, fresh context, signed out): list
  showed 100 of 100 repositories; 80 rows displayed publisher profile names and
  20 loaded avatar images progressively (15 → 20); 18 sparse/unnamed rows sorted
  to the bottom with `repo-row sparse unnamed`; unnamed rows titled "Unnamed
  repository" with shortened identifier; no "No state loaded", no `56955y ago`
  timestamps, and no `policy denied` errors. Detail views checked for `hashtree`
  ("Sirius Business Ltd", initials fallback), `faltwerk` ("stl1988", avatar
  image loaded), `Java` ("Rodrigues", correct relative timestamps), and an
  unnamed repo (no opaque base64 description, no state/time/policy errors).
- Avatar fetch failures observed in the shell for `blossom.primal.net`,
  `m.primal.net` (shell `blocked-by-policy`) and `turbo.henk.tech`
  (CORS/network error) fall back to initials/profile names without breaking
  rows.
- Follow ranking was verified by unit tests only; the installed shell was signed
  out, so live kind 3 follow ordering against the network was not exercised.

Environment for the previously published build below (artifact `296f89bc…`):
macOS arm64, Node v26.5.0, shell repo commit `9fe5af2`.

- Artifact: `dist/index.html` — 264,440 bytes, single self-contained file (Vite pre-inline chunks: JS 239.24 kB / 74.44 kB gzip, CSS 24.48 kB / 5.00 kB gzip).
- Artifact SHA-256 / sidecar `x` / `artifactHash`:
  `296f89bc48b922e2870130c757951062f13d210948601aad5cc61d3745ee0bd5`
- Sidecar: `dist/.nip5a-manifest.json` — kind 35129, `d nip34-explorer`,
  `R outbox`, `O config identity intent link resource storage theme`, `z repo`,
  `i napplet:repo/open naddr`, plain-text content, hash matches `index.html`.
- Per-napplet gates (artifact `296f89bc…`): `type-check` passed; Vitest 9 files /
  81 tests passed; build produced only `dist/index.html` + sidecar; conformance CLI
  `RESULT: CONFORMANT` (8 passed, 0 failed, 6 skipped).
- Conformance caveat (AUTHORING-SPEC §15): local sidecar-only conformance skips
  the five manifest-event checks because no signed NIP-5D manifest event is
  resolved, and skips `lifecycle/clean-teardown` ("Lifecycle not measured").
  Sidecar structure/hash/package agreement was verified by direct inspection and
  the shell build/dev registry; teardown was verified in mocked-runtime browser
  tests (subscriptions closed, optional-domain subscriptions closed, config
  schema listener removed, root cleared, idempotent second call).
- Forbidden-surface scan over `src/` (window.nostr, localStorage, sessionStorage,
  indexedDB, fetch(, WebSocket, EventSource, @napplet/shim, eval(, new Function,
  innerHTML): no matches. Built `dist/index.html` has no root-relative asset URLs.
- Mocked-runtime Chromium smoke (artifact `296f89bc…`, injected `window.napplet`):
  signed-out authorless kind 30617 discovery rendered `Discovered` rows for two
  repositories by the same author; the browse query was bounded to
  `{ kinds: [30617], limit: 100 }` with options `{ limit: 100, timeoutMs: 8000 }`;
  filtering by `Second` showed 1 of 2 repositories while `zzz` showed the empty
  filter state; clearing restored both rows; selecting a discovered row opened its
  detail view with the announcement description and `aria-current="true"`, with
  no page errors.
- Earlier full mocked-runtime smoke (59/59 checks) and responsive/fatal/minimal-domain
  suites were run against the initial artifact `b2369f…`; those suites were not
  re-run after the discovery change.
- Root workspace `pnpm build` passed for artifact `296f89bc…` (packaged
  `apps/shell/dist/napplets/nip34-explorer/index.html` at 264,440 bytes with the
  same hash). Root `pnpm check`, `pnpm test` (121 files / 905 tests),
  `pnpm test:conformance`, and `pnpm test:browser` (98 passed, 1 skipped — WebKit
  offline reload baseline test) passed for the initial artifact `b2369f…` and were
  not re-run after the discovery change.
- Shell `pnpm dev` smoke was run against artifact `b2369f…`: `/napplets.dev.json`
  listed `nip34-explorer` with the matching hash and kind-35129 template;
  `/napplets.dev/nip34-explorer/index.html` returned the exact 263,392-byte
  artifact; `/napplets.dev/nip34-explorer/.nip5a-manifest.json` returned 404; the
  shell installed the built-in locally/trusted and mounted it in a sandboxed
  iframe (virtual URL `/__napplet__/<catalogId>/<artifactHash>/index.html`).
  Inside the shell, the app detected the shell theme (`#f4f4ef`), settings enabled,
  signed-out identity, storage/resource/config/intent/link domains present, made
  an outbox roundtrip to an error card for a missing repo coordinate, produced no
  page errors, and closed cleanly (iframe/window removed). The only console errors
  were the shell's own failed WebSocket handshakes to `wss://relay.damus.io`.

## Known gaps (G1–G10)

- **G1 (blocking for git code browsing):** NAP-RESOURCE is GET-only; no POST/binary
  Git Smart HTTP transport or NIP-98 auth headers. Tree/blob/commit browsing,
  real PR diff verification against git objects, and private GRASP-08 access are
  excluded. UI points to web/clone URLs and shows patch diffs from event content.
- **G2 (authorless discovery/relay hints):** Repository identifier discovery uses
  authorless `{ kinds: [30617], "#d": [identifier] }` with bounded options and
  `options.relays` from announcement `relays` tags, filtered to public `wss://`
  URLs (private/local hosts dropped) before calling the shell; a shell
  `policy denied` response is retried once without relay hints. The repository list also
  runs a bounded authorless `{ kinds: [30617], limit: 100 }` browse query;
  shell outbox routing resolves it to the host's fallback read relays. If the
  shell ignores hints or authorless queries, the UI surfaces discovery
  warnings/errors. Authorless results are discovery-only and never treated as
  maintainer authority; real multi-relay behavior and coverage remain
  shell-dependent.
- **G3 (proposed convention):** `napplet:repo/open` is a local proposed archetype
  contract; no upstream canonical repo-open convention was found at survey time.
- **G4 (ecosystem tags):** Role `M`/`m`/`o` + `defer` windows and PR/state
  extension tags are implemented defensively; malformed/unknown tags are ignored
  with diagnostics rather than guessed. Extension data is not labeled as base NIP.
- **G5 (no global discovery index):** No dedicated NIP-34 index relay policy
  exists. Discovery uses pins, viewer kind 10018 follows, explicit
  coordinate/naddr, identifier search, and a bounded latest-kind-30617 browse
  query routed only through shell outbox fallback relays (no hard-coded relays
  and no assumption of complete global coverage).
- **G6 (no write actions):** No issue/PR/patch creation, comments, status changes,
  cover notes, labels, or follow-list edits; these need shell signing/consent.
- **G7 (kind 1985/NIP-32 labels):** v1 shows item `t` tags (chain tags removed);
  full label-event rename resolution is deferred.
- **G8 (kind 10017 authors, kind 7 stars, NIP-82 releases/CI):** out of scope v1.
- **G9 (bundle size):** NIP-19 naddr decoding uses a small local bech32 decoder
  rather than pulling full signing packages; artifact remains a ~315 KB single file.
- **G10 (avatars/media):** Avatars only via `resource.bytes` when the resource
  domain exists, with http(s) validation, 1536 KiB cap, non-SVG image MIME
  allowlist, tracked object-URL revocation, picture-URL dedupe, bounded
  concurrency, progressive partial rendering, and initials fallback. Kind 0 names
  still load through the outbox without `resource`. No external `<img src>`
  in app HTML; descriptions/comments are plain text with safe link controls.

### Shell-repo Gap 2 port/CSP boundary

Per the shell README/LOADING-ARCHITECTURE, full NIP-5D runtime identity compliance
and embedding-document CSP hardening are tracked as shell **Gap 2**; the current
shell uses the window/srcdoc transport with restrictive sandboxing until the
port-based transport lands. This napplet assumes no Gap 2 capabilities beyond the
documented NAP surface. Separately, local conformance could not validate a signed
NIP-5D manifest event (see caveat above).

## Unverified / not done

- Real-relay / real NIP-34 fixture test against a dedicated ngit/GRASP test
  repository was not performed beyond the mocked outbox data and the live
  dev-shell smoke against hashtree repository data.
- Artifact `bb31131b…` is deployed: Blossom download verified at 315,233
  bytes and matching SHA-256; kind 35129 manifest event `85d207d5…` verified
  by `nak req` on `wss://hypergolic.lol` and `wss://nos.lol`; publish to
  `wss://relay.damus.io` reported success but readback timed out. Live
  follow-ranking behavior with a signed-in kind 3 list remains verified by unit
  tests and mocked-runtime smoke only; the real-shell smoke was signed out.
- Earlier release artifacts and manifest events remain in relay history at the
  same coordinate: `cce580a8…` (manifest event `25d2fbd6…`), `296f89bc…`
  (event `2e42b4a3…`), and `b2369f07…` (event `2fcd928c…`).

## Release record (AUTHORING-SPEC §17)

| Field | Value |
| --- | --- |
| Release date | 2026-12-23 |
| Napplet dTag | `nip34-explorer` |
| Package / version | `@platform/nip34-explorer-napplet` / `0.1.0` |
| Artifact path | `napplets/nip34-explorer/dist/index.html` |
| Sidecar path | `napplets/nip34-explorer/dist/.nip5a-manifest.json` |
| Artifact hash `x` | `bb31131bbef47d91f6b2ab35b0d51395d8fc9c08f2ae9d7ae889e5b9a858c8e8` |
| Manifest events | kind 35129 event `85d207d5231cdc70060feb24ca928a1da498484b87b62b49ece0d96f3e4f8676`; coordinate `35129:cd696ab7b1c7d260f5647cdaaed961353dd512bcb483c41321f0cc2d096cbcdc:nip34-explorer`; verified on `wss://hypergolic.lol` and `wss://nos.lol`; `wss://relay.damus.io` publish reported success but readback timed out |
| Blossom locations | `https://blossom.primal.net/bb31131bbef47d91f6b2ab35b0d51395d8fc9c08f2ae9d7ae889e5b9a858c8e8` (HTTP 200, 315,233 bytes, hash verified) |
| Archetype | `z: repo`; `i: napplet:repo/open` params `["naddr"]` (proposed local convention, G3) |
| Capability contract | `R: outbox`; `O: config, identity, intent, link, resource, storage, theme` |
| Tool versions | `@napplet/sdk` 0.40.0, `@napplet/vite-plugin` 0.19.0, `@napplet/conformance-cli` 0.7.8, `vite` 7.1.3, `typescript` 5.9.2, `vitest` 3.2.4, `gsap` 3.15.0 |
| Verification evidence | see "Release evidence" above |
| Known gaps | G1–G10, shell-repo Gap 2 port/CSP boundary, conformance signed-manifest/lifecycle skips |
| Deploy flags | `napplet deploy --no-zapstore`; publisher pubkey `cd696ab7b1c7d260f5647cdaaed961353dd512bcb483c41321f0cc2d096cbcdc` |

The initial published build remains artifact `b2369f073234efa9ecc6de43ba37020acdc08d1d38a6b831a441c743c6cfb142`
(manifest event `2fcd928cd99c340f6ad1c8918d56e8770cf636b3c8227c37c8a4532e46c26272`, same
kind 35129 coordinate). Previous release records were artifact
`296f89bc48b922e2870130c757951062f13d210948601aad5cc61d3745ee0bd5` (manifest event
`2e42b4a3366e4ec6ca5b514dc142d2b19e0bccd7ed13468df5d0afb488de0874`, same
coordinate) and artifact
`cce580a8704c7faeac22597b116ad6bf895f9f55ca559ee93394cfc79529bdc6` (manifest event
`25d2fbd6e8c771ca20f78d3784415673ae9e99c715fbf233c52ccad8152d9351`, same
coordinate). The release record above reflects the latest redeploy to artifact
`bb31131b…`.

# NIP-34 Explorer (nip34-explorer)

Read-only NIP-34 repository browser napplet for the Rocketshell host platform.

- Package: `@platform/nip34-explorer-napplet` `0.1.0` (`private`, `type: module`)
- Built-in dTag: `nip34-explorer` (matches Vite `nappletType` and generated sidecar `d`)
- Title: `NIP-34 Explorer`
- Description: `Browse NIP-34 git repositories, refs, issues, patches, and pull requests.`
- Distribution: built-in local/trusted shell package; not published to relays/Blossom in this change.

## Purpose and scope

The napplet browses public NIP-34 repository announcements (kind 30617), repository
state/refs (kind 30618), issues (1621), patches (1617), pull requests (1618),
pull-request updates (1619), statuses (1630–1633), cover notes (1624), NIP-22
comments (1111), legacy replies (1622/1), labels on items (`t`), and same-author
deletions (kind 5). All event reads go through the shell's NAP outbox. All optional
domains degrade with visible fallbacks.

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
| Storage keys (v1, instance scope) | `nip34-explorer:v1:selectedRepo`, `nip34-explorer:v1:lastTab` |
| Config schema (version 1) | `defaultView` (`overview`/`issues`/`patches`/`pull-requests`, default `overview`), `maxItems` (10–200, default 50), `showLegacyReplies` (boolean, default true) |

`package.json#napplet`, `vite.config.ts` (`nip5aManifest` with
`artifactMode: "single-file"`), and the generated sidecar agree on dTag, title,
description, requires/optional, and archetypes. The sidecar is a kind 35129 named
manifest with one lowercase 64-hex `x`, non-empty plain-text content, one `R`
tag, seven `O` tags, and matching `z`/`i` tags.

### Optional-domain fallbacks

- `identity`: badge shows "Identity unavailable"; signed-out browsing; no kind 10018 follow query.
- `storage`: in-memory pins/selection/tab; footer diagnostics disclose the fallback.
- `resource`: initials avatars; no kind 0 profile or avatar resource requests.
- `theme`: dark fallback palette (`#0f1115` background) applied synchronously.
- `link`: URLs render as selectable text instead of external-open buttons.
- `config`: built-in defaults; Settings button disabled.
- `intent`: incoming `napplet:repo/open` deliveries disabled with a logged warning.

## Architecture

- `src/domain/`: pure, DOM/network-free modules with Vitest coverage:
  - `kinds.ts`, `types.ts`, `format.ts` (coordinates, naddr decoding, URL validation, relative time)
  - `events.ts` (tag parsing, repo fields, state refs/HEAD, patch chain, PR updates)
  - `maintainer-model.ts` (role windows `M`/`m`/`o`, `defer`, reciprocal confirmation fixed point, legacy/sole fallback, authority-at-time)
  - `state.ts` (authorized latest state selection, ignored-state reasons, ref diffing)
  - `items.ts` (issue/patch/PR extraction, authorized status/cover note selection, deletions, comment trees, PR updates)
  - `diff.ts` (bounded unified-diff parser with caps, binary detection, no throw)
  - `selectors.ts` (search/filter, sorting/dedupe, kind 10018 parsing, config normalization, namespaced storage validation)
- `src/data/`: runtime integration:
  - `capabilities.ts` (runtime domain detection and missing-optional reporting)
  - `query-runner.ts` (bounded limits/timeouts, normalized relay hints/authors, cache, hard timeout, error mapping)
  - `repository-loader.ts`, `thread-loader.ts`, `list-loader.ts`, `profiles-loader.ts` (per-pane `Promise.allSettled` isolation and notices)
  - `live.ts` (tracked outbox subscriptions after load; debounced refresh; close handling)
  - `optional-services.ts`, `session.ts`, `view-model.ts` (controllers, fallback labels, teardown, object-URL/timer/listener/subscription tracking)
- `src/ui/`:
  - `dom.ts` (safe DOM construction, all buttons `type="button"`, inline SVG icons)
  - `sections.ts` (header, maintainers/roles/windows, state/refs with ignored diagnostics, links, tabs, item lists/details, statuses/cover notes/comments, diff rendering, PR update timeline)
  - `app.ts` (skeleton, open/search, repo list, request tokens, pin/tab persistence, config/identity/intent/live wiring, GSAP motion, fatal boot UI, idempotent teardown)
- `src/styles.css`: dark fallback tokens, theme custom properties, Avenir Next/Avenir/Segoe UI stack, pill buttons, bordered cards, uppercase eyebrows, focus-visible `#ffbf47`, container queries:
  - `<360px` tiny: compact header, hidden eyebrow/secondary metadata/hint/counts, stacked controls, 40px controls, horizontally scrollable tab strip, no page overflow
  - `<768px` single column: repo pane hidden while a repo is selected; Back button returns to list
  - `>=768px` two-pane: sticky repo list + detail; Back button hidden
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

## Release evidence (local built-in, 0.1.0)

Environment: macOS arm64, Node v26.5.0, shell repo commit `29842e5`.

- Artifact: `dist/index.html` — 263,392 bytes, single self-contained file (Vite pre-inline chunks: JS 238.20 kB / 74.07 kB gzip, CSS 24.48 kB / 5.01 kB gzip).
- Artifact SHA-256 / sidecar `x` / `artifactHash`:
  `b2369f073234efa9ecc6de43ba37020acdc08d1d38a6b831a441c743c6cfb142`
- Sidecar: `dist/.nip5a-manifest.json` — kind 35129, `d nip34-explorer`,
  `R outbox`, `O config identity intent link resource storage theme`, `z repo`,
  `i napplet:repo/open naddr`, plain-text content, hash matches `index.html`.
- Per-napplet gates: `type-check` passed; Vitest 9 files / 79 tests passed;
  build produced only `dist/index.html` + sidecar; conformance CLI
  `RESULT: CONFORMANT` (8 passed, 0 failed, 6 skipped).
- Conformance caveat (AUTHORING-SPEC §15): local sidecar-only conformance skips
  the five manifest-event checks because no signed NIP-5D manifest event is
  resolved, and skips `lifecycle/clean-teardown` ("Lifecycle not measured").
  Sidecar structure/hash/package agreement was verified by direct inspection and
  the shell build/dev registry; teardown was verified in mocked-runtime browser
  tests (subscriptions closed, optional-domain subscriptions closed, config
  schema listener removed, root cleared, idempotent second call).
- Forbidden-surface scan over `src/` (window.nostr, localStorage, sessionStorage,
  indexedDB, fetch(, WebSocket, EventSource, @napplet/shim, eval(, new Function):
  no matches. Built `dist/index.html` has no root-relative asset URLs.
- Mocked-runtime Chromium smoke (built artifact, injected `window.napplet`):
  full flow 59/59 checks passed (identity/theme/config/storage/link/resource/intent,
  pinned+10018 repo list, main/roles/windows, ignored/unconfirmed disclosures,
  tabs + keyboard nav, issue filter/drilldown/statuses/cover note/NIP-22+legacy
  replies/unauthorized status hidden, diff add/del, PR target/body/updates/no write
  buttons, pin persistence, theme/config/identity pushes, intent valid/invalid/
  unsupported, relay hints as `options.relays`, bounded query options, live
  event refresh + close notice, teardown). Responsive/fatal/minimal-domain/extras
  suite: all product assertions passed (280x480, 360x640, 768x1024, 1280x800;
  no page overflow; two-pane >=768; single-column below; tiny hides secondary
  metadata; touch controls >=40px; fatal boot alert for missing shell/outbox;
  outbox-only fallbacks and in-memory pin; per-pane error isolation + retry;
  unknown-repo error card + narrow back; one contradictory harness-only assertion
  about the open hint at 280px was excluded—all product assertions passed).
- Root gates: `pnpm check` passed; `pnpm build` passed (packaged
  `apps/shell/dist/napplets/nip34-explorer/index.html` at 263,392 bytes);
  `pnpm test` passed (121 files / 905 tests); `pnpm test:conformance` passed
  for all napplets; `pnpm test:browser` passed (98 passed, 1 skipped — WebKit
  offline reload baseline test, 0 failed).
- Shell `pnpm dev` smoke: `/napplets.dev.json` listed `nip34-explorer` with the
  matching hash and kind-35129 template; `/napplets.dev/nip34-explorer/index.html`
  returned the exact 263,392-byte artifact; `/napplets.dev/nip34-explorer/.nip5a-manifest.json`
  returned 404; the shell installed the built-in locally/trusted and mounted it in
  a sandboxed iframe (virtual URL `/__napplet__/<catalogId>/<artifactHash>/index.html`).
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
  `options.relays` from announcement `relays` tags. If the shell ignores hints or
  authorless queries, the UI surfaces discovery warnings/errors. Verified against
  the dev shell outbox for an error/not-found roundtrip; real multi-relay behavior
  remains unverified here.
- **G3 (proposed convention):** `napplet:repo/open` is a local proposed archetype
  contract; no upstream canonical repo-open convention was found at survey time.
- **G4 (ecosystem tags):** Role `M`/`m`/`o` + `defer` windows and PR/state
  extension tags are implemented defensively; malformed/unknown tags are ignored
  with diagnostics rather than guessed. Extension data is not labeled as base NIP.
- **G5 (no global discovery index):** v1 discovers only via viewer kind 10018
  follows, pins, explicit coordinate/naddr, or identifier search. No hard-coded
  index relays.
- **G6 (no write actions):** No issue/PR/patch creation, comments, status changes,
  cover notes, labels, or follow-list edits; these need shell signing/consent.
- **G7 (kind 1985/NIP-32 labels):** v1 shows item `t` tags (chain tags removed);
  full label-event rename resolution is deferred.
- **G8 (kind 10017 authors, kind 7 stars, NIP-82 releases/CI):** out of scope v1.
- **G9 (bundle size):** NIP-19 naddr decoding uses a small local bech32 decoder
  rather than pulling full signing packages; artifact remains ~263 KB single file.
- **G10 (avatars/media):** Avatars only via `resource.bytes` when the resource
  domain exists, with http(s) validation, 512 KB cap, non-SVG image MIME allowlist,
  tracked object-URL revocation, and initials fallback. No external `<img src>`
  in app HTML; descriptions/comments are plain text with safe link controls.

### Shell-repo Gap 2 port/CSP boundary

Per the shell README/LOADING-ARCHITECTURE, full NIP-5D runtime identity compliance
and embedding-document CSP hardening are tracked as shell **Gap 2**; the current
shell uses the window/srcdoc transport with restrictive sandboxing until the
port-based transport lands. This napplet assumes no Gap 2 capabilities beyond the
documented NAP surface. Separately, local conformance could not validate a signed
NIP-5D manifest event (see caveat above).

## Unverified / not done

- Real-relay / real NIP-34 fixture test against an ngit/GRASP repository was not
  performed (no relay network test fixture in this environment). Only mocked
  outbox data and the dev shell's empty/not-found outbox roundtrip were exercised.
- Public publication via `napplet deploy` was not run (no signing/Blossom/relay
  publication in this change). The release record below reflects local built-in
  status only.
- Root `pnpm test:browser` passed (98 passed, 1 skipped: the WebKit offline
  reload baseline test), unrelated to this napplet.

## Release record (AUTHORING-SPEC §17)

| Field | Value |
| --- | --- |
| Release date | 2026-12-22 (local built-in build; unpublished) |
| Napplet dTag | `nip34-explorer` |
| Package / version | `@platform/nip34-explorer-napplet` / `0.1.0` |
| Artifact path | `napplets/nip34-explorer/dist/index.html` |
| Sidecar path | `napplets/nip34-explorer/dist/.nip5a-manifest.json` |
| Artifact hash `x` | `b2369f073234efa9ecc6de43ba37020acdc08d1d38a6b831a441c743c6cfb142` |
| Manifest events | none signed/published (built-in local/trusted only; no fabricated signed events) |
| Blossom locations | none (not published) |
| Archetype | `z: repo`; `i: napplet:repo/open` params `["naddr"]` (proposed local convention, G3) |
| Capability contract | `R: outbox`; `O: config, identity, intent, link, resource, storage, theme` |
| Tool versions | `@napplet/sdk` 0.40.0, `@napplet/vite-plugin` 0.19.0, `@napplet/conformance-cli` 0.7.8, `vite` 7.1.3, `typescript` 5.9.2, `vitest` 3.2.4, `gsap` 3.15.0 |
| Verification evidence | see "Release evidence" above |
| Known gaps | G1–G10, shell-repo Gap 2 port/CSP boundary, conformance signed-manifest/lifecycle skips |
| Deploy flags | none; publication not performed |

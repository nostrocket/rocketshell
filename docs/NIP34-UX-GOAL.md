# Goal: Improve NIP-34 Explorer user experience

Implement the five UX improvements below in `napplets/nip34-explorer`, verify
them end to end, publish the new artifact through the configured NIP-5D deploy
flow, and report the manifest coordinate and evidence needed for testing and
acceptance.

## Objective

1. Simplify opening and searching for repositories with one smart input and
   visible recent/pinned suggestions.
2. Give Issues, Patches, and Pull Requests a consistent triage toolbar and
   scannable rows.
3. Reduce detail-view noise and replace text loading states with stable
   skeletons and a compact status strip.
4. Make patch and pull-request diffs reviewable (per-file grouping, stats,
   navigation, line numbers, copy).
5. Preserve navigation context across reloads and make repository/item state
   keyboard-navigable and shareable.

All five are client-side UX changes. Do **not** add or change protocol fields,
event tags, archetype conventions, NAP domains, or manifest `R`/`O`
declarations. The manifest contract stays:

- Required (`R`): `outbox`
- Optional (`O`): `config`, `identity`, `intent`, `link`, `resource`, `storage`, `theme`
- Archetype: `z: repo`; `i: napplet:repo/open` params `["naddr"]` (existing
  local convention G3, unchanged)

## Publication target and acceptance coordinate

- Manifest coordinate (stable across redeploys):
  `35129:cd696ab7b1c7d260f5647cdaaed961353dd512bcb483c41321f0cc2d096cbcdc:nip34-explorer`
- Publisher pubkey:
  `cd696ab7b1c7d260f5647cdaaed961353dd512bcb483c41321f0cc2d096cbcdc`
- Previous artifact hash `x`:
  `cce580a8704c7faeac22597b116ad6bf895f9f55ca559ee93394cfc79529bdc6`
- Deploy project config: `napplets/nip34-explorer/.napplet/config.yaml`
  (sourceDir `dist`, relays `wss://hypergolic.lol`, `wss://relay.damus.io`,
  `wss://nos.lol`, Blossom `https://blossom.primal.net`, signing key
  reference `nip34-publisher`).

A publish is accepted only if the new kind 35129 named manifest event is
readable at the coordinate above on at least one configured relay, and the
single artifact hash `x` matches both the published sidecar and the bytes
served by the recorded Blossom location.

## Local context and baseline

- Read `AGENTS.md`, `napplets/AGENTS.md`, `napplets/AUTHORING-SPEC.md`,
  `napplets/nip34-explorer/README.md`, and the existing goal docs in
  `docs/` before editing.
- The working tree may already contain uncommitted NIP-34 and repository
  changes from the current published state. Inspect `git status` and
  `git diff` first and preserve existing work; do not discard or overwrite
  unrelated changes.
- Record baseline results before editing. Run `pnpm --filter
  @platform/nip34-explorer-napplet type-check`, `test`, and `build`, plus
  the repository suite listed below. Compare failure sets after the change
  and report pre-existing failures separately instead of broadening scope.
- Relevant current code:
  - `src/ui/app.ts` (open/search bar, list mode, settings, persistence,
    intent handling, live/render orchestration)
  - `src/ui/sections.ts` (tabs, repo header, issues/patches/PR panels, item
    detail, refs, comments, diff rendering)
  - `src/ui/author.ts`, `src/ui/dom.ts`, `src/styles.css`
  - `src/domain/selectors.ts`, `src/domain/diff.ts`, `src/domain/items.ts`,
    `src/domain/format.ts`
  - `src/data/` loaders and `src/data/session.ts`

## Requirements

### 1. Single smart open/search entry

Current behavior: `Open` and `Search by identifier` are separate actions; a
bare identifier submitted with `Open` is rejected with an instruction to use
the other button; recent searches render only in the welcome state.

Implement:

- One primary input + action that automatically recognizes `naddr`,
  `30617:<pubkey>:<identifier>`, and bare identifiers, and performs the
  correct open or search operation on submit/Enter/click.
- Inline, accessible feedback showing the detected input kind and validation
  errors; preserve clear errors for malformed input.
- A suggestion popover/combobox reachable from the input containing existing
  recent identifier searches (validated with the existing storage helpers),
  pinned repositories, and bounded local matches while typing. Keyboard
  support for Arrow keys, Enter, and Escape; buttons remain `type="button"`
  and no native form submission is introduced.
- Shortcut to focus the open/search input (use `Ctrl+K` / `Cmd+K`; do not
  collide with the list filter shortcut in requirement 5).
- Existing `napplet:repo/open` intent delivery continues to work unchanged.

Acceptance checks:

- Pasting an naddr, a full coordinate, or a bare identifier into the single
  input and pressing Enter reaches the correct result with no "use the other
  button" dead end.
- Invalid input is announced and does not trigger a query.
- Recent searches and pinned repos appear as suggestions and selecting one
  works with pointer and Enter.
- Tests cover recognition/result mapping and keyboard behavior.

### 2. Consistent triage toolbar for Issues, Patches, and Pull Requests

Current behavior: only the Issues panel has status filtering, text search,
and "Showing X of Y" counts; Patches and PRs render unfiltered, unsorted
lists.

Implement:

- One shared list toolbar used by all three panels with: text query, author
  filter, label chips/filter, status filter (apply where the item kind has
  status data), sort options (newest, recently active, most commented), and a
  live "Showing X of Y" count.
- Per-tab filter/sort state persisted in instance-scoped storage using new
  validated, namespaced `nip34-explorer:v1:` keys with strict parsing and
  safe fallback when invalid (follow existing storage validation patterns).
- Row metadata: comment count and last-activity time alongside existing
  author/time/status/label/commit metadata; keep rows keyboard-activatable
  and accessible.
- Empty-filter states distinguish "no items" from "no matches"; preserve
  existing error/retry behavior and debounced text input.
- Extend domain selector tests for filtering, sorting, counts, and persisted
  value parsing/normalization.

Acceptance checks:

- Each of Issues, Patches, and Pull Requests can filter by text, author,
  label, and applicable status, sort in all three orders, and displays the
  correct X of Y count.
- Filter/sort state survives a reload of the same repo and tab; corrupt stored
  values fall back safely and are logged.
- All controls are labeled and operable with keyboard only.

### 3. Calmer detail view and stable loading states

Current behavior: detail panes stack raw "Loading ..." text, per-pane
notices, `Not loaded` badges, multiple diagnostics disclosures, and an
always-visible overview notice about missing file browsing (Gap G1).

Implement:

- Per-card loading skeletons (or equivalent stable placeholders) that avoid
  layout jumps while preserving `aria-busy`/live status for screen readers,
  including reduced-motion behavior.
- One compact status strip in the repository header (confirmed maintainers,
  state freshness/authority, issue/PR counts) and one collapsible Diagnostics
  disclosure containing ignored-state/authority/other technical warnings.
  Failures and fallback reasons must still be visible and specific; do not
  hide errors.
- Replace the always-on overview G1 apology banner with a concise inline hint
  near the web/clone links (or omit when links are present), keeping the
  read-only limitation discoverable.
- Motion must follow `AGENTS.md`: use GSAP for UI animation/transitions
  where technically possible; respect `prefers-reduced-motion`.

Acceptance checks:

- Loading a repository shows skeleton rows/cards without major reflow and
  announces loading state; errors/retries remain reachable.
- Diagnostics are collapsed by default and expand to show the existing
  ignored/unconfirmed/authority information.
- Overview is not dominated by the G1 banner; web/clone links remain easy to
  find and use with the `link` domain or safe fallback.

### 4. Reviewable patch and pull-request diff viewer

Current behavior: unified diffs are parsed with caps but rendered flat.

Implement:

- Per-file collapsible diff sections with a sticky/file summary showing
  added/deleted line counts; file header includes path and change status
  (added/modified/deleted/renamed/binary) as supported by the existing
  parser.
- Line numbers in the diff view, color-coded additions/deletions, intra-line
  or word-level emphasis for changed lines where bounded, a wrap toggle,
  and a "Copy patch" action using the existing copy/toast mechanism.
- File navigation: previous/next file, jump-to-file list, and expand/collapse
  all files for larger patches.
- Pull-request update timeline distinguishes versions and allows comparing a
  later revision against its predecessor where the existing parsed chunks
  make that possible; if a comparison cannot be derived safely from current
  parsed data, show the per-version diff instead of inventing data.
- Keep parser safety: bounded file/line/byte caps, binary/oversized
  indicators, no throwing on malformed patches, `textContent`/DOM building
  only (never `innerHTML`).
- Add/extend `diff.ts` and UI-facing tests for grouping, stats, truncation,
  binary, and malformed input.

Acceptance checks:

- A multi-file patch renders grouped, numbered, colored diffs with working
  wrap toggle, copy, collapse/expand, and prev/next file navigation.
- Oversized/binary/malformed diffs remain bounded and clearly labeled.
- PR detail shows predecessor comparison or per-version diffs without
  fabrication.

### 5. Navigation continuity, keyboard control, and sharing

Current behavior: repository selection and last tab persist, but selected
item, filters, and scroll position do not; separate Back buttons rather than
a breadcrumb; no list keyboard navigation; deep-link copying is limited to a
coordinate; signed-out status is only an "Identity unavailable" badge; live
updates repaint silently.

Implement:

- Persist the selected item, active list filters/sort, and scroll position
  per repository (instance-scoped storage, validated and namespaced), restoring
  them on reload. Clear or ignore stale values safely.
- Breadcrumb navigation (`Repositories / repo / item`) in place of stacked
  Back buttons (on desktop and mobile), with `Esc`/`Backspace` going up one
  level when focus is not in an editable field. Keep the existing mobile
  single-column layout and the `<768px` back behavior working.
- Keyboard navigation in the repository list and item lists (Arrow keys or
  `j`/`k`, `Enter` to open); `/` focuses the relevant list filter without
  clashing with open/search shortcut.
- Copy actions: copy the repository coordinate/naddr and, for items, the
  item's event ID (and existing readable reference values only). Do **not**
  invent new URL schemes, archetype conventions, or protocol fields.
- Signed-out callout: dismissible, one-line notice explaining that signing in
  unlocks kind 10018 repo follows and kind 3 following-based ranking; persist
  dismissal instance-scoped. Keep working when `identity` is absent.
- Live updates: when a background refresh adds items, show a "N new items —
  refresh" affordance (or equivalent) instead of silently replacing what the
  user is reading; preserve existing subscription teardown and live error
  notices.

Acceptance checks:

- Reload restores repo, tab, selected item, filters, sort, and scroll where
  valid; stale data does not break the view.
- Breadcrumb and `Esc`/`Backspace` navigation work; keyboard-only users can
  move through repo/item lists, open items, and focus filters.
- Copy actions produce the expected coordinate/naddr or event ID via the
  existing clipboard mechanism and report success/failure.
- Signed-out and minimal-domain states remain functional; live updates are
  announced and require an explicit refresh action.

## Constraints

- Follow `AGENTS.md` and `napplets/AGENTS.md` exactly: static browser-only
  deployment; no backend, serverless functions, or environment variables; no
  direct `fetch`, `WebSocket`, `localStorage`, `sessionStorage`,
  `indexedDB`, `window.nostr`, hard-coded relays, `eval`, or
  `new Function`; render untrusted content via `textContent`/DOM only.
- Stay inside the napplet boundary: only public `@napplet/sdk` and NAP/global
  contract surfaces; never import shell/host code. Do not change `R`/`O`
  declarations or sidecar metadata; keep `package.json#napplet`, Vite config,
  and generated sidecar in agreement.
- Optional domains (`identity`, `storage`, `resource`, `theme`, `link`,
  `config`, `intent`) must keep their documented visible fallbacks. Any new
  storage usage must degrade in-memory when `storage` is unavailable and
  disclose the fallback as existing code does.
- Error handling: every `catch` binds the error and reports/logs with
  operation-specific context or shows a useful UI error; never swallow
  silently or use context-free `.catch(() => fallback)`.
- UI style: match the existing NIP-34 Explorer tokens/components and built-in
  napplet patterns; keep the current accessibility baseline (labels, focus
  visible, keyboard operation, ARIA roles/states, responsive container
  queries, mobile single-column).
- Use GSAP for motion/transitions where technically possible.
- Never weaken, skip, or delete existing tests to make the change pass; add
  regression coverage for each improvement. Follow the Applesauce rules only
  if Applesauce code is touched (this napplet does not use Applesauce).
- Do not activate `crush-bugs` unless explicitly requested.

## Verification

1. Focused checks:
   - `pnpm --filter @platform/nip34-explorer-napplet type-check`
   - `pnpm --filter @platform/nip34-explorer-napplet test`
   - `pnpm --filter @platform/nip34-explorer-napplet build`
   - `pnpm --filter @platform/nip34-explorer-napplet test:conformance`
     (or `pnpm exec napplet-conformance napplets/nip34-explorer/dist`) and
     require `RESULT: CONFORMANT`; note any skipped signed-manifest/lifecycle
     checks accurately rather than claiming they passed.
   - Forbidden-surface scan over `src/` returns no new matches.
   - Confirm `dist/index.html` is a single self-contained artifact and
     `dist/.nip5a-manifest.json` `x` equals `sha256(dist/index.html)`.
2. Repository gates from the root, per the verification recipe in
   `AGENTS.md`: `pnpm check`, `pnpm test`, `pnpm test:conformance`,
   `pnpm test:browser`, `pnpm build`. Report known baseline browser failures
   separately and do not modify unrelated tests.
3. Real-shell smoke: run the dev/packaged shell flow described in the README,
   open the napplet in the sandboxed shell, and verify:
   - all five improvements against at least one real repository if network is
     available, plus deterministic mocked outbox fixtures otherwise;
   - signed-out state, signed-in state if available, missing optional domains
     fallback, teardown on close, and clean reload;
   - pointer and Enter-key activation in the sandbox (no native form submit),
     no page errors, no unhandled rejections, no leaked subscriptions/object
     URLs/listeners.
4. Update `napplets/nip34-explorer/README.md` only where behavior, shortcuts,
   storage keys, or acceptance evidence changed, including any new instance
   storage keys under the v1 namespaced list.

## Publication

1. Publish only after all gates above pass. Build the final artifact first so
   the single `dist/index.html` and sidecar are current.
2. From `napplets/nip34-explorer`, publish with the existing configured
   signing flow, for example:
   `napplet deploy --no-zapstore` (match the previous release process; keep
   `--no-zapstore` because `zapstore.enabled` is false in the project
   config). Use the configured `nip34-publisher` key reference. Never put
   secrets in source, HTML, metadata, or logs. If the signer/key reference is
   unavailable or a relay rejects the publish, stop and report the blocker;
   do not fabricate manifest events or claim verification that was not
   performed.
3. Verify the published manifest and artifact:
   - read back the latest kind 35129 named manifest event for `d
     nip34-explorer` and publisher
     `cd696ab7b1c7d260f5647cdaaed961353dd512bcb483c41321f0cc2d096cbcdc`
     on the configured relays (for example with `nak req`) and confirm its
     single `x`, `R`/`O`, `z`/`i`, `d`, and content;
   - download the artifact from the recorded Blossom location, verify HTTP
     200 and byte size, and confirm SHA-256 equals the manifest `x` and
     `dist/index.html`;
   - record which relays confirmed the new event and which failed or timed
     out (do not report unverified relays as confirmed).
4. Update the README release evidence/release record with the new artifact
   hash, sidecar hash, manifest event ID, coordinate, Blossom locations,
   relay verification status, verification commands/results, and remaining
   known gaps or baseline failures.

## Commit and handoff

- Commit completed changes with the repository format
  `problem: <affected subject> <undesirable condition or missing capability>`
  (subject under 70 characters), push directly to `main` (no branches), and
  include the required `Cost-USD` and `Cost-BTC` trailers produced by the
  `commit-token-cost` skill after all required checks pass.
- Keep unrelated existing worktree changes out of the commit.
- Final report must include:
  - the manifest coordinate for testing and acceptance:
    `35129:cd696ab7b1c7d260f5647cdaaed961353dd512bcb483c41321f0cc2d096cbcdc:nip34-explorer`
  - new manifest event ID, artifact hash `x`, sidecar path, Blossom URL(s),
    and relay readback status;
  - what changed for each of the five requirements;
  - exact test/conformance/build results (including baseline failures and any
    skipped checks);
  - how to open the published napplet through a compatible NIP-5D shell for
    acceptance testing, plus brief acceptance steps for each improvement;
  - any unverified behavior or remaining gaps.

## Testing and acceptance checklist (for the reviewer)

1. Resolve/inspect the kind 35129 manifest at the coordinate above and load
   the napplet through a compatible shell (or the local dev shell with the
   built artifact) in a fresh sandboxed window.
2. Open/search: enter an naddr, a coordinate, and a bare identifier; confirm
   each resolves from the single input; open the suggestion popover and test
   pointer + Enter + Escape.
3. Triage: on a repo with multiple items, filter/sort each of Issues, Patches,
   and Pull Requests, check "Showing X of Y", reload and confirm state
   restoration.
4. Detail/loading: watch initial repository load for skeleton stability and
   no major reflow; expand Diagnostics; confirm errors remain actionable.
5. Diff: open a multi-file patch/PR, test collapse, line numbers, wrap, copy,
   prev/next file, jump list, and a large/binary patch.
6. Navigation: use breadcrumb and `Esc`/`Backspace`, keyboard through lists,
   `/` filter focus, `Ctrl/Cmd+K` open/search focus, reload restore, copy
   coordinate/event ID, signed-out callout dismissal, and live-update refresh
   affordance.

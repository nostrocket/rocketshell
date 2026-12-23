# Goal: Improve Rocketshell user experience

Implement the shell UX improvements below end to end and verify them in the
real shell. This is a shell-owned UI/workflow goal, with a final napplet-owned
UX baseline task. It adds no protocol behavior: do not change event kinds or
tags, manifest fields, manifest `R`/`O` declarations, NAP domains, wire
envelopes, or capability semantics. If any requirement appears to need a new
protocol value, stop that item, follow the upstream-specification rule in
`AGENTS.md`, and report the standards gap instead of inventing a local
convention.

## Objective

1. Make every installed napplet discoverable and launchable without knowing a
   protocol coordinate: a keyboard command palette, a visible launcher for all
   installed napplets, and a useful empty-workspace state.
2. Make identity, verification, and publish/open feedback clear and trustworthy:
   explain the active identity kind, show verification steps and provenance, add
   a shell toast/live-region channel, and remove dead controls.
3. Complete shell preferences with an installed-apps surface, keyboard-shortcut
   reference, and a clear signed-out connection affordance.
4. Improve window workspace ergonomics: keyboard window switching, show
   desktop/restore, undo close, an actionable screen-nav mini-Exposé, and a
   touch-friendly stacked layout on narrow viewports.
5. Document one napplet UX acceptance bar in `napplets/AUTHORING-SPEC.md` and
   bring the remaining built-in napplets up to it.

## Current state (evidence)

- The menu bar exposes only three of eight built-ins:
  `#new-rocket-trigger` opens `create-rocket`, `#rockets-viewer-trigger` opens
  `nostrocket-state`, and `#dag-viewer-trigger` opens
  `navigate-problem-tree` (`apps/shell/index.html`, `apps/shell/src/main.ts`).
  `discover-rockets`, `nip34-explorer`, `problem-composer`,
  `request-merits`, and `view-problem` are reachable only through a
  coordinate, an intent from another napplet, or a deep link.
- `BrowserPlatform.dockLaunchers()` (`apps/shell/src/platform.ts`) already
  returns every active installation as a launcher with readable title, icon,
  initial, and built-in flag (`apps/shell/src/dock-launchers.ts`), but it is
  only used to look up those three menu actions.
- Spotlight (`#spotlight-panel`, `#napplet-loader`, `#coordinate`) accepts a
  single coordinate and has no catalog, recents, suggestions, or action search.
  It already supports `⌘K`/`Ctrl+K` and `Escape` (`main.ts`).
- An empty workspace shows nothing: `#windows:empty { display: none; }`
  (`apps/shell/src/style.css`).
- The profile popover contains two "coming soon" stubs (Profile, Help with
  `data-stub`) and clicking "Not connected" implicitly tries NIP-07 then
  ephemeral fallback (`apps/shell/src/preferred-account.ts`).
- Loading a napplet reports one line in `#loader-status` with an indeterminate
  `#loader-progress` bar; no step breakdown, relay outcomes, or provenance
  badge is shown.
- Preferences has only Appearance, Relays, and Media servers tabs
  (`SETTINGS_TABS` in `apps/shell/src/settings-view.ts`).
- `#screen-nav` previews are visual thumbnails with minimal interaction and
  accessible names; window session restore/geometry already exists
  (`apps/shell/src/open-napplets-store.ts`, `widget-layout.ts`).
- Narrow-viewport CSS keeps desktop window chrome; toolbar controls are
  `1.7rem` and only coarse-pointer resize handles were enlarged
  (`style.css`).

## Local context and baseline

- Read `AGENTS.md`, `README.md`, `packages/platform-contract/README.md`,
  `napplets/AGENTS.md`, and `napplets/AUTHORING-SPEC.md` before editing.
- The working tree may contain unrelated in-progress NIP-34 work. Inspect
  `git status` and `git diff` first, preserve existing work, and keep
  unrelated changes out of commits.
- Record baseline results before editing with the verification recipe:
  `CI=true pnpm install --frozen-lockfile`, then `pnpm check`, `pnpm test`,
  `pnpm test:conformance`, `pnpm test:browser`, and `pnpm build`.
  Treat failures already present on clean `main` (including the known
  browser-test baseline documented in `AGENTS.md`) as baseline failures and
  report them separately; do not weaken unrelated tests.
- Relevant shell files: `apps/shell/index.html`, `apps/shell/src/main.ts`,
  `apps/shell/src/style.css`, `platform.ts`, `dock-launchers.ts`,
  `open-napplets-store.ts`, `widget-layout.ts`, `menu-window-activation.ts`,
  `settings-view.ts`, `napplet-settings-modal.ts`, `signed-events-view.ts`,
  `napplet-console-view.ts`, `window-motion.ts`, `outbox-consent.ts`,
  `upload-consent.ts`, `preferred-account.ts`, `hard-reset.ts`.
- Relevant tests: `apps/shell/src/*.test.ts` (notably
  `menu-bar.test.ts`, `dock-launchers.test.ts`,
  `open-napplets-store.test.ts`, `widget-layout.test.ts`,
  `settings-view.test.ts`, `napplet-settings-modal.test.ts`),
  `tests/browser/shell.spec.ts`, `tests/browser/nip5d-transport.spec.ts`.

## Requirements

### 1. Command palette (extend Spotlight)

Current behavior: Spotlight accepts one raw coordinate and nothing else.

Implement:
- A command palette on the existing `⌘K`/`Ctrl+K` shortcut (and spotlight
  trigger) that lists, in clearly grouped sections:
  - open windows (focus/restore the chosen window);
  - all installed napplets from `platform.dockLaunchers()` (icon + title);
  - recent successfully opened napplets/coordinates stored locally in shell
    UI storage with bounded size and a clear/remove affordance;
  - shell actions (New Rocket, View Rockets, Problem Tracker, Preferences,
    toggle theme, open signed events, open napplet console, hard reset).
- A single input that still accepts a pasted NIP-5D coordinate (`naddr` or
  `kind:pubkey:identifier`) and routes it through the existing verified
  manifest-resolution/install/open path with its existing status, progress,
  and error behavior. Do not duplicate or bypass manifest verification.
- Keyboard and pointer operation: `ArrowUp`/`ArrowDown` move the active
  option, `Enter` activates, `Escape` closes and restores focus, pointer
  hover/click activates. Use proper combobox/listbox semantics
  (`role="combobox"`, `aria-expanded`, `aria-activedescendant`,
  `aria-controls`) and announce result counts/errors through a live region.
- Keep the `napplet` query-parameter deep-link path working unchanged.
- Motion via GSAP with existing `prefers-reduced-motion` handling; keep the
  panel usable on narrow viewports.

Acceptance checks:
- `⌘K` opens the palette, typing filters across groups, and all four groups
  are reachable by keyboard and pointer.
- Pasting an `naddr`, a coordinate, and a malformed coordinate still gives
  the same success/error outcomes as today.
- Selecting an installed napplet opens it through the existing
  `openInstalled`/loader path; selecting an open window focuses it without
  changing geometry or visibility.
- No page errors or unhandled rejections; focus returns on escape/close.

### 2. Visible launcher for every installed napplet

Current behavior: the menu bar only has three Rocketshell-specific buttons.

Implement:
- Add a launcher surface (menu-bar entry + popover/dock, or equivalent) that
  renders every installed napplet from `platform.dockLaunchers()` with its
  icon, title, and built-in/remote hint, falls back to the initial when there
  is no embedded favicon, and is keyboard operable with `aria` names.
- Refresh the launcher list when installations change or the palette opens;
  handle `dockLaunchers()` failures with an inline error instead of a silent
  empty list.
- Preserve the hard UI requirement: the user profile/avatar menu stays the
  leftmost item in the menu bar; no icon, indicator, or control may appear to
  its left. Extend `menu-bar.test.ts` to keep enforcing this.

Acceptance checks:
- Every built-in napplet in the registry can be opened by pointer and by
  keyboard from the shell without typing a coordinate.
- Profile trigger remains the first element in the menu bar.

### 3. Empty-workspace first-run state

Current behavior: with no open windows, `#windows` is hidden and the page is
blank below the menu bar.

Implement:
- Render an accessible empty state inside `#windows` when no windows exist:
  a short explanation of Rocketshell/Nostrocket and the primary paths (start
  with New Rocket, open the command palette with the platform-appropriate
  shortcut label, View Rockets, browse all apps).
- Provide working buttons for those paths using the same open/launcher logic
  as the palette.
- Hide the empty state as soon as a window exists; keep it out of the way of
  window layout/drag/snap and session persistence.
- Style with existing theme tokens (light/dark/system) and reduced-motion-safe
  GSAP entrance.

Acceptance checks:
- Fresh profile with no saved session shows the empty state; opening any
  window hides it; closing the last window shows it again (without breaking
  restore of other sessions).
- Its actions open the intended destinations and the shortcut label matches
  the real shortcut.

### 4. Identity clarity and dead-control removal

Current behavior: "Not connected" triggers implicit extension/ephemeral
connection and the profile popover has two disabled "coming soon" stubs.

Implement:
- Make the active identity kind explicit in the profile trigger and popover:
  extension signer, ephemeral local identity, or not connected. For an
  ephemeral identity, state briefly what that means for publishing and
  persistence.
- Keep the existing connect-extension / connect-ephemeral / sign-out behavior
  and the preferred-account flow, but surface which path was taken and any
  failure message in an announced status region.
- Remove the Profile and Help "coming soon" stubs or replace them with real
  shell actions that use only existing platform surfaces; no dead or
  aria-disabled placeholder controls remain.

Acceptance checks:
- Signed-out, extension, and ephemeral states have distinct visible and
  screen-reader-readable labels and no dead buttons.
- Connection failure leaves the previous state intact and announces the error.

### 5. Verification steps and provenance

Current behavior: napplet loading is a single status line and indeterminate
bar; opened windows do not indicate provenance.

Implement:
- While opening or installing a coordinate napplet, show the existing stages as
  visible steps (resolve manifest → verify manifest → fetch artifact → verify
  artifact hash → open) with per-step state derived from real work, and a
  concise summary of relay attempts/timeouts where the platform exposes them.
  Do not fabricate progress for steps that have not completed; failures must
  identify the failing step and preserve the actionable error text.
- Add a provenance indicator in the napplet window toolbar derived from
  verified platform records: built-in trusted-local versus remote
  manifest-verified, with a short author/pubkey hint and accessible
  description. Never label unverified data as verified.
- Do not change manifest resolution, signature verification, hash
  verification, CSP, or transport behavior; presentation only.

Acceptance checks:
- Successful built-in and remote opens show accurate provenance; a failed
  signature/hash/network open never shows a verified label and leaves a clear
  error state.
- Step state corresponds to real progress (no fake timers).

### 6. Shell feedback channel (toast/live region)

Current behavior: results and failures surface in distant panels or the menu
status only.

Implement:
- Add a shell-owned, accessible toast/live-region channel (polite for success,
  assertive/alert for errors) for short-lived results such as napplet
  open/close failures, launcher/registry errors, preferences save failures,
  and publish/upload completion notices.
- Non-blocking, dismissible, paused on focus/hover, no duplicate spam; GSAP
  enter/exit motion with reduced-motion bypass.
- Keep signing/upload consent dialogs as the blocking confirmation step and
  keep the signed-events panel and napplet console working as today.

Acceptance checks:
- Triggered notifications appear, are announced once, can be dismissed, and
  auto-dismiss without removing focus.
- Existing consent dialogs still block until confirmed.

### 7. Preferences completeness

Current behavior: Preferences has Appearance, Relays, and Media servers only.

Implement:
- Add an "Installed apps" tab that lists active installations (title,
  built-in/remote provenance, short description) and displays declared
  required and optional domains from the verified manifest in plain language.
  Provide remove/reset only through existing shell/package-store APIs with an
  explicit confirmation that explains consequences for open windows; do not
  add new protocol semantics or backend calls.
- Add a "Shortcuts" tab listing the actual implemented keyboard shortcuts
  (palette, escape/close, window switching/show desktop, any others added),
  with platform-appropriate modifier labels.
- Replace the hidden signed-out gate in the relay/media lists with a clear
  connect-identity affordance/status while keeping the list editors'
  behavior when connected.
- Keep tab roles, keyboard navigation, and theme-token styling consistent
  with existing settings tabs.

Acceptance checks:
- Each tab is reachable by keyboard and pointer, persists no protocol state,
  and reflects changes (e.g. sign-in/out) without a reload.
- Removing an app updates the installed-apps list and launcher/palette on
  next open and does not corrupt stored sessions.

### 8. Window workspace keyboard controls and undo close

Current behavior: windows are pointer-focused; closing removes the window
without an in-session way back.

Implement:
- Add keyboard window switching (focus next/previous open window), show
  desktop/restore all, and undo for the most recent window close within the
  session. Choose shortcuts that do not steal typing from focused napplet
  iframes; document them in the Shortcuts tab and any help text.
- Reuse the existing window manager and `open-napplets-store` session model
  so restored windows keep order, visibility, and grid geometry.
- Keep window invocation/visibility/focus/replacement/layout as separate
  behaviors; do not infer one from another.

Acceptance checks:
- Switching and show/restore work with caller and target both visible; closing
  and undoing preserves visibility and grid coordinates across refresh.
- Real-shell regression coverage asserts order, visibility, and grid
  coordinates for window placement/persistence changes.

### 9. Screen-nav mini-Exposé

Current behavior: `#screen-nav` previews open screens with minimal detail.

Implement:
- Make each preview an accessible control that identifies the window title and
  active state, focuses/shows the window on click and Enter/Space, and updates
  as windows open/close/focus/hide.
- Show hidden windows distinctly with a restore affordance; keep the strip
  hidden when no windows are open and usable on narrow viewports.

Acceptance checks:
- Keyboard and pointer focusing from the strip matches the window manager's
  state; hidden windows can be restored without altering geometry.

### 10. Narrow-viewport stacked windows and touch targets

Current behavior: narrow viewports keep draggable desktop windows with small
toolbar controls.

Implement:
- At the narrow breakpoint, render windows in a single-column stacked flow
  with full-width toolbars/actions and comfortable touch targets (at least
  40px, consistent with existing touch-target fixes). Keep window operations
  (close, fullscreen, focus) available; avoid drag/resize interactions that
  cannot work reliably on touch.
- Preserve per-profile layout persistence (`widget-layout.ts`) and session
  restore; keep the compact `#profile-menu-label` behavior and palette
  usability.
- Use existing CSS/GSAP patterns; no JS layout hacks that fight the grid.

Acceptance checks:
- At narrow width, open windows stack in one column, controls meet target
  sizes, closing/focusing works, and refresh restores visibility and order.
- Wide layouts and existing grid profiles are unchanged.

### 11. Napplet UX acceptance bar

Current behavior: `docs/NIP34-UX-GOAL.md` describes a strong bar for one app;
other built-ins vary.

Implement:
- Add a concise UX acceptance checklist to `napplets/AUTHORING-SPEC.md`
  covering: skeletons or stable loading states instead of raw text; explicit
  empty and actionable error states; no dead-end inputs; keyboard reachability
  and visible focus; shareable/deep-linkable state where the app has
  navigation; touch targets; and theme-token styling.
- Audit the remaining built-ins against it and fix UI/presentation gaps,
  prioritizing the form-heavy `problem-composer`, `request-merits`, and
  `view-problem`, then reviewing `create-rocket`, `discover-rockets`,
  `navigate-problem-tree`, and `nostrocket-state`.
- Changes must be napplet-owned under `napplets/<dTag>/`, use only public
  `@napplet/sdk`/NAP/platform-contract surfaces, keep manifests, `R`/`O`
  declarations, and event/tag behavior unchanged, and rebuild each changed
  napplet so the sidecar and artifact hash stay consistent.
- Do not import shell source into napplets or add napplet-specific behavior to
  the shell. Follow `AGENTS.md` boundary rules for any shell-contract need.

Acceptance checks:
- `pnpm test:conformance` passes for every changed napplet.
- Documented checklist items are verified per changed built-in (manual and
  focused tests where the app has a test suite).

## Constraints

- No protocol-facing changes: no new or changed event kinds, tags, manifest
  fields, `R`/`O` declarations, NAP domains, wire envelopes, permission
  tokens, or capability semantics. Presentation/UI only; cite governing specs
  if an existing protocol behavior is referenced.
- Respect host/application ownership: shell UI in `apps/shell/` and shared
  host code in `packages/`; napplet UI only under `napplets/<dTag>/` using
  public packages. Never bypass the manifest/gateway/platform contract or
  share mutable state across the boundary.
- Keep the user profile/avatar menu leftmost in the menu bar.
- Use GSAP for motion/animation/transitions; honor `prefers-reduced-motion`
  everywhere new motion is added.
- Static browser-deployable assets only; no backend, native host services, or
  environment variables.
- Support light, dark, and system themes using existing tokens.
- Keep behavior of intent dispatch, window visibility, focus, replacement, and
  layout separate; do not change more than requested.
- Window-placement changes require real-shell regression coverage with caller
  and target visible plus refresh preservation of order, visibility, and grid
  coordinates; constant-only assertions and mocked dispatch success are not
  sufficient.
- Do not activate `crush-bugs`. For any Applesauce-related work, follow the
  repository `applesauce` skill, MCP, functional-style, and single-`EventStore`
  rules.
- Preserve existing tests; update assertions only where the requested UX
  intentionally changes tested behavior (for example empty-state visibility or
  new menu controls), and never weaken unrelated baseline tests.

## Execution plan

### Phase 0 — Baseline and map

1. Run the verification recipe and record baseline failure sets as described
   above.
2. Inspect the current shell UI, window manager, session store, settings, and
   test fixtures; identify reusable platform APIs (`dockLaunchers`,
   `openInstalled`, `installAndOpen`, `windows` methods, package store) before
   inventing new abstraction.
3. Start with unit-tested pure helpers for palette ranking/filtering, empty
   state conditions, shortcut parsing, and window-switcher ordering before
   wiring DOM.

### Phase 1 — P0 discoverability

Implement requirements 1–3 (command palette, visible launcher, empty-workspace
state), plus unit and real-shell browser coverage. Keep the coordinate loader
working after the Spotlight refactor.

### Phase 2 — Trust, feedback, and preferences

Implement requirements 4–7 (identity clarity/dead controls, verification
steps/provenance, toast/live-region channel, settings tabs). Reuse existing
platform records for provenance/domains; do not introduce new protocol fields.

### Phase 3 — Window workspace ergonomics

Implement requirements 8–10 (keyboard switching/undo close, mini-Exposé,
narrow-viewport stacked layout and touch targets) with real-shell persistence
and geometry tests.

### Phase 4 — Napplet UX bar

Document the checklist (requirement 11), audit and update the remaining
built-ins, rebuild artifacts, and run manifest-enabled conformance.

### Phase 5 — Verify and hand off

1. Run the full verification recipe and compare against baseline.
2. Exercise each UX path in the real shell: palette keyboard/pointer, launcher,
   empty state, identity states, simulated open failure/provenance, toast
   announcements/dismissal, settings tabs, window switch/restore/undo/refresh,
   screen-nav, narrow viewport, and changed built-ins.
3. Update `README.md` and relevant docs only where behavior, shortcuts, or
   user-facing surfaces changed.
4. Commit focused changes per repository rules; keep unrelated worktree
   changes out.

## Verification

- Full recipe from the repository root:
  `CI=true pnpm install --frozen-lockfile`, Playwright browser install if
  needed, `pnpm check`, `pnpm test`, `pnpm test:conformance`,
  `pnpm test:browser`, `pnpm build`.
- Focused unit runs with `pnpm exec vitest run <path>`.
- Real-shell browser tests must cover: command palette open/filter/keyboard
  activation including coordinate error; every installed napplet launchable;
  empty state show/hide; provenance and failed-open labeling; toast
  announcement/dismissal; settings tabs and app removal/reset; window
  switch/show-desktop/undo-close with refresh restore (order, visibility, grid
  coordinates); screen-nav focus/restore; narrow-viewport stacked layout and
  control sizes.
- Report exact results, baseline failures separately, and anything unverified.

## Commit and handoff

- Commit completed changes with the repository format
  `problem: <affected subject> <undesirable condition or missing capability>`
  (subject under 70 characters), push directly to `main` (no branches), and
  include both `Cost-USD` and `Cost-BTC` trailers produced by the repository
  `commit-token-cost` skill after all required checks pass.
- Keep each commit focused on one logical change and never include unrelated
  worktree changes.
- Final report must list: what changed for each numbered requirement; exact
  test/conformance/build results including baseline failures; screenshots or
  concrete verification evidence where useful; any remaining gaps or
  unverified behavior; and any napplet artifacts rebuilt with their sidecar
  status.

## Testing and acceptance checklist (for the reviewer)

1. Palette: press `⌘K`/`Ctrl+K`; navigate groups with arrows, open a window,
   open an installed napplet, run a shell action, paste a good and a bad
   coordinate; confirm Escape restores focus.
2. Launcher: open every built-in from the shell with mouse and keyboard;
   confirm the profile menu is still the leftmost menu-bar item.
3. First run: clear shell storage, confirm the empty state and its actions;
   open and close all windows and confirm transitions.
4. Identity: inspect signed-out, extension, and ephemeral states; confirm no
   "coming soon" dead controls and announced connection errors.
5. Verification/provenance: open a built-in and a remote napplet if available;
   force a failure (invalid coordinate or offline) and confirm no verified
   label and an actionable step error.
6. Feedback: trigger success and error toasts; confirm live-region
   announcement, dismissal, and that consent dialogs still block.
7. Preferences: visit every tab; inspect installed apps/domains; remove/reset
   an app with confirmation and verify launcher/palette update; check shortcut
   labels.
8. Windows: use keyboard switch, show desktop/restore, close and undo, refresh
   and confirm order/visibility/grid geometry match.
9. Screen nav: focus and restore via the preview strip with pointer and
   keyboard.
10. Mobile: narrow the viewport, verify stacked windows, 40px targets, palette
    and toolbar usability, and refresh persistence.
11. Napplets: verify changed built-ins have skeletons/stable loading, clear
    empty/error states, keyboard reachability, and shareable state where
    applicable, with conformance passing.

# Goal: Add formal-verification conformance to the shell

Use the independent Lean 4 formal model at
https://github.com/nostrocket/Nostr-Applet-Protocol-Formal-Verification
to add independent runtime conformance coverage, re-audit the living NIP-5D/NAP
texts, and populate the repository conformance register. The model is an oracle
and audit aid, not a normative specification or a runtime dependency.

## Objective

1. Re-audit this shell against the current living NIP-5D and NAP texts using the
   model's conformance matrices and numbered modelling decisions as an independent
   checklist.
2. Add a test-only behavioral conformance layer that replays selected model traces
   against the real shell runtime/host path and compares observable protocol
   outcomes, not model bookkeeping.
3. Add real-iframe NIP-5D bootstrap/transport regression tests for the model's
   newest invariants, including the reachable-port scan and failed WebRTC lock.
4. Create/maintain the checked-in conformance register required by `AGENTS.md`,
   covering upstream deviations, local-only non-standard choices, model decisions,
   and any skipped or unsupported formal-trace checks.
5. Add pinned, optional Lean-model verification outside the hot PR gate while
   keeping the existing manifest-enabled conformance and Pages deploy gate intact.

## Inputs and pinned references

- Formal repository: `https://github.com/nostrocket/Nostr-Applet-Protocol-Formal-Verification`
  - Pinned commit: `0ffc82f59adba7de8e7aaa94bcebad8d1be79628` (2026-12-17).
  - License: MPL-2.0; preserve license and attribution for any copied/derived
    fixtures or documents.
  - Read `README.md`, `lean/README.md`, `lean/conformance/README.md`,
    `lean/Napplet/Host.lean`, `lean/OracleMain.lean`, `lean/Napplet/Oracle.lean`,
    `lean/scripts/check_bootstrap_lock.py`, and the relevant `lean/traces/*.ndjson`.
  - The model proves a design, not this shell or SDK. Browser sandbox/CSP/port
    source guarantees and cryptography are assumptions, not proofs.
  - The model's numbered modelling decisions are candidate clarifications/local
    choices where upstream is silent or contradictory; never present them as
    upstream standards.
- NIP-5D PR #2303: verify the current live head and text before implementing. The
  head observed while writing this goal is `c56ab13d448b9995db58885813e9901569a96218`.
- NAP specs: verify each governing text and its merged/open/draft state at
  `https://github.com/napplet/naps`; the formal repo's table records the revisions
  it followed, but upstream wins when they disagree.
- Local context: `AGENTS.md`, `README.md`, `docs/NAP-SPEC-GAPS.md`,
  `docs/NAP-PARITY-GOAL.md`, `scripts/manifest-conformance.mjs`,
  `tests/browser/shell.spec.ts`, and the installed `@kehto/*` / `@napplet/*`
  package sources.
- Record baseline results before editing. Compare failure sets after changes;
  report pre-existing failures separately instead of broadening scope.

## Ground rules

- Follow `AGENTS.md`: no backend, no environment variables for app configuration,
  static browser deployment only, and a strict shell/napplet boundary.
- Do not edit installed `node_modules` or `@kehto/*` bundles. Dependency-owned
  gaps require a sanctioned dependency update or a shell-owned adapter/interposition;
  otherwise document the blocker with affected clauses and an upstream proposal.
- Do not invent protocol fields, tags, error codes, or wildcard/capability semantics.
  Every protocol-facing change must cite its governing upstream source URL/PR/commit
  and the specific requirement.
- Do not weaken or skip tests/conformance checks without a conformance-register entry.
- Pin exact `@napplet/*`, `@kehto/*`, and conformance-tooling versions. Upgrading them
  requires reviewing the baseline diff and rerunning manifest-enabled conformance.
- Do not activate `crush-bugs` unless explicitly requested. If Applesauce code is
  touched, follow the repository applesauce skill and MCP rules.
- Keep unrelated worktree changes out of commits; preserve the user/authors' existing
  work.

## Execution plan

### Phase 0 — Baseline and inventory

1. Run the full verification recipe on the current tree and record baseline results:
   `CI=true pnpm install --frozen-lockfile`, Playwright browser install for
   chromium/firefox/webkit, `node scripts/install-conformance-browser.mjs`, then
   `pnpm check`, `pnpm test`, `pnpm test:conformance`, `pnpm test:browser`, `pnpm build`.
2. Check out or fetch the formal repository at the pinned commit into a temporary
   analysis location (do not add a git submodule or vendored runtime dependency).
3. Map the formal conformance matrices and traces to the domains this shell actually
   exposes and to the open items in `docs/NAP-SPEC-GAPS.md` (`C-02`, `ST-02`, `R-03`,
   `M-05`, plus any newer drift against current upstream text).
4. Identify the existing register/status documents and decide the single canonical
   conformance register path (for example `docs/CONFORMANCE-REGISTER.md`).

### Phase 1 — Re-audit and conformance register

1. Compare every applicable row of `lean/conformance/NIP-5D.md` and
   `lean/conformance/NAP-*.md` with our implementation, tests, and gap log. Verify
   cited upstream statements against the current living texts; do not copy stale
   assumptions.
2. Update stale repository citations/docs in the same change where they contradict
   current upstream. Do not implement model-only choices as standard behavior.
3. Create/update the single checked-in conformance register with at least:
   - affected spec clause and upstream URL/commit;
   - reason, owner, and removal condition for every known deviation;
   - separate local-only/non-standard conventions;
   - dispositions for model optional behaviours and any unsupported/unexposed domain;
   - explicit entries for weakened/skipped checks (none should be added without one).
4. Reconcile `docs/NAP-SPEC-GAPS.md` with the new register so the two do not give
   conflicting statuses; link them clearly.

### Phase 2 — Behavioral trace replay

1. Build a test-only adapter/harness that feeds selected formal `Runtime.Input`
   traces through our actual shell host/runtime path and checks observable protocol
   results. Do not replace real code paths with mocks or compare model-internal
   window/port/tag bookkeeping as protocol output.
2. Start with the signed relay interoperability trace
   (`lean/traces/relay-query-signed.in.ndjson` / `.out.ndjson`): verify a bound
   napplet with relay read access queries the fixture relay, collects the supplied
   signed profile event, waits for EOSE, closes the subscription, and returns
   `relay.query.result` with request ID `c3`; compare event fields including the
   original signature. Treat sidecar relay hints as optional/policy-dependent per
   upstream and the formal README.
3. Add meaningful semantic replay coverage for additional applicable traces, such as
   `nip5d`, `shell-check`, `identity-teardown`, `storage-quota`,
   `resource-redirect`, `outbox`, `link-denied`, and `upload-refused`. Prefer real
   fixture relays/ports/iframe paths where the behavior crosses the browser boundary.
4. If a trace depends on a domain not exposed by this shell or an optional behavior
   we intentionally omit, record an explicit disposition in the conformance register
   with an owner, reason, and removal condition; never silently pass or skip.
5. Add a deterministic local runner/test command that does not require Lean or
   network access at execution time. Check in only fixtures we can license/provenance
   and pin to the formal commit, preserving MPL-2.0 notices, or generate them from a
   pinned fetch with an explicit checked-in expected result.

### Phase 3 — NIP-5D and model-driven regression tests

1. Add real gateway/iframe browser coverage for NIP-5D transport and bootstrap
   invariants from the current spec and formal model:
   - reachable-port scan of `window` and the injected `window.napplet` namespace
     (retained bootstrap port must not be reachable);
   - pre-handoff `napplet.hello` with zero or multiple ports, other pre-handoff
     window messages, and a hello naming an already-bound port;
   - second hello/window message, second load/navigation, port close, child
     browsing context detection, and teardown removing the iframe/closing the port;
   - CSP injection as the first element in `head`, `connect-src 'none'` baseline,
     no `allow-same-origin`, no `window.nostr`, and RTC constructor removal;
   - embedding document `frame-src 'none'` enforcement before iframe creation.
2. Add a failed-WebRTC-lock regression matching the current governing text and record
   the disposition of the formal model's stricter fail-closed behavior (the installed
   `@kehto/shell` 0.40.0 path calls `window.stop()` and posts a zero-port hello; the
   model posts no hello). Do not edit `node_modules`; use a sanctioned dependency
   update or shell-owned interposition, or record a blocking entry with an upstream
   proposal if neither is available.
3. Add targeted protocol regressions motivated by the model's traces/decisions and
   our remaining gaps: storage overwrite near quota (`ST-02`), relay ciphertext
   refusal and decrypted-event field behavior, resource private-address/redirect
   checks, upload sniffed-MIME/consent behavior, outbox unresolved-author handling,
   and any current-upstream drift found in Phase 1. Where behavior is
   dependency-blocked, write a failing/reference regression if appropriate and log
   the blocker rather than patching dependencies in place.

### Phase 4 — Formal CI integration

1. Keep the existing `pnpm test:conformance` manifest gate and Pages verification
   gate unchanged in purpose and still blocking deploy on failure.
2. Add a pinned optional/manual+scheduled GitHub Actions workflow (or equivalent
   script) that fetches the formal repository at the exact pinned commit, installs
   the Lean toolchain from its `lean-toolchain`, and runs model checks such as
   `lake build`, `lake env lean Audit.lean`, `scripts/check_traces.sh`, and the
   bootstrap lock check where the environment supports it.
3. Keep Lean/elan out of app builds, runtime dependencies, and the normal hot PR
   test path unless evidence requires otherwise. The optional formal job must not
   block Pages deployment and must not require a backend.
4. Ensure local deterministic trace/adapter tests run through the standard test
   suites (unit/conformance/browser as appropriate) so they execute in CI.
5. Document any MPL-2.0 provenance/license obligations and the pinned commit in the
   workflow/scripts/fixtures and conformance register.

### Phase 5 — Verification and handoff

1. Run every CI-defined check on the final tree and require all to pass; compare
   against the Phase 0 baseline and report any pre-existing failures separately.
2. Exercise the new trace replay and browser tests directly, confirming they fail
   before the corresponding fix and pass after it where a behavior changed.
3. Verify existing manifest-enabled conformance, browser suite, build, and Pages
   workflow behavior remain intact; do not bypass the conformance gate.
4. Commit focused logical changes with `problem: ...` subjects under 70 characters
   and required `Cost-USD` / `Cost-BTC` trailers via the repository
   `commit-token-cost` skill/script; push directly to `main`. Never commit unrelated
   worktree changes or skip required checks.

## Acceptance criteria

- Selected formal oracle traces replay against the real shell path with semantic
  assertions; the signed relay trace passes with the expected event/signature/EOSE/
  close/result ID, and every unsupported trace has an explicit register disposition.
- Real-iframe NIP-5D regression coverage exists for the reachable-port scan,
  bootstrap/pre-handoff faults, occupied-port binding, teardown paths, child
  browsing context detection, CSP bootstrap order/baseline, RTC removal, and
  `frame-src 'none'` enforcement.
- Failed-WebRTC-lock behavior is verified against current upstream text and either
  matches it through a sanctioned shell/dependency path or is recorded as a blocker.
- A single checked-in conformance register records spec clauses, reasons, owners,
  removal conditions, local-only conventions, and skipped/unsupported checks without
  treating model decisions as upstream standards.
- The optional pinned formal workflow builds the Lean model and passes its checks
  without adding runtime Lean/backend dependencies or blocking Pages deployment.
- The existing manifest-enabled conformance gate, full verification recipe, and
  Pages verify -> build -> deploy gate continue to pass.

# Goal: Bring the shell to Napplet Spec Parity

Read `docs/NAP-SPEC-GAPS.md` and bring this shell's implementation into parity with the living Napplet specifications and NIP-5D by closing every finding in that log.

## Objective

Resolve all 65 findings recorded in `docs/NAP-SPEC-GAPS.md` (sections 1–15: T, S, ID, TH, I, C, ST, CF, R, L, U, RL, OB, M, N) and resolve or explicitly record the spec and platform issues in Appendix A (SPEC-01–SPEC-06). Preserve all existing behavior not implicated by a finding, and do not weaken unrelated tests or UI behavior.

The audit baseline is repository commit `81a6d87` with the spec and dependency revisions listed at the top of the gap log. Re-verify the current upstream specs, PR states, and dependency versions before implementing each area; if a spec has changed, update the finding and citations rather than implementing stale requirements.

## Starting point and ground rules

- Read `AGENTS.md`, `README.md`, and `docs/NAP-SPEC-GAPS.md` first.
- For any Napplet, NAP, or NIP-5D protocol decision:
  - Verify the governing living specification at `https://github.com/napplet/naps` and the current NIP-5D PR #2303 text.
  - Every protocol field, tag, identifier, error code, and wildcard/capability semantics must have an authoritative cited source. Do not invent local protocol conventions; if no authoritative mechanism supports a required behavior, stop that item, record the standards gap, and propose an upstream spec/API change.
  - Resolve spec contradictions against the latest living governing text and report them explicitly.
- Respect repository ownership and dependency direction:
  - Shell/host implementation belongs in `apps/shell/`, `packages/nostr-engine/`, `packages/host-services/`, `packages/napplet-gateway/`, and related workspace packages.
  - Contracts and manifest parsing belong in `packages/platform-contract/` and `packages/napplet-manifest/`.
  - Built-in napplet changes belong under `napplets/<dTag>/` and may only use public napplet SDKs and contracts.
  - Do not edit installed `node_modules` or `@kehto/*` bundles in place. For dependency-owned findings, either use a sanctioned dependency/lockfile update or implement a shell-owned adapter/interposition; if an upstream dependency change is required and unavailable, document the exact blocker, affected IDs, and proposed upstream change, then continue with all unblocked work.
- For any Applesauce-related work, activate the repository `applesauce` skill, consult the Applesauce MCP server at `https://mcp.applesauce.build/mcp`, use functional programming only, and share the single existing application-wide `EventStore`. If the skill or MCP server is unavailable, stop that work and report the blocker.
- Constraints: no backend, no environment variables, static browser-deployable shell and napplets only. Keep the user profile/avatar menu leftmost in the menu bar and use GSAP for UI animation/transitions when relevant.
- Do not activate `crush-bugs` unless the user explicitly requests it.

## Execution plan

### Phase 0 — Baseline and plan

1. Run the repository verification recipe on the current clean tree and record baseline failures:
   `CI=true pnpm install --frozen-lockfile`, Playwright browser installation if needed, then `pnpm check`, `pnpm test`, `pnpm test:conformance`, `pnpm test:browser`, and `pnpm build`.
2. Treat failures already present on clean `main` as baseline failures; compare failure sets after changes and report them separately. Do not weaken unrelated browser assertions.
3. Group findings into workstreams by ownership and dependency, and identify which findings can be closed locally versus which need dependency or upstream spec action.
4. Update `docs/NAP-SPEC-GAPS.md` as you work (per-finding status, resolution evidence, blockers, or spec corrections).

### Phase 1 — Critical and security foundation

Prioritize in this order:

1. **NIP-5D transport and isolation:** T-01–T-08 — MessagePort `napplet.hello` handshake, port-bound identity, embedding-document `frame-src 'none'` CSP, WebRTC global removal, teardown on replacement/navigation/port close/second load, removal of non-hello window messages and console prelude deviations, nested-context and prerender-link prevention, and CSP baseline alignment.
2. **Relay privacy:** RL-01 — decrypt incoming NIP-04/NIP-44 events before delivering `relay.event` or query results, and never expose ciphertext to napplets.
3. **Resource security:** R-01–R-03 — private-network/SSRF policy with redirect checks, SVG sniff/block/rasterization, and all required resource schemes and integrity checks. Track SPEC-03 as a platform/spec limitation where page-level browser APIs cannot fully satisfy the requirement.

### Phase 2 — Mandatory domain behavior and policy

Close the remaining High/Medium findings per domain, including:

- **Shell/theme/identity:** S-01–S-03, ID-01, TH-01 — correct `shell` domain availability/environment, synchronous `shell.supports`, no readiness gating for domains or pushes, and correct broadcast recipient/ACL behavior.
- **Intent:** I-01–I-05 and N-01/N-02 — convention-URI API and normalization, `intent.deliver`/`onDelivery` buffering and target-ready delivery, explicit handler authorization, `intent.changed` emission, wire shape cleanup, and migration of built-in napplets and test fixtures.
- **INC:** C-01–C-05 — unique live endpoint identifiers bound to manifest+artifact, close reasons to both peers, topic size limits, per-peer broadcast failure handling, and rate limiting.
- **Storage:** ST-01–ST-03 — stable instance namespace across reload/restore, quota accounting fix, and error reporting for failed writes.
- **Config:** CF-01–CF-06 — `config.schemaError` on rejected registration and before schema, Subscription/error-code fidelity, local subscriber ref-counting, and a real schema-driven settings UI that masks secrets and honors sections/metadata.
- **Upload/outbox/relay/link:** U-01–U-04, OB-01–OB-07, RL-02–RL-05, L-01–L-04 — per-napplet upload policy and consent, outbox URL validation/source reporting/fallback/author derivation/binding projection/consent gate, legacy relay binding and encryption failure handling, link prompt context/rate-limit/result shape and the `window.open` success-signal bug.
- **Manifest/installer:** M-01–M-05 — `nostr://` NIP-34 validation, signed-manifest policy or formalized trusted-local exception, zero-server manifests, server-origin consistency, and presentation metadata handling.

### Phase 3 — Finish and verify

1. Re-audit the implementation against every finding and confirm no required item is accidentally left as a local convention or diluted to a mock.
2. Add focused unit/regression tests for every fixed behavior and security invariant. For transport/identity/window-lifecycle changes, cover both successful flows and teardown/failure paths; update browser tests and fixtures where they encode legacy protocol assumptions, without masking unrelated baseline tests.
3. Update `docs/NAP-SPEC-GAPS.md` to mark each finding resolved with its fix and test evidence, or blocked with a precise dependency/spec reason.
4. Re-run the full verification recipe and compare against the baseline failure set.
5. Follow `AGENTS.md` commit rules: focused `problem: ...` subjects, all required checks passing before commit, and cost trailers generated via the repository `commit-token-cost` skill. Do not hand off completed work uncommitted unless an explicit blocker prevents it.

## Acceptance criteria

- Every finding in `docs/NAP-SPEC-GAPS.md` is either resolved with implementation and test evidence or recorded as blocked with a specific upstream/dependency/spec reason.
- The NIP-5D port handshake, port-bound identity, sandbox/CSP/WebRTC/teardown requirements, incoming relay decryption, and resource security requirements are implemented and covered by regression tests.
- No protocol behavior relies on legacy object intent invocation, `inc.event` intent delivery, or window-level NAP transport.
- No new CI failures are introduced; baseline failures are reported separately and unrelated tests are not weakened.
- All required commits are created per repository rules, and the final report lists resolved findings, remaining blockers, spec changes encountered, and exact test/build results.

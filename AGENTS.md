# Repository instructions

## Repository orientation

- Shell composition root: `apps/shell/src/platform.ts` wires the relay
  configuration, core Kehto services, host services, window manager, and
  built-in Napplet installation.
- Core runtime: `packages/nostr-engine` owns the single shared `EventStore`,
  `relayPool`, account controller, persistence, publishers, relay sources,
  and event loaders.
- Kehto adapters: `packages/kehto-adapters/src/service-registration.ts`
  registers the relay, identity, and outbox NAP services and defines outbox
  relay routing through `store-aware-outbox-router.ts`.
- Host services: `packages/host-services` implements config, intent, link,
  resource, upload, and audit services.
- Gateway/window layer: `packages/napplet-gateway` owns package loading and
  window management.
- Built-in Napplets live only under `napplets/<dTag>/` and must be built
  before shell packaging.
- Real-shell UI/window/focus/persistence/geometry tests live in
  `tests/browser/shell.spec.ts`.

## Verification recipe

Run from the repository root:

```sh
CI=true pnpm install --frozen-lockfile
pnpm exec playwright install chromium firefox webkit
node scripts/install-conformance-browser.mjs
pnpm check
pnpm test
pnpm test:conformance
pnpm test:browser
pnpm build
```

- Use `CI=true` on install to avoid the interactive node_modules recreation
  prompt.
- `test:conformance` and `test:browser` need Playwright browser binaries;
  missing binaries are an environment setup issue, not a code failure.
- For a focused unit run:
  `pnpm exec vitest run <path/to/test.ts>`.
- `test:conformance` runs `scripts/manifest-conformance.mjs`, which verifies each
  napplet's package metadata, generated sidecar, source domain declarations, and
  artifact hash, then runs official conformance with an ephemeral signed NIP-5D
  kind-35129 manifest event and requires every manifest check to pass.
- `.github/workflows/ci.yml` runs the verification recipe on pull requests and is
  reused by `.github/workflows/pages.yml`, which runs it before packaging or
  deploying on pushes to `main` and manual dispatches. Do not bypass the
  manifest-enabled conformance gate in release verification.
- Record baseline results before editing. If a suite already fails, compare
  failure sets after your change and report pre-existing failures instead of
  broadening scope to fix unrelated tests.

## Clean-HEAD push verification

Before pushing, verify the exact committed `HEAD` from a clean checkout or
temporary detached worktree with no ignored build artifacts and no untracked
files. Activate the repository-pinned pnpm first (`corepack enable &&
corepack prepare pnpm@10.34.5 --activate`, matching CI) or invoke `corepack
pnpm`. Run the CI recipe in CI order with a frozen lockfile (`CI=true pnpm
install --frozen-lockfile`, then `pnpm check`, `pnpm test`,
`pnpm test:conformance`, `pnpm test:browser`, `pnpm build`) and any
package-local test scripts for changed packages. A green run in a working tree
containing pre-existing `dist/` output or untracked files is not sufficient.
Push only after the clean-HEAD run passes. After pushing directly to `main`,
observe the triggered `pages` workflow's `verify` job and do not hand off or
stack another push until it succeeds.

## Known browser-test baseline state

The browser suite contains assertions that predate later UI/base-path changes
(for example `#status` text "Platform ready" and a `/shell/` virtual URL
expectation). Treat failures already present on clean `main` as baseline
failures; do not weaken or rewrite unrelated tests as a workaround. Verify your
own behavior with targeted unit/conformance tests or focused browser tests and
report the baseline separately.

## UI requirements

- Always keep the user profile/avatar menu as the leftmost item in the menu bar.
  No icon, indicator, status, or other control may appear to its left.
- For UI motion, animation, and transitions, always use GSAP whenever
  technically possible. Prefer GSAP over CSS animations and transitions.
- Treat intent dispatch, window visibility, focus, replacement, and layout as
  separate behaviors. Do not infer one from another or change more than the user
  requested.
- In the current window manager, focusing a target with a caller replaces the
  caller's grid slot and hides the caller. Showing a target preserves all window
  visibility and geometry. Verify this host behavior before choosing intent
  `focus`, `reuse`, or `newWindow` options.
- Window-placement changes require regression coverage with caller and target
  both visible, plus a persistence/restore check proving refresh preserves their
  order, visibility, and grid coordinates. Constant-only assertions and mocked
  dispatch success are not sufficient.

## Configuration requirements

- Do not use environment variables.

## Local skills

- Keep every repository-owned skill documented in the
  [README skill index](README.md#local-agent-skills).
- `applesauce`: [.agents definition](.agents/skills/applesauce/SKILL.md).
- `build-napplet`: [.codex definition](.codex/skills/build-napplet/SKILL.md),
  [napplets definition](napplets/.codex/skills/build-napplet/SKILL.md).
- `commit-token-cost`:
  [napplets definition](napplets/.codex/skills/commit-token-cost/SKILL.md).
- `design-napplet`: [.codex definition](.codex/skills/design-napplet/SKILL.md),
  [napplets definition](napplets/.codex/skills/design-napplet/SKILL.md).
- `make-napplet`: [.codex definition](.codex/skills/make-napplet/SKILL.md),
  [napplets definition](napplets/.codex/skills/make-napplet/SKILL.md).
- `nostrocket`: [napplets definition](napplets/.codex/skills/nostrocket/SKILL.md).
- `port-nostr-app`: [.codex definition](.codex/skills/port-nostr-app/SKILL.md),
  [napplets definition](napplets/.codex/skills/port-nostr-app/SKILL.md).
- `test-napplet`: [.codex definition](.codex/skills/test-napplet/SKILL.md),
  [napplets definition](napplets/.codex/skills/test-napplet/SKILL.md).

## Crush Bugs opt-in only

- Do not activate, invoke, inspect, or follow the installed `crush-bugs` skill
  unless the user explicitly requests `crush-bugs` in the current message.
- A general request to find, diagnose, review, or fix problems is not permission
  to use `crush-bugs`. Prior use does not carry forward to later messages.

## Deployment requirements

- No backend is permitted in this project. Do not add or depend on servers,
  server-side APIs, serverless functions, backend proxies, native host services,
  or other non-browser execution environments. Keep the shell and all napplets
  independently deployable as static browser assets.

## Shell and packaged napplet boundary

- Treat packaged napplets and the shell as separate products with a strict
  host/application boundary.
- For any task involving napplets, first check the living NAP specifications at
  `https://github.com/napplet/naps` for relevant requirements and examples.
  Base napplet design, implementation, and protocol decisions on those current
  references rather than memory, local conventions, or invented patterns.
- For protocol audits, identify and read the current governing specification
  before evaluating implementation details. Treat referenced specifications as
  dependencies only: apply their rules solely where the governing specification
  explicitly incorporates them. When summaries, linked documents, current text,
  or revision history conflict, resolve the conflict against the latest living
  governing text and its relevant revisions before reporting any finding. Never
  infer that adopting another specification's fields, tags, algorithms, or
  structure also adopts its event kinds, identifier limits, or unrelated rules.
- Never invent or present new Napplet, Nostr, NIP, NAP, manifest, event-tag, or
  wire-format conventions as standards. Every protocol field and tag shape must
  have a cited authoritative specification. If no standard exists, say so and
  use an existing standards-aligned mechanism; do not create an ad hoc field
  such as `["icon", "https://example.com/icon.png"]`.
- This prohibition also covers host-only and implementation-internal values
  that change protocol meaning: permission or grant tokens, wildcard and
  scheme-wide matching, capability semantics, policy identifiers, fallback
  conventions, and interpretations of public API fields. Before implementing
  any such value or behavior, cite the current governing specification or the
  public API documentation that defines its exact syntax and semantics. An
  internal detail is not exempt when it affects what a napplet may request or
  what the shell accepts. If no authoritative mechanism supports the required
  behavior, stop that implementation, report the standards gap, and propose an
  upstream specification or public-API change. Never create a local convention
  as a compatibility shortcut.
- Packaged napplet code belongs under `napplets/<napplet>/`. It must remain
  independently buildable and deployable, and may depend only on public
  napplet SDKs and platform contracts. It must not import shell source, host
  services, adapters, the Nostr engine, shell state, or shell-only UI assets.
- Shell and host implementation belongs under `apps/shell/` and `packages/`.
  It may discover, load, sandbox, and provide declared capabilities to
  napplets, but must not contain napplet-specific application behavior or
  reach into a napplet's internal modules.
- All communication across this boundary must use the public napplet manifest,
  gateway, and platform contract. Do not bypass that contract with workspace
  imports, shared mutable state, DOM access across the boundary, or private
  implementation APIs.
- Before changing code, classify the change as shell-owned, contract-owned, or
  napplet-owned and keep implementation and tests on that side. If both sides
  must change, separate the changes and preserve dependency direction from
  napplet to public contract, never to shell implementation.

## Upstream specification conformance

- The governing specification is the current living text of NIP-5D and the
  applicable NAP/NIP documents at `https://github.com/napplet/naps` and
  `https://github.com/nostr-protocol/nips`. Repository summaries and comments are
  non-normative; when they disagree with upstream, upstream wins and the local
  text must be corrected in the same change.
- Every protocol-facing change MUST cite its governing source: URL, document or
  PR number, commit SHA, merged/draft status, and the specific requirement being
  implemented. This covers shell transport/bootstrap, host services, adapters,
  gateway, manifests, event kinds/tags, capability/policy semantics, wire
  envelopes, and napplet SDK usage.
- No ungrounded protocol behavior is allowed: no invented fields, tags, envelope
  shapes, operation names, permission tokens, wildcard/scheme matching, fallback
  conventions, or interpretations of public API fields. If upstream has no
  mechanism, stop implementation and record a standards gap instead of shipping a
  local extension or compatibility shim.
- Every exposed shell domain MUST implement the governing spec's full current API
  surface and wire semantics. A domain is either present and conformant or absent;
  stubbed, partial, or locally extended domains are prohibited.
- Shell transport and sandbox behavior MUST match NIP-5D: dedicated MessagePort
  channel, `napplet.hello` as the only window-level message, port-only NAP
  traffic, `sandbox="allow-scripts"`, no reachable retained port, and no
  cross-boundary DOM access. Transport tests MUST exercise the real gateway/iframe
  path.
- Napplet manifest `R`/`O` declarations MUST match actual runtime behavior:
  every directly called domain is declared; every declared domain is used;
  `requires` is only for domains needed for full core functionality; `optional` is
  only for feature-detected domains with tested absence behavior. Generated
  sidecar, package metadata, Vite config, and artifact `x` hash MUST agree.
- Napplets MUST use only public `@napplet/sdk`, NAP, and platform-contract
  surfaces, implement specified asynchronous states and error handling, and
  validate shell-provided/untrusted values at protocol boundaries. They MUST NOT
  reimplement host, relay, storage, signing, upload, or theme behavior.
- Protocol-facing changes MUST include a regression or conformance test that fails
  before the change and passes after it. Fixtures and expected schemas MUST be tied
  to the installed public package types or the cited upstream revision; copied
  schemas without a type or test coupling are not sufficient.
- Pin exact versions of `@napplet/*`, `@kehto/*`, and conformance tooling.
  Upgrading them requires reviewing changes against the baseline and rerunning
  manifest-enabled conformance.
- Known deviations MUST be listed in one checked-in conformance register with the
  affected spec clause, reason, owner, and removal condition. New deviations are
  prohibited; weakening or skipping a conformance check requires an entry in that
  register. Local-only conventions must be listed separately as non-standard and
  must never be presented as upstream standards.

## Outbox and relay routing notes

- Relay tiers are `discovery`, `super` (read), and `outbox` (write); live
  arrays from `createRelayConfiguration` are mutated in place so consumers
  must keep references current.
- The outbox router gets relay lists through `loadRelayLists` and expects
  `Map | Promise<Map>` entries shaped `{ read, write }`, where `read` is an
  author's inbox and `write` is their outbox.
- An active ephemeral identity cannot have a remotely discovered NIP-65 list.
  Resolve it synchronously from the shared `EventStore` cache if present,
  otherwise from shell policy/fallback tiers. Do not wait on cast-based
  `inboxes$`/`outboxes$` discovery for it; that adds a 4s timeout and races
  default query/subscription deadlines.
- `outbox.resolveRelays` plans must report the correct `source`
  (`nip65`, `cache`, `policy`, `fallback`); shell fallback for an ephemeral
  identity is `fallback`, not `nip65`.
- `StoreAwareOutboxRouter` delivers local EventStore entries and deduplicates
  relay echoes; preserve that behavior when adding routing paths.

## NAP references

- Living NAP specifications: `https://github.com/napplet/naps`
- At the time of writing, `NAP-OUTBOX` is a draft under PR #32 rather than
  merged onto the repository's default branch; verify the current PR/merge
  state before relying on details.
- Local compatibility contract and public API guidance:
  `packages/platform-contract/README.md` and installed `@napplet/*` /
  `@kehto/*` package types.

## Applesauce requirements

- For any task involving Applesauce, always activate and follow the installed
  `applesauce` skill.
- For any task involving Applesauce, always use the `applesauce` MCP server at
  `https://mcp.applesauce.build/mcp` for documentation, API, and example
  discovery.
- Never design, implement, modify, or generate Applesauce-related code before
  examining relevant real Applesauce examples through the Applesauce MCP
  server. Base work on those examples and current Applesauce APIs rather than
  memory or invented patterns.
- Always use functional programming for Applesauce-related code. Never use
  object-oriented programming, including classes, inheritance, or
  object-oriented design patterns, for anything related to Applesauce.
- Never create more than one Applesauce `EventStore`. All Applesauce-related
  code must share one application-wide `EventStore` instance.
- If the Applesauce skill or MCP server is unavailable, stop Applesauce
  implementation and report the blocker instead of building from assumptions.

## Commits

- Before committing, run every test suite and check defined by CI and require all
  of them to pass. Never create a commit with a known CI test or check failure.
- Commit every completed change before handing work back to user.
- Always push directly to `main`. Never create, switch to, or push branches.
- Keep each commit focused on one logical change.
- Write every commit message as a problem statement using this subject format:
  `problem: <affected subject> <undesirable condition or missing capability>`.
- Keep commit subjects under 50 characters when practical and never over 70
  characters.
- Describe the problem solved, not the solution, implementation, command, or
  files changed. Add a wrapped body only when needed for rationale, breaking
  changes, migrations, reverts, or issue references.
- Include API-equivalent cost estimates in every final commit message using
  these body trailers; keep them out of the subject:

  ```text
  Cost-USD: $<amount>
  Cost-BTC: <integer> sats
  ```

- Produce cost trailers by explicitly invoking the repository
  `$commit-token-cost` skill. Create
  the commit after all required checks pass, calculate its estimate, then amend
  only its message to add the trailers. Treat values as estimates for the
  pre-amend commit because calculating them requires an existing commit. Do not
  finalize or hand off a commit without both trailers.

## Commit cost calculation

After creating the commit, run:

```sh
python3 napplets/.codex/skills/commit-token-cost/scripts/commit_token_cost.py \
  --repo . --commit HEAD
```

Amend only the commit message with the resulting trailers. Quote the
`Cost-USD` trailer in single quotes so the shell does not expand `$` in the
dollar amount:

```sh
git commit --amend -m 'problem: <subject>' -m 'Cost-USD: $3.22
Cost-BTC: 7063 sats'
```

The bundled script supports Codex JSONL logs and MiniMax Code runtime token
counters. If you are running under a different agent harness, implement support
for that harness's local token counters in
`napplets/.codex/skills/commit-token-cost/scripts/commit_token_cost.py` before
finalizing commits: follow the skill's privacy rules, add regression tests for
the discovered log format and failure modes, and document the source in the
skill. Do not skip the trailer calculation, invent token usage, or emit a silent
`$0.00`; if the harness logs still cannot supply attributable usage, report the
blocker instead of finalizing the trailers.

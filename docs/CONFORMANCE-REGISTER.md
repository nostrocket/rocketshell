# Conformance Register

This is the single checked-in conformance register required by `AGENTS.md`. It records the governing upstream references, known deviations and blockers, local-only conventions, dispositions for the independent Lean formal model, skipped or weakened checks, and MPL-2.0 provenance.

The Lean 4 model at `https://github.com/nostrocket/Nostr-Applet-Protocol-Formal-Verification` (commit `0ffc82f59adba7de8e7aaa94bcebad8d1be79628`, 2026-12-17) is an independent oracle and audit aid, not a normative specification, runtime dependency, or build dependency. Its numbered modelling decisions are candidate clarifications and local choices, not upstream standards. Where the model and the living upstream texts disagree, upstream wins. `docs/NAP-SPEC-GAPS.md` remains the historical gap audit and per-finding evidence log; this register is the canonical disposition record.

## Pinned references verified 2026-12-23

| Reference | Revision / state | Notes |
| --- | --- | --- |
| NIP-5D, `nostr-protocol/nips` PR #2303 | Open; head `c56ab13d448b9995db58885813e9901569a96218` | Living draft; transport lines 27–49, identity/teardown lines 66–98, manifest/presentation lines 100–250, handlers lines 291–327, security/CSP/WebRTC lines 341–379. |
| `napplet/naps` master | `005a70fd3e3f80f8221219c298c3a74170735b82` | Contains merged `NAP-IDENTITY.md`, `NAP-INC.md`, `NAP-INTENT.md`, `NAP-SHELL.md`, `NAP-THEME.md`. |
| NAP-RELAY PR #2 | Open; head `9f30b3505335a52c574ff570576687d6467021ff` | Draft `NAP-RELAY.md`. |
| NAP-STORAGE PR #3 | Open; head `4f4cf0ca7ecbd24c284a5d63bcd85e3de6af37ca` | Draft `NAP-STORAGE.md`; quota/instance clauses lines 107–144. |
| NAP-KEYS PR #9 | Open; head `f3292a15479a5a99520e89176abba51d6d9a9cef` | Draft `NAP-KEYS.md`; domain unexposed. |
| NAP-MEDIA PR #10 | Open; head `7806f438530251fce5129f8e6239d6b642278759` | Draft `NAP-MEDIA.md`; domain unexposed. |
| NAP-NOTIFY PR #11 | Open; head `67877ef6c31ec8acee3125c1d8b4c781010e37dc` | Draft `NAP-NOTIFY.md`; domain unexposed. |
| NAP-CONFIG PR #14 | Open; head `bed9cb5b1e7c9b5babee8870aa18b12949af1d62` | Draft `NAP-CONFIG.md`; see SPEC-style local resolutions below. |
| NAP-OUTBOX PR #32 | Open; head `8865f73d52a4864afee145f28d26520476273927` | Draft `NAP-OUTBOX.md`. |
| NAP-UPLOAD PR #33 | Open; head `f5cc981e527e2cc1572793a7a6e5082e5271ac49` | Draft `NAP-UPLOAD.md`. |
| NAP-VALUE PR #30 | Open; head `e468764d9f8a4f40107244cebed921bbebc0a0bf` | Draft `NAP-VALUE.md`; domain unexposed. |
| NAP-CVM PR #31 | Open; head `28cf1bdb5c6412bfbfcecb79a5a5121e18376f2f` | Draft `NAP-CVM.md`; domain unexposed. |
| NAP-POW PR #39 | Open; head `d85b4252f26fccd6c61bba18429ca9a6c0559210` | Draft `NAP-POW.md`; domain unexposed. |
| NAP-LINK PR #53 | Open; head `100e5c939ae6b1ea82cc58587c6da45a1cf8a760` | Draft `NAP-LINK.md`. |
| NAP-RESOURCE PR #80 | Open; head `ae5b9c64ab8a4d8909f288829a01e99d6bd713bc` | Governing draft; master lacks `NAP-RESOURCE.md` (SPEC-02). |
| NAP-DISPLAY PR #97 | Open; head `2c2e1b5ca3849dbab8c3a721704e30646a641079` | Draft `NAP-DISPLAY.md`; domain unexposed. |
| NAP-SHELL PR #142 | Open; head `59e287ed3b50acbd2ec9cd1438e64e34fd94dc50` | Model pinned `b9b0b7e38d99d9e3ad0b79e3de61b349156ee41f`; current PR adds `shell.check`/`domains()` and clarified behaviour; not adopted. |
| NAP-INTENT PR #148 | Closed unmerged; head `9e25e6768b0528e5848297ce0b338bb3c94302bf` | `intent.launch` addition not adopted. |
| NAP-INTENT PR #128 | Open; head `74f9bf85ebb83b50b7b2ad8308a835d5f3113cd9` | Selected-instance delivery addition not adopted. |
| NAP-IDENTITY PR #155 | Open; head `c13e8891ca6375bd0063b6dbd995ba42088df75e` | Nullable `profile` on error; installed services already emit `profile: null` fallback. |
| Installed protocol/runtime packages | `@kehto/shell` 0.40.0, `@kehto/runtime` 0.33.0, `@kehto/services` 0.36.2, `@napplet/core` 0.46.0, `@napplet/nap` 0.45.1, `@napplet/sdk` 0.40.0, `@napplet/conformance` 0.33.0, `@napplet/conformance-cli` 0.7.8, Playwright 1.62.1, pnpm 10.34.5 | Pinned implementation baseline; dependency-owned gaps are listed below. |

Re-verify these heads before changing protocol-facing behavior. Open draft heads can move; the formal model matrix is a checklist, not a source of normative text. Re-verified 2026-12-23: the formal repository head is still `0ffc82f59adba7de8e7aaa94bcebad8d1be79628`, NIP-5D PR #2303 head is still `c56ab13d448b9995db58885813e9901569a96218`, `napplet/naps` master is still `005a70fd3e3f80f8221219c298c3a74170735b82`, and PRs #142/#128/#155/#148 states are unchanged. The model pins NAP-SHELL PR #142 at `b9b0b7e38d99d9e3ad0b79e3de61b349156ee41f`, while the live PR head is `59e287ed3b50acbd2ec9cd1438e64e34fd94dc50`.

## Verification entry points

| Command / artifact | Purpose |
| --- | --- |
| `pnpm check` | Workspace type checks. |
| `pnpm test` | Unit suite, including `apps/shell/src/formal-trace-replay.test.ts`, ciphertext refusal tests, and shim/gateway/client tests. |
| `pnpm test:formal` | Deterministic formal trace replay against the real shell host/runtime path; no Lean, elan, or network required. |
| `pnpm test:conformance` | Manifest-enabled official napplet conformance gate (`scripts/manifest-conformance.mjs`). |
| `pnpm test:browser` | Real-shell Playwright suite including `tests/browser/nip5d-transport.spec.ts`. |
| `pnpm build` | Static shell and packaged-napplet build. |
| `.github/workflows/formal-model.yml` | Optional manual/scheduled Lean workflow; not in the pull-request or Pages deploy gates. |
| `tests/formal/traces/` and `tests/formal/PROVENANCE.md` | Copied pinned formal trace fixtures with MPL-2.0 notice and provenance. |

## Matrix audit summary

The formal conformance matrices were used row by row as an independent checklist against the living upstream texts and this shell. The model matrices prove or check the model design; they do not prove this shell, the browser sandbox, CSP, MessagePort source guarantees, or cryptography.

| Matrix | Shell audit result | Register / test evidence |
| --- | --- | --- |
| NIP-5D rows 1–87 | Transport/identity/CSP/sandbox/RTC/occupied-port/pre-handoff/teardown/reachable-port invariants exercised on the real gateway/iframe path; failed-lock model choice differs (REG-05); optional presentation/handlers dormant (REG-04). | `tests/browser/nip5d-transport.spec.ts`; formal `nip5d` replay; REG-04/REG-05. |
| NAP-SHELL | Merged core (`shell.ready`, `shell.init`, `supports`, environment) implemented; PR #142 `shell.check`/`domains()` not adopted. | Existing shell/gateway tests; `shell-check` trace disposition; `shell` trace partially unsupported. |
| NAP-IDENTITY | Read-only methods, pushes, provider mapping aligned; PR #155 nullable profile satisfied for profile errors. | Existing identity/service tests; `identity-teardown` replay; decision 52. |
| NAP-INC | Convention transposition, channel lifecycle, ACL/rate policy and topic ceiling implemented; C-02 overflow-close reason dependency blocker; self-open model difference. | REG-02; LC-02/LC-03; decision 6; existing INC tests. |
| NAP-STORAGE | Shared/instance scoping, quota, wire normalization aligned; ST-02 overwrite double-count blocker. | REG-01; `storage-quota` replay plus `it.fails` ST-02 reference test. |
| NAP-CONFIG | Schema guard, schemaError pushes, validation/default handling, value persistence aligned; optional `settingsOpened` ack and `$version` migration absent. | SPEC-01/SPEC-06 resolutions; optional table; existing config tests. |
| NAP-RESOURCE | data/blossom/nostr schemes, sizing/timeouts/quotas/single-flight/rate/SVG mitigation aligned; hashtree resolver missing; page-level DNS-time and no-network Worker limits remain. | REG-03; REG-06; `resource-redirect` replay; existing resource policy tests. |
| NAP-LINK | Prompt context, IDN display, persisted decisions, rate limiting, result projection aligned. | `link-denied` replay; existing link-policy/shim tests. |
| NAP-UPLOAD | Blossom rail, consent, quotas, metadata stripping, MIME checks aligned; optional multi-mirror fallback absent; model result-shape difference recorded. | `upload-refused` replay (adapted rail/error shape); optional table; existing upload tests. |
| NAP-RELAY | Port queries/subscriptions, decryption, publishEncrypted, policy guard aligned; ciphertext heuristic is local-only; `relay.close` reply and URL dotless/home.arpa rules differ from model choices. | LC-01; `relay-query-signed` and `relay-ciphertext` replays; decisions 9/11/40. |
| NAP-OUTBOX | Consent, signing, relay plan normalization, cache/fallback, private-relay validation aligned; unresolved `toInboxes` reports failure instead of partial publish; optional NIP-66/limits/sidecar/redaction absent. | `outbox` replay; decision 14; optional table; existing outbox tests. |
| NAP-THEME | `theme.get`, `theme.changed` broadcast, initial push and color palette aligned; optional font/background URL validation absent. | Existing theme/browser tests; optional table. |
| NAP-INTENT | Merged core intent URI/invoke/delivery aligned; PR #148 launch and PR #128 selected-instance not adopted; optional rate limits/discovery absent. | Existing intent tests; trace dispositions for `intent`, `intent-launch`, `intent-launch-teardown`; optional table. |
| NAP-KEYS, NAP-MEDIA, NAP-NOTIFY, NAP-VALUE, NAP-CVM, NAP-POW, NAP-DISPLAY | Domains not exposed; NIP-5D line 339 allows a shell to support any subset of NAPs. No conformance duty while unexposed. | Domain exposure table; trace disposition row for each unexposed domain. |

## Domain exposure

Exposed domains (the namespace contains only these objects): `shell`, `identity`, `outbox`, `relay`, `storage`, `resource`, `config`, `theme`, `intent`, `inc`, `link`, `upload`. Unexposed NAP domains: `notify`, `keys`, `media`, `cvm`, `value`, `pow`, `display`. Platform optional domains `count`, `common`, `lists`, `dm`, `fs`, `serial`, `ble`, `webrtc` have no NAP document in the audited set and are not exposed. Unexposed is permitted by NIP-5D PR #2303 head `c56ab13` lines 47 and 339 and is not a deviation. For each unexposed NAP domain the owner is the shell roadmap, the reason is no implementation/UI claim for that domain, and the removal condition is to implement the full current domain API and semantics, add conformance tests, then remove the entry.

## Registered deviations and blockers

| ID | Affected clause and upstream source | Condition, reason, and evidence | Owner | Removal condition |
| --- | --- | --- | --- | --- |
| REG-01 (ST-02) | NAP-STORAGE PR #3 `4f4cf0ca` lines 107–113, 137–144: quota must be accurate for the requested write. | `@kehto/runtime` 0.33.0 `handleStorageNap` computes `existingBytes = statePersistence.calculateBytes(prefix, key)` with the unscoped key while storing under `sk = keyFor(key)`; `@kehto/shell` compares `storedKey === excludeKey`, so overwrites count the previous entry and can return a false `quota exceeded`. No shell hook exists because `statePersistence` is internal to `@kehto/shell`. Evidence: `apps/shell/src/formal-trace-replay.test.ts` `it.fails` ST-02 reference test. | Dependency (`@kehto/runtime`, `@kehto/shell`) | Upgrade to a runtime/shell with scoped-key exclusion and an overwrite-near-quota test; the `it.fails` test must pass, then remove `.fails` and this entry. |
| REG-02 (C-02) | NAP-INC master `005a70fd` lines 346–350: limit/overflow close must reach both endpoints with a reason and must not silently drop. | Installed `@kehto/shell` 0.40.0 inc buffer overflow closes locally and emits `inc.channel.close` without a reason (wire schema lacks `reason`); `@kehto/runtime` 0.33.0 `handleChannelClose` calls teardown without a reason, so peers receive `inc.channel.closed` without the required reason. Evidence: gap log C-02 lines in installed bundles. | Dependency (`@kehto/runtime`, `@kehto/shell`) | Dependency update adds optional `reason` to `inc.channel.close`, forwards it through `handleChannelClose`/teardown, and adds a peer-visible regression test; remove after upgrade. |
| REG-03 (R-03) | NAP-RESOURCE PR #80 `ae5b9c64` lines 105–115, 129–130: scheme handling and `htree` verification. | data, blossom, and nostr resolution are implemented; `htree`/hashtree root/tree/chunk/CHK verification cannot run because no browser-compatible HTS-01 resolver exists in the platform and no backend is permitted. `resource.info` advertises schemes only when a resolver exists; hashtree is disabled and returns `unsupported-scheme`. Evidence: gap log R-03, `resource-service.ts`, resource policy tests. | Shell / upstream platform | Publish or implement a client-verifiable/sanctioned HTS-01 resolver, implement verification and advertise the scheme with tests; or upstream relaxes the clause. |
| REG-04 (M-05) | NIP-5D PR #2303 `c56ab13` Presentation media lines 201–232, icon lines 221–232, handlers lines 291–327; NIP-89 handler publication is MAY. | Icon/screenshot/preview metadata is parsed but no shell UI displays or fetches it; optional kind-31990 shell handler events (N tags) are not implemented. Conditional display verification rules are therefore dormant, not violated. Evidence: gap log M-05, parser tests. | Shell / contract | If catalog presentation or shell handlers are added, implement SHA-256 fetch/verify/decode, PNG/JPEG/WebP icon rules, first-preview-only handling, and handler tests; otherwise keep dormant. |
| REG-05 (failed WebRTC lock) | NIP-5D PR #2303 `c56ab13` line 369 requires removal of RTC constructors/aliases; formal model row 87 additionally requires zero hello and unset guest marker if a lock descriptor cannot be installed. | Installed `@kehto/shell` 0.40.0 prelude catches a failed `Object.defineProperty`, calls `target.stop()`, posts a zero-port `napplet.hello`, and returns. The real shell transport removes the iframe and binds no session; a later script is stopped by `window.stop()`. `tests/browser/nip5d-transport.spec.ts` verifies current installed behaviour. Model stricter no-hello choice is not upstream text. | Dependency (`@kehto/shell`) | Dependency update suppresses hello (and makes the guest marker unset) on lock failure; update browser test to assert zero hello and remove this entry. |
| REG-06 (SPEC-03) | NAP-RESOURCE PR #80 `ae5b9c64` lines 122–136 (DNS-time private-IP blocking and redirect re-check) and lines 127–130/199–200 (no-network sandboxed Worker SVG rasterization). | Browser page-level `fetch` cannot inspect DNS-resolved IPs before connection or opaque redirects, and page APIs cannot absolutely guarantee a no-network sandboxed Worker. Implemented mitigations: literal/host policy, manual redirect cap and per-hop validation, opaque-redirect rejection, raw SVG rejection/safe checks, capped Worker rasterization and `decode-failed` when unavailable. Evidence: `network-policy.ts`, `resource-service.ts`, `docs/NAP-SPEC-GAPS.md` SPEC-03. | Shell / upstream platform/spec | Upstream defines a browser fetch-broker/IP-observable mechanism or relaxes the DNS-time/SVG-Worker invariants; implement the sanctioned mechanism and add tests, then remove. |

## Local-only and non-standard conventions

| ID | Upstream text and implementation evidence | Reason and scope | Owner / removal condition |
| --- | --- | --- | --- |
| LC-01 | NIP-5D PR #2303 `c56ab13` line 352 says shells SHOULD NOT sign/broadcast content they have reason to believe is ciphertext and calls detection heuristic; NAP-RELAY PR #2 and NAP-OUTBOX PR #32 define encrypted-publish paths. `packages/kehto-adapters/src/napplet-ciphertext.ts` refuses `relay.publish`, `relay.publishEncrypted` plaintext, and `outbox.publish` when content matches NIP-04 `?iv=` or padded NIP-44 v2 base64 (version byte 0x02, base64 prefix `A` + `g`..`v`, decoded length 99..4294967367; NIP-44 `decode_payload` enforces version 0x02 and minimum 132 base64 chars / 99 decoded bytes, and 4,294,967,367 is the spec's theoretical maximum payload; padding-bit canonicality is not validated), before signing/publishing, returning `blocked: ciphertext from napplet`. | Exact predicate (including padded-base64 shape without zero-padding-bit validation) and error string are local conservative policy, not an upstream field/code. Defense-in-depth is also in `outbox-service.ts`; tests in `napplet-ciphertext.test.ts`, `outbox-service.test.ts`, and `relay-ciphertext` replay. | Shell. Remove or replace when upstream defines normative detection/error semantics. |
| LC-02 | NAP-INC master `005a70fd` lines 151–164 delegates a binding size limit to the projection/runtime without a number. `packages/napplet-gateway/src/napplet-inc-limits.ts`, client shim, and platform filter enforce a 1024 UTF-8 byte topic ceiling and reject oversized routed topics before emission. | Numeric ceiling is shell policy under delegated authority; tests in `napplet-inc-limits.test.ts` and shim tests. | Shell. Remove when upstream fixes a numeric bound or config contract. |
| LC-03 | NAP-INC master `005a70fd` lines 378–380 says SHOULD rate-limit channel opens without a numeric rate. `packages/kehto-adapters/src/permission-adapter.ts` limits `inc.channel.open` to 10 opens per 10 s sliding window per subject lifecycle with `rate-exceeded` block. | Numeric rate is shell policy under delegated authority; test in `permission-adapter.test.ts`. | Shell. Remove when upstream defines a rate/contract. |
| LC-04 | NIP-5D PR #2303 `c56ab13` Identity lines 68, 72–82 and Manifest lines 102–130 require resolving and verifying a signed manifest event for remote install. Built-in napplets install from local manifest templates only through explicit `allowTrustedLocalTemplates` in `PackageInstaller` with local provenance principal `development local:<catalogId>`; remote install cannot reach this path. | Deliberate trusted-local development exception for build-time built-ins; no signing key or backend exists for static packaging. Evidence: gap log M-02, gateway/permission-adapter tests. | Shell + contract. Remove by generating signed built-in manifests or when upstream defines a trusted-local mechanism. |

### Upstream ambiguities and recorded resolutions

| ID | Upstream inconsistency | Implementation resolution / owner / removal |
| --- | --- | --- |
| AMB-01 (SPEC-01) | NAP-CONFIG PR #14 `bed9cb5b` schema type uses `message` (line 53) while the wire table/samples use `error` (lines 95, 115, 147). | Wire uses `error`; shim presents documented typed errors. Owner shell/dependency. Upstream should reconcile; remove when reconciled. |
| AMB-02 (SPEC-02) | NAP-RESOURCE PR #13 merge metadata exists but `NAP-RESOURCE.md` is absent from master. | Audited and implemented against living PR #80 draft `ae5b9c64`. Owner shell/upstream. Upstream should publish/merge; re-verify head when published. |
| AMB-03 (SPEC-04) | `projections/web.md` prose says no shell handshake and postMessage carrier, conflicting with NIP-5D MessagePort `napplet.hello` and NAP-SHELL optional readiness. | Implementation follows NIP-5D port transport and NAP-SHELL optional readiness, not projection prose. Owner shell/upstream. Upstream should revise projection; remove when aligned. |
| AMB-04 (SPEC-05) | Draft NAP prose (RELAY/STORAGE and others) retains postMessage/async-boundary wording predating NIP-5D port-only transport. | Implementation follows NIP-5D transport plus each NAP semantic contract; no window-level NAP transport remains. Owner shell/upstream. Upstream should update drafts; remove when aligned. |
| AMB-05 (SPEC-06) | NAP-CONFIG PR #14 `ConfigSchemaErrorCode` enum (line 46) omits `no-schema`, `schema-too-deep`, `unknown-section` present in error table (lines 340, 342, 343). | Implementation emits table codes; tests cover them. Owner shell/dependency. Upstream should complete enum; remove when reconciled. |
| AMB-06 | NIP-5D Security line 352 states ciphertext detection is heuristic and MAY be delegated to third parties; no wire error code is defined. | Shell conservative heuristic LC-01; owner shell; removal when upstream defines semantics. |

## Upstream amendments not adopted

| Amendment | Current state and shell disposition | Owner / removal condition |
| --- | --- | --- |
| NAP-SHELL PR #142 `59e287ed` (`shell.check`, `domains()`) | Open; model pinned `b9b0b7e`. Not implemented: `shell.check` is an unknown type and receives no reply; replay test documents this. Live PR adds disclosure/failure clarifications beyond model rows. | Shell. Adopt only after PR merges and implement full current API surface with conformance/replay tests; remove entry and update `shell-check`/`shell` trace dispositions. |
| NAP-INTENT PR #148 `9e25e676` (`intent.launch`) | Closed unmerged. Not implemented; no launch wire operation. Existing intent tests cover merged core. | Shell. Only reconsider if reopened/merged; implement and test before removing `intent-launch` trace dispositions. |
| NAP-INTENT PR #128 `74f9bf85` (selected-instance delivery) | Open. Not implemented; no selected-instance replay target. Model decision 51 remains model-only. | Shell. Adopt when merged/implemented with full window-target tests; remove `intent` partial disposition. |
| NAP-IDENTITY PR #155 `c13e8891` (nullable profile on error) | Open. `@kehto/services` 0.36.2 always emits `profile: null` fallback on profile errors; profile error shape is satisfied. Decision 52 broader all-query padding is not fully audited. | Dependency/shell. Complete audit and tests when PR merges, or when adopting the broader decision; remove entry. |

## Formal model decision dispositions (1–64)

These dispositions are not upstream standards. Each row states whether the shell follows the model choice, differs in an upstream-permitted way, is blocked/aligned to an unintended dependency, or is not applicable because the domain is unexposed.

| # | Model decision (short) | Shell disposition |
| --- | --- | --- |
| 1 | Pre-handoff hello with zero/multiple ports revokes, removes frame, closes unbound transfers. | Aligned. Real-iframe tests cover zero-port and two-port hellos, frame removal, and explicit transfer port close; `nip5d` replay covers pre-handoff faults/second hello. |
| 2 | Non-hello window messages before handoff revoke and remove frame. | Aligned. Browser test sends `shell.ready` before handoff, verifies frame removal and transferred port close. |
| 3 | Hello naming an already-bound port removes presenter, keeps existing binding, does not close bound port. | Aligned. Real-iframe test verifies one frame survives, remains ready/authenticated, and the bound port stays open. |
| 4 | Window ids are never reused. | Aligned by construction: gateway creates fresh UUIDs, persisted ids are reused only for restore, shell/runtime tracks removed ids; no formal trace needed. |
| 5 | Unknown names in R count as missing required domains. | Aligned. `domain-environment.ts` and manifest admission treat unknown required domains as missing; `domain-environment.test.ts` covers future/unknown domains. |
| 6 | INC channel.open to oneself is rejected as target not found. | Dependency/model difference: installed `@kehto/runtime` 0.33.0 channel open has no self-rejection check. Upstream is silent; not an upstream deviation. Owner dependency; add regression and remove entry if upstream rejects self-open. |
| 7 | Unauthorised explicit intent handler prompts user; refusal/incompatible handler is invoke rejected and never falls back to recommendation. | Aligned with existing intent service/permission flow and tests; not independently formal-replayed. |
| 8 | Decrypted relay delivery keeps original id and sig (signature no longer verifies). | Aligned with upstream text and gap RL-01: `incoming-decryption.ts` decrypts/unwraps to plaintext while preserving event fields; `incoming-decryption.test.ts` covers. Upstream has an open review question on a view form; no local extension. |
| 9 | Relay.close replies relay.closed; refused subscribe also replies relay.closed with policy denied. | Upstream defines no relay.close reply. Installed runtime treats accepted relay.close as fire-and-forget; refused subscribe/guard paths emit relay.closed. Dependency/model difference, not an upstream deviation. Owner dependency; clarify upstream or add runtime reply. |
| 10 | Reusing subId replaces caller prior subscription; per-endpoint namespacing. | Aligned by subscription registry/service implementation and adapter tests; not independently formal-replayed. |
| 11 | Ciphertext predicate refuses signing/broadcasting; publishEncrypted checks plaintext first. | Shell implements local conservative heuristic LC-01 and tests `relay-ciphertext` plus unit tests; model opaque predicate is stronger. Local-only convention entry LC-01 covers removal. |
| 12 | Resource blocks RFC1918, loopback, link-local, metadata, ULA, CGNAT, unspecified, broadcast, IPv4-mapped IPv6. | Aligned. `network-policy.ts` blocks these classes plus reserved ranges; tests in `network-policy.test.ts`; DNS-time limitation remains REG-06. |
| 13 | Duplicate in-flight resource request ids are ignored so each accepted request gets one terminal envelope. | Not independently verified; resource-service is id-agnostic and upstream does not define duplicate-id behavior. Model-only choice; owner shell/dependency; add regression/clarification before claiming alignment. |
| 14 | Unresolved toInboxes authors still publish resolved relays and report missing; never fallback for them. | Upstream permits reporting failure. `@kehto/services` 0.36.2 returns `relay list unavailable` for a required missing list and does not partially publish; no fallback substitution. Upstream-permitted difference; owner dependency; existing outbox tests. |
| 15 | Own write set falls back to configured relays when NIP-65 unavailable. | Aligned. Shell outbox service falls back to configured write relays for the user own write set; existing outbox tests cover; upstream permits own write set fallback. |
| 16 | Upload MIME policy checks shell sniffed type, not supplied mimeType. | Difference: shell trusts a valid supplied mimeType and sniffs only when omitted. Upstream is silent; shell tests cover policy/sniffing. Owner shell; align if upstream clarifies; no upstream deviation. |
| 17 | Upload consent prompts on first passing upload and memorises per napplet. | Aligned. Shell upload allowance/consent path prompts on first passing upload per scope; tests in upload policy/consent and `upload-refused` replay. |
| 18 | VALUE allowance debited when payment authorised, no refund on failure. | Not applicable: `value` domain unexposed. |
| 19 | VALUE covering allowance replaces consent; no partial charge. | Not applicable: `value` domain unexposed. |
| 20 | KEYS modifier order/parsing. | Not applicable: `keys` domain unexposed. |
| 21 | KEYS conflicting defaultKey stays unbound. | Not applicable: `keys` domain unexposed. |
| 22 | MEDIA starts session stopped after create. | Not applicable: `media` domain unexposed. |
| 23 | MEDIA focus pause vs user pause. | Not applicable: `media` domain unexposed. |
| 24 | NOTIFY dismiss ignores another napplet ids. | Not applicable: `notify` domain unexposed. |
| 25 | LINK persisted deny is blocked-by-policy; prompt decline is user-denied. | Aligned. `link-service.ts` distinguishes persisted deny from prompt denial; `link-denied` replay verifies user-denied and prompt context; existing tests cover persisted deny. |
| 26 | CONFIG invalid defaults are not delivered. | Aligned by config service/guard validation and existing config tests; not independently formal-replayed. |
| 27 | CVM price/CEP-8 negotiation. | Not applicable: `cvm` domain unexposed. |
| 28 | POW nonce below target treated as timeout. | Not applicable: `pow` domain unexposed. |
| 29 | Repeated JSON members: last wins. | Aligned by platform `JSON.parse` behavior; no custom ambiguous parser in shell wire path. |
| 30 | Event templates read NIP-01 fields only; default content/tags/created_at; drop others before signing. | Aligned. Shell adapters normalize templates and fill created_at/content/tags as needed; `outbox` replay verifies normalized signed event/fields/signature/id. |
| 31 | Malformed request with string id gets result error; unknown types silently ignored. | Aligned in tested cases. `nip5d` replay confirms unknown type silent; runtime drops unusable-id/fire-and-forget and emits invalid-request for known malformed requests; existing runtime tests cover. Not an exhaustive replay of every NAP. |
| 32 | Request ids fresh; model counter vs SDK randomUUID. | Napplet-side implementation detail; `@napplet/sdk` uses randomUUID and freshness is what matters. No host protocol discrepancy. |
| 33 | Endpoint/channel/catalog identifiers default shapes and injectivity. | Aligned/implementation detail: catalog IDs use `nip5d:` encoding and window UUIDs are unique; channel/endpoint ids are dependency-generated. Existing manifest/gateway tests; no formal replay needed. |
| 34 | Async host work stale tagged replies have no effect after teardown/cancel. | Aligned. `identity-teardown` replay verifies no late reply after port close revocation; runtime/host services drop stale tagged replies; existing tests cover cancel/teardown. |
| 35 | Lineage a/A cardinality: only snapshots (5129), one each; reject on 15129/35129. | Aligned. Manifest parser enforces snapshot-only lineage cardinality; manifest tests cover; NIP-5D table lines 114–130. |
| 36 | `nostr:` source must decode to kind-30617 repository announcement; commit requires Git source. | Aligned. Parser validates NIP-34 kind-30617 clone URL grammar and drops invalid source/commit (gap M-01 resolved); manifest tests cover valid/invalid sources. |
| 37 | Binding retains shell.init, inc.channel.closed, media.session.ended sticky per late handler. | Partially audited: shell client shim/installed binding retains readiness environment and terminal close records per existing gateway/shim tests; media unexposed. No new deviation found; keep existing tests. |
| 38 | inc.emit normalises only napplet topics containing `?` or `#`; others opaque. | Aligned for routed convention topics by installed `@kehto/shell` binding plus LC-02 topic ceiling; existing shim/INC tests cover; not formal-replayed. |
| 39 | INTENT invalid handlerHint/convention, per-i contracts, non-dispatchable catalog entries. | Aligned for merged NAP-INTENT core via intent service/guard tests; selected-instance/launch amendments not adopted (PR #128/#148 entries). |
| 40 | Relay URL policy: wss, no userinfo, no localhost/*.localhost/*.local/*.home.arpa or dotless, no private/reserved IP. | Shell blocks wss-less, credentials/fragments, localhost/*.localhost/*.local, private/reserved IPs and metadata via relay/network policy; it does not generally block dotless or `*.home.arpa` names (model stricter choice). Upstream requires private/disallowed host blocking; REG-06 records DNS-time limit. Existing relay/network tests; model difference documented. |
| 41 | Foreign pubkey publish template refused, never re-stamped. | Not independently verified in this pass; no formal trace asserts it. Shell normalization handles NIP-01 event templates and existing relay/outbox tests cover signing templates. Owner shell; add targeted regression or remove when upstream clarifies NAP-POW verbatim/reject behavior. |
| 42 | OUTBOX subscriptions have no outbox.eose; matching-empty subscribe sends nothing until closed. | Upstream removed outbox.eose; shell outbox service relies on installed `@kehto/services` stream lifecycle and existing outbox tests. Not independently replayed; no new deviation recorded. |
| 43 | RESOURCE MIME allowlists per scheme; SVG raster overflow/timeout gives decode-failed; lowercase hex hashtree. | Shell sniffs and enforces a default response MIME allowlist, rasterizes safe SVG with caps or returns decode-failed, and rejects raw SVG; default excludes PDF/octet-stream and is not per-scheme (stricter model-default difference, upstream silent on exact list). Hashtree resolver absent REG-03. Existing resource tests. |
| 44 | UPLOAD per-napplet policy via Cfg.policyFor. | Shell provides `resolvePolicy(windowId)` hook (can vary per window) but current platform wiring uses uniform shell policy; model can vary. Upstream requires per-napplet enforcement, a uniform policy is valid; no deviation. Existing upload tests; optional configuration. |
| 45 | CVM client request id memory per endpoint/server. | Not applicable: `cvm` domain unexposed. |
| 46 | KEYS browser-reserved shortcut policy. | Not applicable: `keys` domain unexposed. |
| 47 | CONFIG core subset details: secret-with-default every type, typed constraints, array enum, schema additionalProperties, root required schemaError. | Implementation baseline uses config-service-guard/`@kehto/services` validation and schemaError pushes; existing config guard tests cover; not independently formal-replayed. No new deviation found. |
| 48 | Upstream-undefined behaviour: media source, gift-wrap depth, sidecars, upload cancel, single relay.query result. | Shell unwraps NIP-59 gift wraps to inner rumor and delivers plaintext (RL-01, `incoming-decryption.test.ts`); no sidecar resources are ever sent (sidecar pre-resolution dormant/default off); there is no upload cancel wire (declined consent only); `relay.query` returns one result; media unexposed. Upstream-undefined resolutions aligned. |
| 49 | SHELL check signature/manifest/exposure rules (PR #142). | Not adopted: PR #142 open; live head differs from model pinned `b9b0b7e`. `shell-check` replay test asserts no reply; entry under amendments not adopted. |
| 50 | INTENT launch target/confirmation/absent handling (PR #148). | Not adopted: PR #148 closed unmerged. No intent.launch implementation; `intent-launch`/`intent-launch-teardown` trace dispositions. |
| 51 | INTENT selected-instance delivery (PR #128). | Not adopted: PR #128 open. Existing intent tests cover merged core only; `intent` trace disposition partial. |
| 52 | IDENTITY results with error use primary field defaults (profile null, etc.), broader than PR #155. | PR #155 open; `@kehto/services` 0.36.2 emits `profile: null` fallback on profile errors, satisfying nullable profile. Other query defaults not fully audited; dependency/shell. |
| 53 | Runtime forgets torn-down ports/instance ids. | Behavior aligned with teardown/replay (`identity-teardown`, `nip5d`); internal memory bookkeeping not observable; no protocol issue. |
| 54 | Persisted set: storage values, CONFIG schemas/values, intent defaults, LINK rules, UPLOAD consent, allowances. | Partially aligned and upstream-permitted: storage values, config values, intent defaults, link rules, upload consent persist in shell stores; CONFIG schemas are per-window in-memory in `@kehto/services` 0.36.2 and dropped on destroy; allowances for unexposed domains n/a. Upstream MAY persist config; dependency difference, owner shell/dependency. |
| 55 | CONFIG schemas persist as raw JSON/version text and re-register on restore. | Not implemented: schemas are runtime per-window in installed services; config values persist. Optional behavior table; owner shell/dependency; removal when runtime/shell adds schema persistence and tests. |
| 56 | Components remember which scopes they wrote. | Model-internal bookkeeping for persistence enumeration; not a wire requirement; no shell action. |
| 57 | Removed windows are intervals with no unbounded list in proofs. | Model proof/memory bound only; shell generates fresh window ids, persists/restores active ids, and removes windows/revokes; no protocol discrepancy. |
| 58 | Oracle host stand-ins (hash/signature/sniff/rasterizer/metadata). | Model oracle implementation detail only; replay harness uses the real host boundary implementations with only external boundaries stubbed. No shell behavior obligation. |
| 59 | Finite policy forms in model config. | Model oracle representation; shell policy uses platform adapters/options; no protocol field. |
| 60 | Codec formats: objects, `t` tags for model constructors, optional omission, base64 bytes. | Wire envelope follows NIP-5D; replay harness asserts semantic fields/signatures rather than model `t` bookkeeping. Existing crypto/signature verification tests. Aligned at wire boundary; model-internal tagged forms not copied. |
| 61 | Srcdoc insertion point scanning comments/doctype/head. | Observable upstream requirement is CSP first in head and bootstrap before napplet scripts: gateway uses `@kehto/shell prepareNappletSrcdoc` after artifact verification; browser test verifies CSP meta is first head element and prelude executes. Model tokenizer edge cases are not reimplemented; no protocol gap. |
| 62 | CSP attribute quoting/escaping. | Installed `@kehto/shell` emits CSP meta; browser test verifies baseline `default-src 'none'`, `connect-src 'none'`, no unsafe-eval, and CSP first element. Model exact attribute-rendering algorithm is implementation detail; no protocol gap. |
| 63 | Bootstrap surface: namespace only exposed domains/methods; no reachable port. | Aligned at exposed surface: browser test scans window/namespace for reachable ports and asserts exact 12 domain keys; installed bootstrap/client shim installs request methods. Per-method model table not fully diffed; no deviation found. |
| 64 | Script-data parsing for bootstrap injection safety. | Model rendering tokenizer detail; real iframe tests exercise installed bootstrap + client shim injection and CSP ordering. No protocol discrepancy; model oracle detail not copied. |

## Optional behaviour dispositions

| Optional behaviour / MAY or unquantified SHOULD | Status in this shell | Owner / removal condition |
| --- | --- | --- |
| NIP-5D CI reachable-port scan (line 37) | Implemented in `tests/browser/nip5d-transport.spec.ts` scanning `window` and `window.napplet` for MessagePort values. | Shell tests; keep permanently. |
| NIP-89 shell handler publication (NIP-5D lines 291–327) | Not implemented; optional MAY; recorded REG-04/M-05. | Shell; implement and test if published, then remove dormant entry. |
| THEME font/background URL validation | Not implemented; shell theme payload is color palette only; no URL values emitted. Upstream optional/MAY validation. | Shell; when theme gains URL values, validate under link/resource policy and add tests. |
| RELAY subscription-filter limits | Implemented via `validateFilters` request limits and `limitServiceSubscriptions` subscription cap. | Shell/nostr-engine; keep tests. |
| OUTBOX NIP-66 relay selection | Not implemented; suggestion hook returns empty list. | Shell; optional. |
| OUTBOX broad-query and fallback limits/subscription counts | Partial: filter limits, relay list cap (4 per category), max relays and timeouts exist; no separate broad-query cap beyond request/subscription limits. | Shell; optional, add if upstream quantifies. |
| OUTBOX sidecar resource pre-resolution | Not implemented; sidecars default off/dormant (R-04). | Shell/dependency; implement hydration only when sidecars enabled, with tests. |
| OUTBOX relay plan redaction | Not implemented; upstream/model optional redaction is not enabled. | Shell; optional. |
| INC open rate limits | Implemented as shell policy LC-03 (10 per 10 s per subject lifecycle). | Shell; keep tests, remove numeric override if upstream standardizes. |
| INC buffer bounds | Partial: shell topic ceiling LC-02; channel/retained event bounds are dependency-owned `@kehto/runtime` limits. | Dependency/shell; add shell-side bounds only if dependency fails. |
| INC emit ACLs | Not implemented beyond exposed-domain admission and existing permission/ACL routing; optional. | Shell; add if needed with policy tests. |
| INTENT invocation rate limits | Not implemented; optional. | Shell; optional. |
| INTENT uninstalled recommendation discovery | Not implemented; optional MAY; discovery requires no backend. | Shell; optional. |
| UPLOAD metadata-stripping policy visibility | Implemented in `apps/shell/src/upload-consent.ts` privacy section and `stripMetadataPolicy` consent context; tests in upload policy/consent. | Shell; keep tests. |
| UPLOAD multi-mirror fallbackUrls | Not implemented; upload service uses the first configured server; optional. | Shell; add mirror fallback with tests if required. |
| VALUE allowance recurrence/target binding | Not applicable: `value` unexposed. | Shell roadmap; implement full domain before exposure. |
| CVM per-napplet concurrency limits | Not applicable: `cvm` unexposed. | Shell roadmap; implement full domain before exposure. |
| NOTIFY urgent consent | Not applicable: `notify` unexposed. | Shell roadmap; implement full domain before exposure. |
| DISPLAY update-rate bounds | Not applicable: `display` unexposed. | Shell roadmap; implement full domain before exposure. |
| KEYS caps on actions per napplet | Not applicable: `keys` unexposed. | Shell roadmap; implement full domain before exposure. |
| RESOURCE single-flight caching | Implemented in `resource-service.ts` with in-flight cache and rejection-safe cleanup. | Shell; keep tests. |
| RESOURCE per-minute rate limits | Implemented in `resource-service.ts` default 60 requests/minute plus in-flight/quota limits. | Shell; keep tests. |
| MEDIA promoted (detached) playback | Not applicable: `media` unexposed. | Shell roadmap; implement full domain before exposure. |
| CONFIG config.settingsOpened acknowledgement | Not implemented in config guard/`@kehto/services`; optional. | Shell/dependency; add when settings UI integration needs it. |
| CONFIG $version migration across artifact hashes | Not implemented; version non-decreasing validation exists, no cross-artifact migration. Optional MAY. | Shell/dependency; add migration and tests if required. |
| IDENTITY initial identity.changed push; optional ACL/redaction | Initial push implemented in platform bootstrap after message/port bind; no additional identity:read ACL/redaction beyond exposed-domain admission. | Shell; optional ACL/redaction if upstream requires it. |
| LINK prompt context, persisted decisions, rate limit, IDN display | Implemented in link service/prompt; existing gap L-01/L-02/L-04 resolved and tests cover. | Shell; keep tests. |

## Formal trace dispositions (all 44 traces)

The deterministic replay suite in `apps/shell/src/formal-trace-replay.test.ts` reads copied input/output fixtures from `tests/formal/traces/` and exercises the real shell bridge/runtime/host path with only external boundaries stubbed. Assertions are semantic protocol outcomes, not model bookkeeping. Traces not replayed have explicit reasons, owners, and removal conditions below.

| Trace | Disposition | Coverage, reason, owner, removal |
| --- | --- | --- |
| `relay-query-signed` | Replayed | Signed profile event fields/signature, EOSE, unsubscribe/close and result request ID `c3` asserted; `formal-trace-replay.test.ts`. |
| `nip5d` | Replayed | Unbound port/unknown type silence and second-hello revocation `second-hello` asserted; browser spec covers real-iframe pre-handoff/occupied/child/load/port-close/teardown paths. |
| `shell-check` | Unsupported (open amendment) | NAP-SHELL PR #142 `shell.check` not adopted; replay asserts no reply. Owner shell/upstream; remove when PR merges, implement full current API, and assert results. |
| `identity-teardown` | Replayed | Port close revocation `port-closed`, no late reply after pending host stream completes; `formal-trace-replay.test.ts`. |
| `storage-quota` | Replayed | Real runtime quota refusal for configured quota; `formal-trace-replay.test.ts`. ST-02 overwrite double-count blocker is REG-01 with `it.fails` reference. |
| `resource-redirect` | Replayed | Redirect to private metadata address refused `blocked-by-policy` after one fetch; `formal-trace-replay.test.ts`. DNS-time limitation REG-06. |
| `outbox` | Replayed (happy publish path) | Consent prompt, signing, normalized relay map and event fields verified; `formal-trace-replay.test.ts`. Unresolved-toInboxes difference is decision 14; optional outbox features in optional table. |
| `link-denied` | Replayed | Prompt context, denied result `user-denied`, no external open; `formal-trace-replay.test.ts`. |
| `upload-refused` | Replayed (adapted rail/shape) | Shell-advertised Blossom rail consent refusal and literal NIP-96 rail policy denial both asserted with no network; result is top-level error per NAP-UPLOAD shell behaviour rather than model wrapped cancelled result (upstream open issue). Owner shell; align if upstream resolves. |
| `relay-ciphertext` | Replayed | Ciphertext publish refused before sign/publish; plaintext `publishEncrypted` encrypted then signed/published; local heuristic LC-01. |
| `config` | Exposed, not replay-selected | Existing config-service-guard/shim tests cover core schema, errors, defaults; owner shell/tests; replay when config protocol changes. |
| `identity` | Exposed, not replay-selected | Existing identity service tests cover queries/pushes; `identity-teardown` covers teardown; owner shell/tests; replay on protocol changes. |
| `identity-examples` | Exposed, not replay-selected | Existing identity service/provider tests cover result shapes; owner shell/tests; replay on protocol changes. |
| `inc` | Exposed, not replay-selected | Existing INC shim/limit/adapter tests cover channels/emit/limits; C-02 blocker REG-02; owner shell/tests; replay when INC changes or dependency fixes reason. |
| `inc-channel` | Exposed, not replay-selected | Existing INC channel lifecycle tests cover open/close/broadcast; C-02 REG-02; owner shell/tests; replay when dependency fixes or INC changes. |
| `inc-named` | Exposed, not replay-selected | Existing INC binding/convention tests cover endpoint/channel naming; owner shell/tests; replay on protocol changes. |
| `intent` | Exposed, partially unsupported amendment | Merged NAP-INTENT core covered by existing intent tests; trace targets selected-instance/PR #128 or launch surfaces not adopted. Owner shell/upstream; remove partial disposition when amendments merge/implement. |
| `intent-launch` | Unsupported (closed unmerged PR #148) | `intent.launch` not part of governing merged NAP-INTENT; no implementation. Owner shell; only reconsider if PR reopened/merged and implemented. |
| `intent-launch-teardown` | Unsupported (closed unmerged PR #148) | Same as `intent-launch`; no launch/teardown replay target. Owner shell; only reconsider if PR adopted. |
| `link` | Exposed, not replay-selected | Existing link-policy/shim tests cover opened/denied/rate/persist/IDN; `link-denied` covers denial; owner shell/tests; replay on changes. |
| `relay-publish` | Exposed, not replay-selected | Existing relay service/publisher tests cover publish/signing/policy; `relay-ciphertext` covers ciphertext; owner shell/tests; replay on changes. |
| `relay-query` | Exposed, not replay-selected | Signed variant `relay-query-signed` replays query/EOSE/result; existing query tests cover other forms; owner shell/tests; replay on changes. |
| `relay-subscribe` | Exposed, not replay-selected | Existing relay subscription handle/lifecycle tests cover subscribe/close/events; owner shell/tests; replay on changes. |
| `resource-cancel` | Exposed, not replay-selected | Existing shim/resource tests cover abort/idempotent cancel/rejections; sidecar hydration dormant; owner shell/tests; replay on changes. |
| `resource-data` | Exposed, not replay-selected | Existing resource-service tests cover data URL decode/sniff/allowlist; owner shell/tests; replay on changes. |
| `resource-fetch` | Exposed, not replay-selected | Existing resource-service policy/limit/error tests cover HTTP fetch/size/timeout/redirect; REG-06 platform limits; owner shell/tests; replay on changes. |
| `restore` | Exposed, not replay-selected | Existing open-napplets/window-manager/browser restore tests cover persisted window ids/settings; owner shell/tests; replay on changes. |
| `sha256` | Exposed, not replay-selected | Existing manifest/artifact/resource hashing tests cover SHA-256 verification; owner contract/tests; replay on changes. |
| `shell` | Exposed, partially unsupported amendment | Merged shell.ready/init/supports covered by existing gateway/shell tests; trace includes or depends on PR #142 shell.check. Owner shell/upstream; remove partial when PR merges and full current API implemented. |
| `storage` | Exposed, not replay-selected | Existing storage shim/runtime tests cover get/set/remove/keys/scopes; `storage-quota` covers quota refusal; REG-01 overwrite blocker; owner shell/tests; replay on changes. |
| `storage-examples` | Exposed, not replay-selected | Existing storage shim/provider tests cover documented examples/result projection; owner shell/tests; replay on changes. |
| `theme` | Exposed, not replay-selected | Existing theme/settings/browser tests cover get/changed/colors; optional URL validation absent; owner shell/tests; replay on changes. |
| `theme-full` | Exposed, not replay-selected | Existing theme broadcast/push tests cover palette and eligibility; optional font/background URL validation absent; owner shell/tests; replay on changes. |
| `upload` | Exposed, not replay-selected | Existing upload-service policy/sniff/consent/quota/metadata tests cover upload path; `upload-refused` covers refusal; owner shell/tests; replay on changes. |
| `upload-info` | Exposed, not replay-selected | Existing upload-service policy/info tests cover rails/limits; owner shell/tests; replay on changes. |
| `cvm` | Unexposed domain | Domain not exposed; no conformance duty while unexposed. Owner shell roadmap; implement full NAP-CVM and tests before exposure. |
| `cvm-registry` | Unexposed domain | Domain not exposed; no conformance duty while unexposed. Owner shell roadmap; remove only if CVM exposed and implemented. |
| `display` | Unexposed domain | Domain not exposed; no conformance duty while unexposed. Owner shell roadmap; remove only if display exposed and implemented. |
| `keys` | Unexposed domain | Domain not exposed; no conformance duty while unexposed. Owner shell roadmap; remove only if keys exposed and implemented. |
| `media` | Unexposed domain | Domain not exposed; no conformance duty while unexposed. Owner shell roadmap; remove only if media exposed and implemented. |
| `notify` | Unexposed domain | Domain not exposed; no conformance duty while unexposed. Owner shell roadmap; remove only if notify exposed and implemented. |
| `pow` | Unexposed domain | Domain not exposed; no conformance duty while unexposed. Owner shell roadmap; remove only if pow exposed and implemented. |
| `value` | Unexposed domain | Domain not exposed; no conformance duty while unexposed. Owner shell roadmap; remove only if value exposed and implemented. |
| `value-send-refused` | Unexposed domain | Domain not exposed; no conformance duty while unexposed. Owner shell roadmap; remove only if value exposed and implemented. |

Model traces for `value-send-refused`, `cvm`, `display`, `keys`, `media`, `notify`, `pow` are therefore intentionally not replayed; their absence is recorded above rather than silently skipped.

## Skipped or weakened checks

| Check | Disposition and reason | Owner / removal condition |
| --- | --- | --- |
| Official conformance `lifecycle/clean-teardown` skip in `scripts/manifest-conformance.mjs` `ALLOWED_SKIPS` | The official conformance runner reports this single skip in the current headless manifest check; the manifest gate still fails on any other skip/failure and requires every manifest check to pass. Browser tests separately cover real teardown/revocation. | Tests; remove from `ALLOWED_SKIPS` when the runner supports the check in this environment. Register entry exists per AGENTS rule. |
| ST-02 `it.fails` reference test in `apps/shell/src/formal-trace-replay.test.ts` | Expected to fail until REG-01 dependency fix; it documents the exact overwrite-near-quota defect without patching `node_modules`. It is not a silent skip. | Dependency/shell; when runtime fix lands, flip assertion/test to normal pass and remove REG-01 and this row. |
| Failed WebRTC lock browser assertions | Assert current installed shell behaviour (zero-port hello, frame removed, no session) because REG-05 dependency cannot be patched in place; NIP-5D line 369 constructor-removal requirement is tested separately. | Dependency/shell; after dependency fix assert zero hello/unset marker and remove REG-05/this row. |
| `shell-check` replay asserts no reply | Deliberate unsupported disposition while NAP-SHELL PR #142 is open; not a pass claim for `shell.check`. | Shell/upstream; implement PR after merge and convert to positive replay assertions. |
| Upload refusal result-shape adaptation | `upload-refused` uses shell top-level error (`user cancelled`/`policy denied`) per NAP-UPLOAD error-before-upload and shell wire behaviour; model wraps as cancelled result. Both rails are still asserted with no network. | Shell/upstream; align if upstream resolves the open result-shape issue. |
| Model bootstrap-lock check in optional workflow only | `scripts/check_bootstrap_lock.py` requires Lean bootstrap generation and Chromium; it runs in optional manual/scheduled `.github/workflows/formal-model.yml`, not the hot PR/Pages gate, by goal design. | CI; keep optional; do not bypass manifest conformance/Pages gates. |

## MPL-2.0 provenance and model disclaimer

- Formal repository: `https://github.com/nostrocket/Nostr-Applet-Protocol-Formal-Verification`, pinned commit `0ffc82f59adba7de8e7aaa94bcebad8d1be79628` (2026-12-17), licence MPL-2.0.
- `tests/formal/LICENSE` is a verbatim copy of the formal repository `LICENSE`; the optional workflow checks it against the fetched pinned commit.
- `tests/formal/traces/` contains 10 copied trace pairs (20 files) listed in `tests/formal/PROVENANCE.md`; no formal Lean source, oracle binary, or runtime dependency is vendored or added to normal builds.
- The deterministic replay tests use the fixtures as oracle expectations only and assert protocol semantics on the real shell path; they do not require Lean, elan, or network access.
- The model proves a design, not this shell or SDK. Browser sandbox/CSP/MessagePort source guarantees and cryptography are assumptions of the model, not proofs; this register records the shell-side tests and dependency blockers that cover those assumptions operationally.
- The optional workflow `.github/workflows/formal-model.yml` is manual/scheduled only and is not called by `.github/workflows/ci.yml` or `.github/workflows/pages.yml`; manifest-enabled conformance and Pages verify -> build -> deploy gates remain unchanged.

## Reconciliation with gap log

`docs/NAP-SPEC-GAPS.md` is the historical audit/evidence log and links here as canonical register. Open gap IDs map as follows: REG-01 = ST-02, REG-02 = C-02, REG-03 = R-03, REG-04 = M-05, REG-05 = failed-WebRTC-lock model divergence (not an upstream violation), REG-06 = SPEC-03 platform limitation. All other gap findings remain resolved as recorded in that log; no finding is silently dropped or reclassified.

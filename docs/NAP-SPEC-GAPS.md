# Napplet Spec Gap Log

Audit of gaps between the living Napplet Specifications (NAPs), NIP-5D, and this shell's implementation.

## Canonical conformance register

The canonical checked-in deviation, local-convention, formal-model, skipped-check, and licensing record is [CONFORMANCE-REGISTER.md](CONFORMANCE-REGISTER.md). This document remains the historical audit and per-finding evidence log. Current open dispositions are linked there: REG-01 = ST-02, REG-02 = C-02, REG-03 = R-03, REG-04 = M-05, REG-05 = failed-WebRTC-lock model divergence, and REG-06 = SPEC-03. Do not report a status here that conflicts with the register.

## Audit baseline

| Item | State at audit time |
| --- | --- |
| Repository | `/Volumes/SSD/git/nostrocket/SEC08/shell` |
| Commit | `81a6d87ecdf887337df9805a4b60d2e553245621` (problem: deployments do not identify their commit) |
| `napplet/naps` master | `naps/NAP-IDENTITY.md`, `naps/NAP-INC.md`, `naps/NAP-INTENT.md`, `naps/NAP-SHELL.md`, `naps/NAP-THEME.md`, `projections/web.md` (plus `ARCHETYPES.md`) |
| Draft / open PRs audited | NAP-RELAY #2 open head `9f30b35053`; NAP-STORAGE #3 open head `4f4cf0ca7e`; NAP-CONFIG #14 open head `bed9cb5b1e`; NAP-OUTBOX #32 open head `8865f73d52`; NAP-UPLOAD #33 open head `f5cc981e52`; NAP-LINK #53 open head `100e5c939a` |
| NAP-RESOURCE | PR #13 API reports merged (`merged_at 2026-07-03T10:55:15Z`, head `8c0645d32c`), but `naps/NAP-RESOURCE.md` is absent from the master tree. Audited against PR #13 head; see SPEC-02. |
| NIP-5D | PR #2303 head (`5D.md`) |
| Installed protocol packages | `@kehto/shell` 0.20.0, `@kehto/runtime` 0.22.0, `@kehto/services` 0.20.0, `@napplet/*` 0.31.1 |
| Scope | Documentation-only audit. No source files were modified. |

This table is the original audit snapshot. Current dependency versions, open dispositions, formal-model coverage, and trace dispositions are in [CONFORMANCE-REGISTER.md](CONFORMANCE-REGISTER.md) and the resolution summary below.

### Method

- Every finding names the governing spec text and the implementation evidence.
- `@kehto/*` evidence line numbers refer to the installed package bundles under `packages/kehto-adapters/node_modules/@kehto/*/dist/index.js`; workspace evidence refers to repository source.
- Severity reflects protocol/compliance and security impact, not implementation effort: **Critical** = mandatory core security/transport invariant absent; **High** = mandatory behavior missing or unsafe; **Medium** = mandatory or strong SHOULD gap with bounded impact; **Low** = API shape, edge-case, or advisory deviation.
- Owner labels: **shell** (`apps/shell`, `packages/nostr-engine`, `packages/host-services`, `packages/napplet-gateway`, shell tests), **contract** (`packages/platform-contract`, `packages/napplet-manifest`), **dependency** (installed `@kehto/*` packages — needs upstream or wrapper work), **napplet** (`napplets/*`), **tests** (test/fixture harness).
- Spec contradictions and standards/platform gaps are logged separately in the appendix rather than counted as implementation findings.

## Summary

| Domain | IDs | Critical | High | Medium | Low | Total |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| NIP-5D transport and sandbox isolation | T-01–T-08 | 2 | 4 | 2 | 0 | 8 |
| NAP-SHELL | S-01–S-03 | 0 | 2 | 1 | 0 | 3 |
| NAP-IDENTITY | ID-01 | 0 | 0 | 1 | 0 | 1 |
| NAP-THEME | TH-01 | 0 | 0 | 1 | 0 | 1 |
| NAP-INTENT | I-01–I-05 | 0 | 3 | 1 | 1 | 5 |
| NAP-INC | C-01–C-05 | 0 | 2 | 2 | 1 | 5 |
| NAP-STORAGE | ST-01–ST-03 | 0 | 1 | 2 | 0 | 3 |
| NAP-CONFIG | CF-01–CF-06 | 0 | 2 | 3 | 1 | 6 |
| NAP-RESOURCE | R-01–R-06 | 0 | 3 | 3 | 0 | 6 |
| NAP-LINK | L-01–L-04 | 0 | 0 | 2 | 2 | 4 |
| NAP-UPLOAD | U-01–U-04 | 0 | 1 | 1 | 2 | 4 |
| NAP-RELAY | RL-01–RL-05 | 1 | 0 | 3 | 1 | 5 |
| NAP-OUTBOX | OB-01–OB-07 | 0 | 1 | 4 | 2 | 7 |
| Manifest and NIP-5D installation | M-01–M-05 | 0 | 0 | 3 | 2 | 5 |
| Napplet and test/fixture legacy usage | N-01–N-02 | 0 | 0 | 1 | 1 | 2 |
| **Total** | **65 findings** | **3** | **19** | **30** | **13** | **65** |
## Resolution summary

Resolution snapshot (post-remediation): dependencies `@kehto/shell` 0.40.0, `@kehto/runtime` 0.33.0, `@kehto/services` 0.36.2, `@napplet/core` 0.46.0, `@napplet/nap` 0.45.1, `@napplet/conformance` 0.33.0; living specs re-verified, with NAP-RESOURCE audited against PR #80 head `ae5b9c64` (SPEC-02).

| Status | Count | IDs |
| --- | ---: | --- |
| Resolved | 61 | all findings except C-02, ST-02, R-03, M-05 |
| Blocked (dependency) | 2 | C-02, ST-02 |
| Partially resolved (dependency/resolver blocked) | 1 | R-03 (data/blossom/nostr implemented; hashtree resolver missing) |
| Documented dormant | 1 | M-05 |

Per-finding resolution notes below name implementation, tests, or the exact blocker and proposed upstream change. The canonical disposition record, including formal-model decisions, trace dispositions, local-only conventions, skipped checks, and MPL-2.0 provenance, is [CONFORMANCE-REGISTER.md](CONFORMANCE-REGISTER.md). Platform limitations in R-01/R-02 remain tracked in SPEC-03. Shell policy choices delegated by specs: C-03 topic ceiling 1024 UTF-8 bytes; C-05 INC channel-open limit 10 per 10 s sliding window per subject lifecycle; M-02 trusted-local built-ins behind explicit opt-in and local provenance principal.

---

## 1. NIP-5D transport and sandbox isolation

### T-01 — No MessagePort handshake; NAP traffic uses window.postMessage
- **Status:** Resolved. Upgraded to `@kehto/shell` 0.40.0 (NIP-5D `napplet.hello` MessagePort handshake). `apps/shell/src/platform.ts` (`BrowserWindowBridge` and outbound interposition) and `packages/napplet-gateway/src/window-manager.ts` route NAP traffic over the transferred port. Tests: `packages/kehto-adapters/test/shell-adapter.test.ts` (bound-port pushes), `packages/napplet-gateway/test/napplet-client-shim.test.ts` (port requests), `tests/browser/shell.spec.ts` fixture isolation and unregistered-source checks.
- **Severity:** Critical
- **Owner:** Dependency (`@kehto/shell`) + shell bridge wiring
- **Spec:** NIP-5D Transport lines 31–35, 45: the shell initiates `napplet.hello` with a transferred `MessageChannel` port; all NAP messages MUST travel over that port; the shell MUST NOT send NAP messages via `iframeWindow.postMessage`.
- **Evidence:** `packages/kehto-adapters/node_modules/@kehto/shell/dist/index.js:1284-1462` (injected namespace prelude posts envelopes with `parent.postMessage` at 1293); `createShellBridge` 1174–1225 and `postShellInit` 1155–1164 (window-level delivery); `apps/shell/src/platform.ts:42-76` (`BrowserWindowBridge.accept` only handles window message events at 63–68); `packages/napplet-gateway/src/window-manager.ts:183-239` (iframe receives `srcdoc` document; registration binds `iframe.contentWindow`).
- **Impact / required change:** Implement the NIP-5D `napplet.hello` transfer handshake and move every NAP request, response, and push onto the transferred port. Window-level messaging must be limited to the hello/lifecycle messages NIP-5D allows.

### T-02 — Identity binds to iframe.contentWindow before load, not to a validated hello port
- **Status:** Resolved. `@kehto/shell` 0.40.0 `originRegistry` maps the iframe source window to `windowId` before load; identity binds to a single verified port on `napplet.hello`, and post-handoff window messages or failed hello tear down. `NappletWindowManager.handleRevoked` removes windows and the platform unregisters runtime state. Tests: shell-adapter "revokes a binding on post-handoff window messages", gateway readiness-timeout/registration tests, browser unregistered-source and fixture isolation tests.
- **Severity:** Critical
- **Owner:** Dependency (`@kehto/shell`) + shell/gateway
- **Spec:** NIP-5D Identity lines 72–84: compute `(dTag, artifactHash)` from the verified manifest; verify `napplet.hello` on the transferred port, bind the port to the verified identity, and treat hello failure as a bootstrap failure.
- **Evidence:** `apps/shell/src/platform.ts:45-58` registers the origin/identity against `identity.source` (the iframe `contentWindow`) before the document is written; `packages/napplet-gateway/src/window-manager.ts:196-239` registers identity at 214 then assigns `iframe.srcdoc` at 239; `BrowserWindowBridge.accept` (platform.ts 63–68) accepts only `shell.ready` and never validates a port or hello payload; there is no hello timeout/bootstrap fault, port binding, or port-close revocation path.
- **Impact / required change:** Bind identity only after validating `napplet.hello` on the shell-created port, tie all service authorization to that port, close/revoke on invalid hello or port close, and remove pre-load window binding.

### T-03 — Embedding document lacks frame-src 'none' CSP before iframe creation
- **Status:** Resolved. `apps/shell/index.html` enforces `frame-src 'none'` via CSP meta, and `@kehto/shell` 0.40.0 `prepareNappletSrcdoc` verifies the embedding policy before iframe creation; the window manager refuses load when srcdoc preparation fails. Tests: gateway "builds injected srcdoc responses from trusted bytes while keeping raw route bytes untouched" and browser fixture loading.
- **Severity:** High
- **Owner:** Shell
- **Spec:** NIP-5D Identity line 70: the embedding document MUST enforce `frame-src 'none'` (CSP) before creating any napplet iframe, and MUST NOT load a napplet when it cannot ensure this.
- **Evidence:** `apps/shell/index.html:1-18` contains no CSP `meta` or header for the shell document; only napplet artifact responses carry CSP (`packages/napplet-gateway/src/response-builder.ts:7,27-53`). `window-manager.ts` creates the iframe without checking embedding-document policy.
- **Impact / required change:** Enforce `frame-src 'none'` on the shell/embedding document before iframe creation (meta tag may lack `frame-ancestors` but `frame-src` is supported), and refuse napplet load if the policy cannot be confirmed.

### T-04 — WebRTC constructors are not removed from napplet global scope
- **Status:** Resolved. `@kehto/shell` 0.40.0 prelude removes RTC* own properties (including vendor-prefixed variants) as non-writable/non-configurable `undefined`; `packages/napplet-gateway/src/response-builder.ts` no longer injects a custom sealed-globals prelude. Tests: gateway raw/injected srcdoc test and browser fixture isolation dataset.
- **Severity:** High
- **Owner:** Dependency (`@kehto/shell` prelude / `@napplet` helpers) or shell response builder
- **Spec:** NIP-5D Security line 369: the shell MUST remove every `RTC*` own property from the napplet global object, including vendor-prefixed variants, making them non-writable and non-configurable `undefined`.
- **Evidence:** `packages/napplet-gateway/src/response-builder.ts:9-10` seals only `nostr, fetch, WebSocket, EventSource, XMLHttpRequest, localStorage, sessionStorage, indexedDB, caches, __platformTestSignEvent`; no `RTCPeerConnection`, `RTCDataChannel`, `RTCSessionDescription`, or `webkit*/moz*` aliases are removed.
- **Impact / required change:** Extend the sealed-globals prelude to enumerate and delete/lock all `RTC*` own properties and prefixed aliases.

### T-05 — No teardown on replacement, navigation, second hello, port close, or second load
- **Status:** Resolved. `@kehto/shell` 0.40.0 `observeFrame` rejects child browsing contexts and detects second load/navigation, the hello port accepts one bind, and port close revokes; `window-manager.ts` observes frames and `handleRevoked` removes windows while the platform unregisters identity/runtime state. Tests: shell-adapter revocation/push tests, gateway readiness/tamper teardown tests, browser "closing a Napplet removes its window and authenticated session".
- **Severity:** High
- **Owner:** Shell + dependency
- **Spec:** NIP-5D Identity lines 84–98: teardown MUST occur on a second hello/window message, a second load/navigation, a port close, or an error; close the port explicitly; reject child browsing contexts (e.g. `contentWindow.length > 0`).
- **Evidence:** `packages/napplet-gateway/src/window-manager.ts:229-238` clears `iframe.onload` after first load; no second-load or navigation teardown handler exists; no `iframe.contentWindow.length > 0` check; `BrowserWindowBridge` (platform.ts 42–76) has no port tracking/close; teardown only runs on explicit window destroy or startup failure (window-manager 254–287; platform 69–75).
- **Impact / required change:** Wire NIP-5D lifetime checks to the frame: detect second load/navigation and replace/close port, reject nested browsing contexts, close port on teardown, and unregister identity/runtime state on any revocation signal.

### T-06 — Console capture uses window-level postMessage and patches console
- **Status:** Resolved. Deleted `packages/napplet-gateway/src/console-prelude.ts`; console capture no longer posts `__rocketshell.console` window messages, the dead console-message parser/constant was removed from `apps/shell/src/napplet-console-store.ts`, and `response-builder.ts` serves artifact bytes with only the NIP-5D wrapper. Tests: gateway "builds injected srcdoc responses from trusted bytes while keeping raw route bytes untouched"; no post-handoff non-hello window messages remain.
- **Severity:** High
- **Owner:** Shell
- **Spec:** NIP-5D Transport line 35 (only window-level message is `napplet.hello`), Identity lines 86–89 (post-handoff window messages are replacement signals), Security line 350 (injection limited to `window.napplet` except capability removal).
- **Evidence:** `packages/napplet-gateway/src/console-prelude.ts:5-49` patches `console` methods and sends `__rocketshell.console` messages via `parent.postMessage` at line 45; `response-builder.ts:30` concatenates this prelude into the napplet document.
- **Impact / required change:** Move console capture onto the NAP port or remove it from the protocol surface; do not post non-hello window messages after handoff, and keep injected script compatible with the NIP-5D injection constraint.

### T-07 — No refusal/prevention of nested browsing contexts or prerender/preconnect hints
- **Status:** Resolved. `@kehto/shell` 0.40.0 `prepareNappletSrcdoc` scans/removes forbidden nested browsing-context markup and prerender/preconnect/dns-prefetch hints, and `observeFrame` rejects child contexts. Tests: gateway srcdoc sanitization test and browser fixture isolation.
- **Severity:** Medium
- **Owner:** Shell / dependency
- **Spec:** NIP-5D Identity lines 92–94 and Security lines 371–377: SHOULD prevent/reject nested `iframe/frame/frameset/object/embed/portal/fencedframe` contexts and `<link rel="prerender|preconnect|dns-prefetch">`.
- **Evidence:** `packages/napplet-gateway/src/response-builder.ts:7` CSP has `frame-src 'none'` and `object-src 'none'` for content policy, but there is no markup scan/prevention for `portal`/`fencedframe`/`frameset`/`embed` or `<link rel=...>` hints; `window-manager.ts` performs no DOM inspection of the verified artifact before assigning `srcdoc`.
- **Impact / required change:** Add pre-load artifact HTML checks/removal (or reject) for forbidden browsing-context elements and link resource hints.

### T-08 — Injected CSP and markup differ from NIP-5D baseline
- **Status:** Resolved. CSP baseline and injection now come from `@kehto/shell` 0.40.0 `prepareNappletSrcdoc` (NIP-5D baseline, including media-src handling) instead of the custom nonce/CSP rewriting that was in `response-builder.ts`; raw artifact responses remain untouched. Tests: gateway srcdoc/raw route test and browser fixture startup tests.
- **Severity:** Medium
- **Owner:** Shell
- **Spec:** NIP-5D Security lines 357–359 (CSP baseline: `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'` — no `unsafe-inline`/`unsafe-eval`; `media-src 'none'` baseline) and line 350 injection constraint.
- **Evidence:** `packages/napplet-gateway/src/response-builder.ts:7` sets `media-src 'self' blob: data:` instead of baseline `'none'`, omits explicit `worker-src`/`child-src`/`manifest-src` (they fall back to `default-src 'none'`), and 35–42 adds a nonce to existing scripts and injects the meta/prelude *before* `<html>` when no `<head>` exists (38–41), modifying the verified HTML outside `window.napplet` setup.
- **Impact / required change:** Align the CSP directive set with the NIP-5D baseline (or document stricter equivalents that preserve required media behavior), restrict `media-src` to baseline unless there is a spec allowance, and inject only in a way that respects the head/document constraint.
- **Aligned in this area:** `sandbox="allow-scripts"` without `allow-same-origin` (window-manager.ts:185); sealed `nostr/fetch/WebSocket` globals (response-builder.ts:9-10); `connect-src 'none'`; no `window.nostr` injection.

---

## 2. NAP-SHELL

### S-01 — The `shell` domain is excluded from wired domains and rejected in manifests
- **Status:** Resolved. `packages/platform-contract/src/domains.ts` keeps `shell` mandatory/wired, `apps/shell/src/domain-environment.ts` prepends and exposes `shell`, and manifest admission accepts declared `shell`. Tests: `packages/platform-contract/test/contract.test.ts`, `apps/shell/src/domain-environment.test.ts`, `packages/napplet-gateway/test/gateway.test.ts` (R/O declarations against wired shell domains).
- **Severity:** High
- **Owner:** Shell + contract
- **Spec:** NAP-SHELL lines 12, 16–25, 56–60, 119–132: `window.napplet.shell` availability is signalled by presence; environment/capabilities should reflect what is exposed; `shell` is a protocol domain.
- **Evidence:** `packages/platform-contract/src/domains.ts:1-15` defines `PROTOCOL_MANDATORY_DOMAINS = ["shell"]` and `REQUIRED_DOMAINS` includes it, but `apps/shell/src/platform.ts:162` sets `wiredDomains = new Set(PLATFORM_REQUIRED_DOMAINS)`, omitting `shell`; `apps/shell/src/domain-environment.ts:18-39` and `packages/napplet-gateway/src/package-installer.ts:40-60` reject manifests declaring required `shell` as a missing required domain; `platform.ts:50-53` would throw on registration. The namespace still prepends `"shell"` to exposed domains (`@kehto/shell` 1266–1269), so `shell.init.services` and `environment.domains` omit the shell domain while `window.napplet.shell` exists.
- **Impact / required change:** Treat `shell` as always wired/exposed, do not reject manifests that declare it, and report it consistently in environment/services.

### S-02 — `shell.supports()` is async-gated and false before `shell.init`
- **Status:** Resolved in `@kehto/shell` 0.40.0. `makeShell().supports(domain)` is synchronous and local, reading own-property presence on the injected `window.napplet` object, so it works before `shell.init`. Verified in the installed prelude; browser fixture and gateway tests exercise namespace availability.
- **Severity:** High
- **Owner:** Dependency (`@kehto/shell`)
- **Spec:** NAP-SHELL lines 56–60: `supports(domain)` MUST be synchronous/local and work before `shell.init`, reflecting whether the injected namespace object is present.
- **Evidence:** `packages/kehto-adapters/node_modules/@kehto/shell/dist/index.js:1439-1441` implements `supports` only as `environment?.capabilities.domains.includes(domain)`; `environment` is populated only by `shell.init` (postShellInit 1155–1164), so every domain returns `false` beforehand.
- **Impact / required change:** Derive `supports` from the injected `window.napplet` namespace presence (local, synchronous), not from `environment` received after init.

### S-03 — Domain servicing is gated on `shell.ready`
- **Status:** Resolved. `@kehto/shell` 0.40.0 registers the session at port bind/dispatch before any readiness exchange, and `apps/shell/src/platform.ts` `broadcastToDomain` targets `managed.identity.exposedDomains` independent of readiness or ACL. Tests: shell-adapter "delivers shell pushes over the bound NIP-5D port", gateway/session tests; readiness remains optional.
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/shell`) + shell wiring
- **Spec:** NAP-SHELL lines 119–132: other domains must remain usable before, during, and after the readiness exchange; the runtime MUST NOT gate domain calls/availability on `shell.ready`/`shell.init`.
- **Evidence:** `@kehto/shell` `handleShellReady` 1087 and `registerNip5dSessionIfNeeded` 1107–1123 register the session and set the environment only on `shell.ready`; `@kehto/runtime` `handleMessage` drops domain envelopes when no session entry exists (1900) and checks `isDomainAllowed` against the readiness environment (1902); `BrowserWindowBridge.register` (`apps/shell/src/platform.ts:42-58`) registers origin identity before ready, but runtime servicing and broadcast recipient lists depend on ready. The injected prelude auto-posts `shell.ready` (prelude 1459, invoked at 2459), which masks the gate for standard HTML napplets, but the spec forbids gating domain availability/servicing on the readiness exchange.
- **Impact / required change:** Decouple identity/session initialization and domain servicing from `shell.ready`; handle readiness as a notification that may be omitted.

---

## 3. NAP-IDENTITY

### ID-01 — `identity.changed` is gated behind readiness environment and session registration
- **Status:** Resolved shell-side. `apps/shell/src/platform.ts` broadcasts `identity.changed` via `broadcastToDomain("identity")` over exposed domains without readiness or ACL gating, including clear/sign-out. Tests: `packages/kehto-adapters/test/service-registration.test.ts` account-change notification and browser account-switch push coverage.
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/shell`) + shell bootstrap
- **Spec:** NAP-IDENTITY lines 153, 239–240: the shell MUST emit `identity.changed` to loaded napplets whenever the shell-user identity changes, and with `pubkey: ""` when it is cleared, disconnected, or signed out; NAP-SHELL lines 119–132 forbid gating other domains on readiness.
- **Evidence:** `@kehto/shell` `publishIdentityChanged` 1239–1241 calls `publishToEligibleNapplets` 1187–1195, which iterates only `runtime.sessionRegistry.getAllEntries()` and requires `shellReadyState.environments.get(entry.windowId)` (environment is set only in `handleShellReady` 1102–1103; session entries only via `registerNip5dSessionIfNeeded` 1101). A loaded napplet that has not completed `shell.ready`/`shell.init` never receives `identity.changed`; an ACL denial of `identity:read` also suppresses it (1189–1191). Platform wiring emits an initial push after every `shell.ready` (`apps/shell/src/platform.ts:242-244`), which masks the gap only because the injected bootstrap auto-sends readiness.
- **Impact / required change:** Compute `identity.changed` recipients from loaded, verified endpoints whose exposed domains include `identity` without requiring the readiness exchange or readiness environment; emit pushes directly on identity change/clear/signout (over the NAP port once T-01 is fixed).
- **Aligned:** Read-only identity methods, wire/error shapes, provider mapping for standard list kinds (`packages/kehto-adapters/src/identity-providers.ts`), and account-change wiring (`service-registration.ts:173-183`) match the spec absent the transport and push-gating issues above.

---

## 4. NAP-THEME

### TH-01 — Theme broadcasts are gated by readiness environment and filtered by a `theme:read` ACL
- **Status:** Resolved shell-side. Host theme service `onBroadcast` forwards to `broadcastToDomain("theme")` for napplets whose exposed domains include theme, without readiness or ACL filtering; ACL checks remain only where the spec allows (`theme.get`). Tests: `apps/shell/src/settings-view.test.ts` theme payloads and browser preferences theme coverage.
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/shell`)
- **Spec:** NAP-THEME lines 131–136: the shell MUST broadcast `theme.changed` to all napplets to which it exposes `theme`, MUST NOT deliver it to napplets without that domain, and MUST NOT infer grants from manifest R/O; Security line 165 allows an ACL/consent check only for `theme.get` ("MAY"). NAP-SHELL lines 119–132 forbid gating other domains on readiness.
- **Evidence:** `@kehto/shell` `publishToEligibleNapplets` 1187–1195 iterates only `runtime.sessionRegistry` entries, requires `shellReadyState.environments.get(entry.windowId)` (set only in `handleShellReady` 1102–1103), and also requires a `theme:read` ACL check (1191) before window posting (1194); `publishTheme` 1235–1237 uses this helper. The platform emits an initial theme push on every `shell.ready` (`apps/shell/src/platform.ts:242-245`), masking the readiness gate only for standard auto-ready bindings.
- **Impact / required change:** Track exposed-domain recipients independently of the readiness exchange, remove the ACL gate from `theme.changed` broadcast eligibility, and retain ACL checks solely where the spec allows them (`theme.get`).
- **Aligned:** `theme.get` response payload/id shape, `theme.onChanged` registration, theme payload fields, settings-driven palette publication, and system color-scheme handling (`apps/shell/src/settings-view.ts:75-107`, `platform.ts:351`, `@kehto/services` theme service 1658–1694).

---

## 5. NAP-INTENT

### I-01 — Binding exposes legacy object invoke/open API, not convention-URI API
- **Status:** Resolved. `@kehto/shell` 0.40.0 implements canonical convention-URI `intent.invoke`/`open` normalization and validation; `packages/host-services/src/intent-service.ts` validates normalized requests; built-ins migrated (N-01). Tests: `packages/host-services/test/intent-service.test.ts`, gateway legacy-manifest rejection, browser fixture structured intent check.
- **Severity:** High
- **Owner:** Dependency (`@kehto/shell`)
- **Spec:** NAP-INTENT API lines 34–39, 53–60, 76–86, 139–154, 156–175: `intent.invoke(conventionUri, payload?, options?)`, `intent.open(conventionUri, payload?)`, `IntentRequest` with `handlerHint?`, convention URI normalization/validation (percent-decoding, duplicate/encoding rejection, `naddr` fragment decode, query/payload exclusivity), and no legacy archetype/newWindow API.
- **Evidence:** `packages/kehto-adapters/node_modules/@kehto/shell/dist/index.js:2222-2303` (`makeIntent`) implements legacy object `invoke({archetype, action, convention?})`, `open(archetype, payload, options)`, allowed option fields without `handlerHint`, and legacy `newWindow`; it performs none of the URI normalization/validation or `handlerHint` forwarding required by the spec.
- **Impact / required change:** Replace with the convention-URI API and normalization/validation rules; map `handlerHint` and options through the wire and reject malformed conventions consistently.

### I-02 — No `intent.onDelivery`; delivery uses legacy `inc.event` posted directly
- **Status:** Resolved. `@kehto/shell` 0.40.0 provides `intent.onDelivery` with pre-handler buffering; the host intent service sends spec `intent.deliver` over the NAP port and restore uses `deliverIntent`; no legacy `inc.event` intent delivery remains. Tests: intent-service port delivery, cold payload buffering/once delivery, target-ready deferral, browser "settles intent result before caller navigation unmounts it".
- **Severity:** High
- **Owner:** Shell + dependency
- **Spec:** NAP-INTENT lines 39, 115–137, 172–175, 264–285, 422–426: the target binding MUST expose `intent.onDelivery`; the shell pushes `intent.deliver` (no id) after the target is ready, retained/buffered by the binding until a handler exists; the runtime may use INC internally but it must not be visible to the target.
- **Evidence:** `packages/kehto-adapters/node_modules/@kehto/shell/dist/index.js:2222-2303` has no `onDelivery` or `intent.deliver` handling/buffering; `packages/host-services/src/intent-service.ts:310-313` posts a legacy `inc.event` directly to `managed.identity.source`; `apps/shell/src/main.ts:617-623` also restores queued work by posting legacy `inc.event`.
- **Impact / required change:** Implement `intent.deliver` push and binding retention/buffering; remove direct legacy `inc.event` delivery from service and restore paths; add target-ready delivery ordering.

### I-03 — Explicit handler authorization is unconditionally allowed
- **Status:** Resolved. `apps/shell/src/platform.ts` replaces the unconditional allow hook with host user confirmation (`window.confirm`) for explicit handler selection; `intent-service` defaults to denial and never falls back. Tests: intent-service "requires host authorization for an explicit handler and never falls back" and "dispatches an authorized explicit handler".
- **Severity:** High
- **Owner:** Shell
- **Spec:** NAP-INTENT lines 436–437: the runtime MUST NOT let a caller address a specific handler instance unless the user explicitly authorized that handler (explicit handler authorization is a user decision, not a caller flag).
- **Evidence:** `apps/shell/src/platform.ts:231-234` supplies `authorizeExplicitHandler: () => true` to the intent resolver; `packages/host-services/src/intent-service.ts:246-254` checks that hook for explicit handler hints, so any caller can select any installed catalog handler.
- **Impact / required change:** Default explicit handler hints to denied unless the shell/consent layer has an explicit user authorization for that handler/caller; surface a consent prompt or reject.

### I-04 — Choosing a default handler does not emit `intent.changed`
- **Status:** Resolved. `chooseHandler` calls `intentResolver.notifyChanged(archetype)` after persisting the changed default. Tests: intent-service "exposes ordered z/i contracts and pushes availability changes" and host-choice tests.
- **Severity:** Medium
- **Owner:** Shell
- **Spec:** NAP-INTENT lines 439–440: when the default handler for a convention changes, the shell SHOULD emit `intent.changed`.
- **Evidence:** `apps/shell/src/platform.ts:222-230` (`chooseHandler`) persists the preference with `intentPreferences.set` and returns without calling `notifyChanged`; existing `intent.changed` notifications occur only on startup/install paths (platform.ts:283–285, 333).
- **Impact / required change:** Emit `intent.changed` after persisting a changed default.

### I-05 — Wire result carries non-spec extra fields
- **Status:** Resolved. `intent-service.ts` emits only spec `ok, archetype?, action?, convention?, handler?, error?` fields; internal bookkeeping stays internal. Tests: `packages/host-services/test/intent-service.test.ts` result-shape assertions.
- **Severity:** Low
- **Owner:** Shell / dependency
- **Spec:** NAP-INTENT wire `IntentResult` lines 115–124: fields are `ok, archetype?, action?, convention?, handler?, error?`.
- **Evidence:** `packages/host-services/src/intent-service.ts:56-65,321-324` defines and returns `handled` and `windowId` in addition to the spec schema; `@kehto/shell` `makeIntent` accepts/passes the envelope.
- **Impact / required change:** Remove extra fields from the wire result (keep internal bookkeeping internal) or obtain a spec change.
- **Aligned:** Service-side normalized request/convention validation (`intent-service.ts:157-202, 229–245`), installed handler resolution/preferences/hints, sender checks, and result id shaping are broadly aligned except the items above.


---

## 6. NAP-INC

### C-01 — Endpoint identifiers use the manifest d-tag and collide across instances
- **Status:** Resolved in `@kehto/runtime` 0.33.0 plus adapter mapping. Runtime `createIncEndpoints` mints opaque random per-live-endpoint ids bound to the active session entry/window (uniqueness-checked, retired on replacement/destroy), used for sender/peer/routing/list; `packages/kehto-adapters/src/kehto-identity.ts` maps verified catalog identity explicitly. Tests: shell-adapter "maps verified catalog identity explicitly at the Kehto boundary".
- **Severity:** High
- **Owner:** Dependency (`@kehto/runtime`) + adapter identity mapping
- **Spec:** NAP-INC lines 72–85: identifiers are runtime-assigned opaque values unique per live endpoint, MUST distinguish publishers, manifests, and simultaneous instances, and must be bound to the authenticated endpoint + verified manifest + artifact (including root/snapshot); a manifest d-tag is not an identifier and must not be reused; `sender`/`peer` are derived from the channel's bound endpoint.
- **Evidence:** `packages/kehto-adapters/src/kehto-identity.ts:14-21` maps the runtime `dTag` field from the catalog id rather than a unique artifact/instance token; `@kehto/runtime` `resolveTarget` 1264–1265 and session lookup `getWindowIdByDTag` (session registry 69) resolve targets solely by that value; `@kehto/runtime` sender/peer derivation 1305, 1378, 1390, 1410 and list 1414 inherit the collision.
- **Impact / required change:** Assign a globally unique identifier per live endpoint (including window/instance id and artifact hash), store the full binding on registration, and use it for routing, sender, peer, and list results instead of the manifest d-tag.

### C-02 — Overflow close reaches the peer without the required reason
- **Status:** Blocked (dependency); register REG-02. `@kehto/shell` 0.40.0 closes an overflowing channel locally with reason "buffer overflow" but sends `inc.channel.close` with only `channelId` (`@kehto/shell/dist/index.js:1561,1623`); the NAP-INC wire schema has no `reason` field on that message. `@kehto/runtime` 0.33.0 `handleChannelClose` calls `teardownChannel(state, hooks, channelId)` without a reason (`@kehto/runtime/dist/index.js:2902-2906`), so peers receive `inc.channel.closed` without the required reason. Proposed upstream fix: add optional `reason` to `inc.channel.close`, forward it through `handleChannelClose`, or bind the overflow close reason in runtime before teardown; `teardownChannel` already emits a supplied reason.
- **Severity:** High
- **Owner:** Dependency (`@kehto/runtime` + `@kehto/shell`)
- **Spec:** NAP-INC lines 346–350: when a limit prevents delivery, the shell MUST close the channel and send `inc.channel.closed` with a reason to both endpoints, and MUST NOT silently drop; teardown/closed notifications must carry a reason when applicable.
- **Evidence:** `packages/kehto-adapters/node_modules/@kehto/shell/dist/index.js:1538-1541,1595-1617` (`makeInc` buffer-overflow path closes locally with a reason and emits `inc.channel.close` at 1602–1603, while the peer-facing close is handled by runtime teardown); `@kehto/runtime` 1421–1444 broadcasts `inc.channel.closed` without a reason on teardown paths at 1435–1438 and the broadcast has no per-peer error handling; only the peer-destroyed path at 1429 includes a reason.
- **Impact / required change:** Route overflow/limit closure through the runtime so both endpoints receive `inc.channel.closed` with a reason, and include a reason in all teardown notifications.

### C-03 — Topic size limit is not enforced by binding or runtime
- **Status:** Resolved shell-side policy. `packages/napplet-gateway/src/napplet-inc-limits.ts` enforces a 1024 UTF-8 byte topic ceiling (NAP-INC requires a binding size limit but delegates the numeric bound to the projection/runtime); the client shim rejects oversized routed topics before emission with `RangeError`, and platform `filterNappletMessage` drops oversized `inc.emit` as defense in depth. Tests: `napplet-client-shim.test.ts` "rejects oversized routed topics before emission and preserves valid emits" and `napplet-inc-limits.test.ts`.
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/shell` + `@kehto/runtime`)
- **Spec:** NAP-INC lines 151–164: the binding MUST reject an oversized topic before emission; the shell MUST NOT route an oversized `inc.emit`; the runtime MAY bound buffers/rates/payload sizes.
- **Evidence:** `@kehto/shell` `makeInc` 1523–1723` and `@kehto/runtime` `handleEmit` 1303–1320 perform no topic length check before emitting/routing; only channel count (runtime `MAX_CHANNELS` 1209) and retained event count per channel are bounded.
- **Impact / required change:** Enforce the spec topic byte/length ceiling in the binding before send and reject on the runtime path as defense in depth.

### C-04 — Broadcast send failures abort the peer loop and skip peers
- **Status:** Resolved in `@kehto/runtime` 0.33.0. `deliverChannelEvent` checks `handedOver` and tears down a failed channel with reason `delivery failed`, and `handleChannelBroadcast` continues to remaining peers (verified in installed `@kehto/runtime/dist/index.js:2866-2889`). Dependency upgrade covered by the passing adapter/gateway/outbox suites.
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/runtime`)
- **Spec:** NAP-INC lines 352–356: a broadcast MUST deliver to each peer or close that peer's channel; it MUST NOT silently skip a peer.
- **Evidence:** `@kehto/runtime` `handleChannelBroadcast` 1388–1402` iterates peers calling `sendToNapplet(peer, ...)` without a `try/catch` around each send, so one failing send aborts the loop and leaves later peers undelivered and unnotified.
- **Impact / required change:** Catch per-peer failures, close/notify that peer's channel with a reason, and continue delivering to remaining peers.

### C-05 — Channel open rate limiting is absent
- **Status:** Resolved shell-side policy. `packages/kehto-adapters/src/permission-adapter.ts` installs a `PermissionAdapter.rateLimiter` TemporalPolicy limiting `inc.channel.open` to 10 opens per 10 s sliding window per subject lifecycle, returning block `rate-exceeded` and retiring counters. Tests: `permission-adapter.test.ts` "rate-limits INC channel opens per subject lifecycle and retires counters".
- **Severity:** Low
- **Owner:** Dependency (`@kehto/runtime` / `@kehto/shell`)
- **Spec:** NAP-INC lines 378–380: SHOULD rate-limit channel opens and apply buffer bounds/rates.
- **Evidence:** `@kehto/runtime` bounds open channels (`MAX_CHANNELS` 1209) and retained events, but no rate limit over opens is implemented in `makeInc`/runtime channel handling.
- **Impact / required change:** Add a per-window open rate limit and clear error/close behavior when exceeded.
- **Aligned:** Convention URI transposition in the binding (`@kehto/shell` ~1308–1374), `inc.channel.open` result ordering, `onClosed` retention, sender exclusion, exact-topic routing, and list responses otherwise follow the spec structure.

---

## 7. NAP-STORAGE

### ST-01 — Instance storage namespace changes on reload/restore
- **Status:** Resolved. `apps/shell/src/main.ts` persists window ids and restores with `openInstalled(saved.catalogId, { windowId: saved.windowId })`; `packages/napplet-gateway/src/window-manager.ts` `create` reuses the supplied `windowId`, keeping runtime `scopedKey` instance namespaces stable while the instance exists. Tests: gateway "reuses a persisted window id for stable instance scoping", `apps/shell/src/open-napplets-store.test.ts`, browser refresh/restore tests.
- **Severity:** High
- **Owner:** Shell + dependency
- **Spec:** NAP-STORAGE lines 115–135, 137–144: instance scope must be stable — the same instance MUST resolve to the same namespace across reloads and sessions for as long as it exists; the shell must persist/restore identity by verified manifest + artifact.
- **Evidence:** `@kehto/runtime` scopes storage keys using the window id (`scopedKey` 1471–1474; `handleStorageNap` 1492–1520); `packages/napplet-gateway/src/window-manager.ts:189` generates a fresh `crypto.randomUUID()` window id per window; `apps/shell/src/main.ts:608-615` restore creates new window ids and maps saved → new without persisting/reusing a stable instance identity.
- **Impact / required change:** Introduce a persisted, durable instance identity (per verified manifest + artifact/window instance) used for storage scope and restored across reloads; keep the ephemeral window id separate from the storage namespace key.

### ST-02 — Quota byte accounting double-counts overwritten entries
- **Status:** Blocked (dependency); register REG-01. `@kehto/runtime` 0.33.0 `handleStorageNap` set computes `existingBytes = statePersistence.calculateBytes(prefix, key)` with the raw key while the entry is stored under scoped key `sk = keyFor(key)` (`@kehto/runtime/dist/index.js:3045-3050`); `@kehto/shell` `calculateBytes` compares `storedKey === excludeKey`, so overwrites count the previous entry and can produce false quota-exceeded errors. No shell interposition hook exists because `statePersistence` is constructed internally in `@kehto/shell` adaptHooks. Proposed upstream fix: pass `sk` to `calculateBytes` (or compare unscoped keys consistently) and add an overwrite-near-quota runtime regression test.
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/runtime`)
- **Spec:** NAP-STORAGE lines 107–113, 137–144: quota errors must be accurate for the requested write; stored entries are UTF-8 counted under the namespace budget.
- **Evidence:** `@kehto/runtime` 1547–1551` calls `statePersistence.calculateBytes(prefix, key)` with the raw manifest key, while entries are stored under the scoped key (`keyFor`/`sk`); `@kehto/shell` `calculateBytes` 205–219` compares `storedKey === excludeKey`, so the excluded entry never matches and its bytes are counted against the new value.
- **Impact / required change:** Pass the scoped key to `calculateBytes` (or compare unscoped keys consistently) so overwriting an entry replaces rather than adds to its previous size.

### ST-03 — Storage write failures resolve without `error` and binding ignores `ok`
- **Status:** Resolved shell interposition. `packages/kehto-adapters/src/outbound-message.ts` normalizes `storage.set.result`/`storage.remove.result`: strips non-spec `ok` and adds `error: "storage write failed"` on failure, which the prelude `request` rejects on error. Tests: `outbound-message.test.ts` "projects storage write results to the spec schema and reports failures"; shell prelude error rejection verified.
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/runtime` + `@kehto/shell`)
- **Spec:** NAP-STORAGE lines 107–113, 143–144: failed operations (quota/invalid request/local persistence failure) MUST return an `error` field; result schemas for set/remove contain only `id` (no extra `ok`).
- **Evidence:** `packages/kehto-adapters/node_modules/@kehto/runtime/dist/index.js:1556` sends `sendResult({ ok: success })` with no `error` when persistence fails; `@kehto/shell` `makeStorage` 1735–1746` resolves `setItem` as void and ignores `ok`, so callers never see the failure; set/remove results also carry non-spec `ok`.
- **Impact / required change:** Return spec error objects on failure and reject/throw in the binding's async API; remove extra result fields.
- **Aligned:** Shared vs instance scoping, `keys` excluding instance keys for `shared` scope, error responses for missing keys/invalid scopes, 512 KiB default quota, and namespace prefixing by catalog id + artifact hash (`@kehto/shell` 543; runtime 1471–1520) otherwise match the spec, subject to M-02 local manifest provenance.

---

## 8. NAP-CONFIG

### CF-01 — Rejected `registerSchema` never pushes `config.schemaError`
- **Status:** Resolved shell interposition. `packages/host-services/src/config-service-guard.ts` emits `config.schemaError` when `config.registerSchema` is rejected, before forwarding the result; the guard is wired in the platform. Tests: `packages/host-services/test/config-service-guard.test.ts`.
- **Severity:** High
- **Owner:** Dependency (`@kehto/services`)
- **Spec:** NAP-CONFIG lines 55–65, 347: registration errors surface through `onSchemaError`; the shell pushes `config.schemaError` when a schema is rejected.
- **Evidence:** `packages/kehto-adapters/node_modules/@kehto/services/dist/index.js:2110-2128` (`handleRegisterSchema`) sends only `config.registerSchema.result` with `{ok:false, code, error}` and never calls the existing `sendSchemaError` helper (2233); no `config.schemaError` push is emitted for a rejection.
- **Impact / required change:** Emit `config.schemaError` (matching spec wire shape) in addition to the registration result on rejection.

### CF-02 — `config.get` / `subscribe` before schema can time out instead of surfacing `no-schema`
- **Status:** Resolved shell interposition (wire-compliant). The guard emits only spec `config.schemaError` (no non-spec `config.get.error`); `packages/napplet-gateway/src/napplet-client-shim.ts` listens on the port and `onSchemaError` for id-less `config.schemaError` and immediately rejects pending `config.get()` calls with coded errors. Tests: guard "passes config.get schemaError through without inventing a correlated error type" and shim "rejects pending config.get calls when config.schemaError arrives".
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/services` + `@kehto/shell`)
- **Spec:** NAP-CONFIG lines 257, 342, 351: subscribe/get before any schema must surface `config.schemaError` with code `no-schema`; the binding must handle schema errors before schema acceptance.
- **Evidence:** `@kehto/services` `handleGet`/`handleSubscribe`/`sendValuesUnavailable` around 2150–2180 and `sendSchemaError` 2233–2247 send `config.schemaError` with code `no-schema` and no request id; `@kehto/shell` `makeConfig` 2034–2042` listens only for `config.values` or id-matched `config.get.error` and waits until its 30s timeout; subscribe (2052) only handles `config.values`.
- **Impact / required change:** Handle id-less `config.schemaError` in get/subscribe (deliver to `onSchemaError` and/or reject pending requests immediately) rather than timing out.

### CF-03 — `onSchemaError` returns a raw off function and discards the error code
- **Status:** Resolved shim. `onSchemaError` returns a `Subscription` with `close()`; schema errors and `config.get`/`registerSchema` rejections preserve `code` and `message`. Tests: shim "returns closeable schema-error subscriptions and preserves code/message" and "preserves error codes on registerSchema and config.get rejections".
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/shell`)
- **Spec:** NAP-CONFIG lines 29, 65: `onSchemaError` returns a `Subscription` handle with `close()`; callers receive the `ConfigSchemaError` (`code` + message).
- **Evidence:** `@kehto/shell` `makeConfig` 2059–2066` returns the raw `off` function; registration rejection handling around 2060–2071 also rejects a generic `Error` built from `error` text, dropping `code`.
- **Impact / required change:** Wrap returned handles in the `Subscription` shape and preserve `code`/`message` from rejection and schemaError envelopes.

### CF-04 — Local subscribers do not ref-count the wire subscription
- **Status:** Resolved guard plus shim. The guard ref-counts wire `config.subscribe`/`config.unsubscribe` per window (reset on window destroy/revoke); the shim ref-counts local subscribers and replays latest values. Tests: `config-service-guard.test.ts` and shim "ref-counts local config subscribers over one wire subscription and replays latest values".
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/shell`)
- **Spec:** NAP-CONFIG line 63: the reference shim SHOULD ref-count local subscribers and only send `config.unsubscribe` when the last local subscriber closes.
- **Evidence:** `@kehto/shell` `makeConfig` 2052–2054` sends `config.subscribe` on every local `subscribe()` and sends `config.unsubscribe` on every local close; no ref-count is kept, so closing one subscriber tears down values for remaining subscribers.
- **Impact / required change:** Ref-count local subscriptions per schema/channel and unsubscribe only on the final close, with shared latest values.

### CF-05 — Settings UI edits plaintext JSON, exposing secrets and omitting schema UI guarantees
- **Status:** Resolved. `apps/shell/src/napplet-settings-modal.ts` provides a schema-driven GSAP modal with section/order grouping, enum/boolean/number/array/text controls, validators, markdown/deprecation metadata, and password inputs for `x-napplet-secret` with stored values omitted; platform `openSettings` requires focus and applies a 1 s rate limit. Tests: `apps/shell/src/napplet-settings-modal.test.ts` (ordering, sections, control kinds, secret masking/omission), guard tests, and shell type-check. Modal DOM interaction itself has no browser test.
- **Severity:** High
- **Owner:** Shell
- **Spec:** NAP-CONFIG line 253: the shell MUST mask `x-napplet-secret` input at Tier 0 and omit unset secret values; lines 264–270 SHOULD provide section/field UI, schema order/metadata, and rate-limits/openSettings focus handling; `openSettings` should validate section.
- **Evidence:** `apps/shell/src/platform.ts:132-143` implements `openSettings` with `window.prompt` of `JSON.stringify(context.values, null, 2)` — exposing secret values in plaintext and allowing raw JSON editing; no masking, schema form, section rendering, metadata/deprecation/markdown, focus check, or rate limit. The service does validate section existence (`@kehto/services` around 519–540) and commits via `commitValues`.
- **Impact / required change:** Implement a schema-driven settings view that masks secrets, omits/handles unset secrets per spec, validates section/order/metadata, and limits openSettings frequency.

### CF-06 — `openSettings` forwards arbitrary options beyond `section`
- **Status:** Resolved guard plus shim. The guard strips `config.openSettings` options to `section`; the shim projects `config.openSettings` to a non-empty `section` only. Tests: `config-service-guard.test.ts` and shim "projects config.openSettings to a non-empty section only".
- **Severity:** Low
- **Owner:** Dependency (`@kehto/shell`)
- **Spec:** NAP-CONFIG wire schema line 93: `config.openSettings` request carries only optional `section`.
- **Evidence:** `@kehto/shell` `makeConfig` 2058` spreads all caller options into the wire request rather than picking only `section`.
- **Impact / required change:** Project only `section` onto the wire request.
- **Aligned:** Schema validation core subset, forbidden keywords, depth check (`depth > 4`), secret-with-default rejection, default resolution, top-level `additionalProperties: false`, orphan dropping, and subscribe-before-schema `no-schema` guard exist in `@kehto/services` (~1739–2025, 2110–2247) and broadly match NAP-CONFIG.

---

## 9. NAP-RESOURCE

### R-01 — No private-IP/DNS-time SSRF blocking or per-redirect re-validation
- **Status:** Resolved within documented platform limits (SPEC-03). `packages/platform-contract/src/network-policy.ts` blocks loopback, private, link-local, metadata, and reserved hosts/literals; `resource-service.ts` uses manual redirects capped at 5 with per-hop validation, rejects opaque redirects as `blocked-by-policy`, and retains DNS-time IP blocking as the SPEC-03 platform limitation with proposed fetch broker or spec relaxation. Tests: `network-policy.test.ts` and `resource-service-policy.test.ts` URL/redirect cases.
- **Severity:** High
- **Owner:** Shell (with a browser platform/spec limitation, see SPEC-03)
- **Spec:** NAP-RESOURCE Default Resource Policy lines 122–136: the shell MUST block RFC1918, loopback, link-local, ULA, and `169.254.169.254` addresses after DNS resolution before connecting, and MUST re-check every redirect; redirect count SHOULD be capped at 5.
- **Evidence:** `packages/host-services/src/resource-service.ts:15-21` (`validateUrl`) checks only scheme, credentials, and fragment; `resource-service.ts:33-46` fetches with `redirect: "follow"` and validates only the final `response.url` at 46, allowing localhost/private-network hosts and arbitrary redirect chains without hop validation or a cap.
- **Impact / required change:** Implement host/IP policy checks (block private ranges, loopback, link-local, metadata addresses, IPv6 equivalents), use manual redirect handling capped at 5 with validation at every hop; where page-level `fetch` cannot observe DNS/IP resolution, document the platform gap and apply the strongest available checks.

### R-02 — MIME sniffing misses SVG and default policy allows octet-stream delivery
- **Status:** Resolved. `resource-service.ts` sniffs SVG, removes `application/octet-stream` from the default allowlist, rejects raw SVG delivery, validates SVG safety, and rasterizes in a capped blob worker; unavailable rasterization returns `decode-failed`. Tests: `resource-service-policy.test.ts` SVG rejection/safety and worker rasterization/cap tests.
- **Severity:** High
- **Owner:** Shell
- **Spec:** NAP-RESOURCE lines 127–130, 199–200: the shell MUST sniff content and enforce the allowlist regardless of upstream `Content-Type`; raw `image/svg+xml` MUST NOT be delivered to napplets and must be rasterized to PNG/WebP in a no-network sandboxed Worker.
- **Evidence:** `resource-service.ts:23-31` (`sniffMime`) detects only PNG/JPEG/GIF/WebP/MP4/WebM and returns `application/octet-stream` for everything else, including SVG; the default allowlist at line 35 includes `application/octet-stream`, so raw SVG bytes pass and are delivered as octet-stream; no SVG rasterization exists.
- **Impact / required change:** Sniff SVG and other textures, exclude raw SVG from delivery, remove `application/octet-stream` from the default allowlist, and implement SVG rasterization in a no-network sandboxed Worker with the specified size/dimension/time caps.

### R-03 — Only https/http schemes are supported and advertised
- **Status:** Partially resolved (hashtree resolution blocked); register REG-03. Implemented `data:` decoding/sniffing, `blossom:` SHA-256/size verification with server fallback and host policy, one-hop `nostr:` reference resolution, and `htree:`/`hashtree:` reference parsing/filtering; `resource.info` advertises each scheme only when its resolver exists. Hashtree root/tree/chunk/CHK verification cannot run because no browser-compatible HTS-01 resolver exists in the platform and no backend is permitted; the scheme is advertised disabled and fails `unsupported-scheme`. Proposed upstream change: publish a client-verifiable HTS-01 resolver or sanctioned platform resolver contract. Tests: `resource-service-policy.test.ts` data/nostr/blossom/hashtree/registration cases.
- **Severity:** High
- **Owner:** Shell
- **Spec:** NAP-RESOURCE lines 105–115, 129–130: `data:` must decode if sent; `blossom:` must verify SHA-256 before delivery; `htree:` must verify root/tree/chunks/CHK without leaking keys; `nostr:` resolves one hop only with no recursion; unknown schemes fail `unsupported-scheme`; `resource.info` schemes are advisory.
- **Evidence:** `resource-service.ts:15-21` permits only `https:` (and optional localhost `http:`); `resource-service.ts:67` advertises only `https`/`http`; `data:`, `blossom:`, `htree:`, and `nostr:` are unsupported and return `unsupported-scheme`.
- **Impact / required change:** Implement the spec scheme handlers and integrity checks, and advertise all enabled schemes in `resource.info`.

### R-04 — Binding ignores abort signals and never sends `resource.cancel`
- **Status:** Resolved with dormant sidecar hydration. `@kehto/shell` 0.40.0 `bytes`/`bytesMany` honor `opts.signal` and send `resource.cancel`; `napplet-client-shim.ts` wraps `bytesAsObjectURL` to track URLs, drop/cancel late results after revoke, swallow late rejections, and include them in `revokeAllObjectURLs`. `hydrateResourceCache` remains a no-op in `@kehto/shell` 0.40.0 and is dormant because shell relay wiring emits only `relayHints` sidecars (sidecar resources are off by default). Tests: shim "tracks object URLs, drops revoked late results, and swallows rejection"; installed binding signal/cancel verified.
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/shell`)
- **Spec:** NAP-RESOURCE lines 37–46, 149–162: callers may pass `opts.signal`; aborting sends `resource.cancel` and late results are dropped; shims MUST hydrate sidecar resources before invoking the event handler when sidecars are present.
- **Evidence:** `@kehto/shell` `makeResource` 2072–2105` ignores `opts`/`signal` for `bytes` and `bytesMany` and never emits `resource.cancel`; `bytesAsObjectURL` lacks rejection handling and signal support; `hydrateResourceCache` is a no-op. Sidecar pre-resolution is not implemented and is default OFF per NAP-RELAY/NAP-RESOURCE, so the conditional hydration duty is currently dormant. (The service side supports cancel/in-order items/blob+mime; the host adapts fetch.)
- **Impact / required change:** Thread `AbortSignal` to wire requests, emit `resource.cancel` on abort, handle rejections, and implement sidecar hydration when sidecar resources are enabled.

### R-05 — Spec resource limits, quotas, single-flight, and SVG caps are absent
- **Status:** Resolved. `resource-service.ts` enforces the 10 MiB response cap, 30 s timeout, 10 in-flight, 60 requests/min, 100 URLs per bulk call, 50 MiB per-window blob quota with `quota-exceeded`, single-flight cache, and SVG 5 MiB/4096x4096/2 s caps, and advertises aligned info limits. Tests: `resource-service-policy.test.ts` rate/in-flight/quota/single-flight and SVG cap tests.
- **Severity:** Medium
- **Owner:** Shell
- **Spec:** NAP-RESOURCE lines 131–140: SHOULD limits include 10 MiB response size, 30s timeout, 10 in-flight / 60 requests-per-minute rate limits, 100 URLs per bulk call, 50 MiB per-napplet blob quota with `quota-exceeded`, single-flight cache, and SVG 5 MiB / 4096×4096 / 2s caps.
- **Evidence:** `resource-service.ts:33-35` uses a 10s timeout and callers pass `MAX_MEDIA_BYTES` (64 MiB, platform.ts:32, 152–155); `resource-service.ts:67` sets `maxUrls: 8`; no concurrency/rate limiter, blob quota/`quota-exceeded`, single-flight cache, or SVG caps exist.
- **Impact / required change:** Add configurable limiter/quota/cache enforcement and align advertised/actual limits.

### R-06 — http is auto-enabled in development and localhost hosts
- **Status:** Resolved. Removed DEV/hostname auto-enable; plaintext HTTP requires the stored `allowInsecureHttp` settings opt-in wired into resource/link policy. Tests: `resource-service-policy.test.ts` "allows plaintext only for explicitly opted-in loopback hosts", `shell-settings.test.ts`, and `link-policy.test.ts`.
- **Severity:** Medium
- **Owner:** Shell
- **Spec:** NAP-RESOURCE line 115: `http` is non-canonical and MUST NOT be enabled by default; enabling it requires an explicit policy decision.
- **Evidence:** `apps/shell/src/platform.ts:103,152-155` computes `allowLocalPlaintext` from `import.meta.env.DEV` or localhost/127.0.0.1/[::1] and passes it to resource and link services; `resource-service.ts:19,67` accepts and advertises `http` whenever that flag is true.
- **Impact / required change:** Make http opt-in via explicit user/settings policy rather than implicit environment/hostname detection (or document a spec-sanctioned local-development exception).
- **Aligned:** Service request/result handling for `resource.info`/`bytes`/`bytesMany` errors/cancel, ordered per-URL results, blob + mime result shape, and error shapes are broadly aligned. The host replaces upstream `Content-Type` with the sniffed value (resource-service.ts:55-57), so upstream headers are not exposed in current wiring.

---

## 10. NAP-LINK

### L-01 — Confirmation dialog ignores label and cannot show identity/destination context
- **Status:** Resolved. `packages/host-services/src/link-service.ts` passes label, requester identity, destination host, and IDN/punycode display to the shell prompt; `apps/shell/src/link-prompt.ts` renders it as UI and never treats the label as proof. Tests: `link-policy.test.ts` punycode display and full prompt context cases.
- **Severity:** Medium
- **Owner:** Shell
- **Spec:** NAP-LINK lines 28–41, 97–101: `options.label` is prompt text; prompts SHOULD show the requesting napplet's name/stable IDs/author and the destination hostname, SHOULD treat IDN/punycode/lookalike hostnames as phishing risks, and MUST NOT treat label as proof.
- **Evidence:** `apps/shell/src/platform.ts:157-161` passes `confirm: (_windowId, url) => window.confirm(...)`; `packages/host-services/src/link-service.ts:19-79` calls `confirm(windowId, url)` without the label/identity context, so the dialog ignores `label` and cannot show app identity/author or IDN/punycode inspection.
- **Impact / required change:** Pass the full open request/context (label, caller identity, destination) to the prompt UI, render IDN/punycode clearly, and do not treat label as verified proof.

### L-02 — No persisted allow/deny or rate limiting
- **Status:** Resolved. Persisted host/all-host allow-deny decision store with per-window rate limiting and reset on window destroy; shell settings can clear link decisions. Tests: `link-policy.test.ts` persistence, stored-decision bypass, and rate-limit reset cases.
- **Severity:** Low
- **Owner:** Shell
- **Spec:** NAP-LINK line 99: SHOULD rate-limit link opens; lines 88–93 allow persistent allow/deny choices (MAY).
- **Evidence:** `apps/shell/src/platform.ts:157-161` only supports allow-once/deny via `window.confirm`; no persisted policy or token bucket exists.
- **Impact / required change:** Add per-window rate limiting and optional persisted choices.

### L-03 — Binding returns the raw wire envelope
- **Status:** Resolved shim. `napplet-client-shim.ts` projects `link.open` to `{status, error?}` and rejects error envelopes. Tests: shim "projects link.open results and rejects error envelopes".
- **Severity:** Low
- **Owner:** Dependency (`@kehto/shell`)
- **Spec:** NAP-LINK API lines 34–41: `open` returns a `LinkOpenResult` `{status, error?}`.
- **Evidence:** `@kehto/shell` `makeLink` 2365–2373` returns the full wire envelope `{type, id, status, error?}` (no `rejectOnError`/projection), exposing transport fields.
- **Impact / required change:** Project the result to the documented `LinkOpenResult` shape.

### L-04 — `window.open(..., "noopener,noreferrer")` success check misreports successful opens as denied
- **Status:** Resolved. `apps/shell/src/platform.ts` `openExternalUrl` validates and clicks a hidden `<a target="_blank" rel="noopener noreferrer">` anchor, reporting success after dispatch instead of inferring from `window.open(..., "noopener") !== null`. Tests: `link-policy.test.ts` open/deny/failure mapping; a dedicated cross-browser link regression remains desirable when browser fixtures can opt into external navigation without hitting baseline failures.
- **Severity:** Medium
- **Owner:** Shell
- **Spec:** NAP-LINK lines 34–41, 76–86: `status: "opened"` is returned when the shell hands the request to the user agent; only actual denial or failure reports `denied`/`browser-failure`.
- **Evidence:** `apps/shell/src/platform.ts:160` treats `window.open(url.href, "_blank", "noopener,noreferrer") !== null` as success, and `packages/host-services/src/link-service.ts:55-70` emits `denied/browser-failure` when it returns `false`. Per the HTML standard, when the `noopener` window feature is present `window.open` returns `null` even though the new context opens, so successful opens can be reported as failures.
- **Impact / required change:** Do not infer success from the `window.open` return value under `noopener`. Use a mechanism with a trustworthy policy decision (e.g., anchor click with `rel="noopener noreferrer"` after validation/consent) and add a Chromium/Firefox/WebKit regression test.


---

## 11. NAP-UPLOAD

### U-01 — No per-napplet upload policy for rails, size, or MIME types
- **Status:** Resolved. `upload-service.ts` enforces per-napplet policy for allowed rails (advertising configured Blossom only), MIME allowlist/sniffing, byte ceiling, and per-scope rate/quota before signing. Tests: `upload-service.test.ts` policy rejection, sniffing, advertisement, and normalization cases.
- **Severity:** High
- **Owner:** Shell + dependency (`@kehto/services`)
- **Spec:** NAP-UPLOAD lines 123–129, 267–290: the shell MUST enforce a per-napplet policy over allowed rails, maximum file size, and allowed MIME types before uploading; uploads are untrusted until policy checks pass; an omitted rail must be selected by shell policy.
- **Evidence:** `packages/host-services/src/upload-service.ts:27-49` only passes `maxBytes` into `uploadInfo` and configures Blossom; `@kehto/services` upload service 3346–3467 does not check requested data size/MIME/rail policy; the uploader 3469–3630 (Blossom at 3573) only checks rail name/server configuration, not `maxBytes` or MIME. `upload.info` advertises `maxBytes` (64 MiB) and Blossom only, with no `mimeTypes` or per-napplet policy.
- **Impact / required change:** Implement and enforce per-napplet policy (rails, byte ceiling, MIME allowlist, optional quotas) before any signing/upload; fail with `policy-denied`/structured error as specified.

### U-02 — No upload consent UI and no rate limiting/quota
- **Status:** Resolved. `apps/shell/src/upload-consent.ts` plus upload service require first-upload consent with file type/size/server/requester context, persist per-napplet allowances, and enforce rate limits/byte quotas; the shell remains sole signer. Tests: upload-service consent, allowance, and rate-limit tests.
- **Severity:** Medium
- **Owner:** Shell
- **Spec:** NAP-UPLOAD lines 125, 278, 284–291: SHOULD obtain first-upload consent showing file type/size/server/requester identity/preview, SHOULD rate-limit and enforce quotas; the shell is the sole signer.
- **Evidence:** `packages/host-services/src/upload-service.ts:33-37` signs the upload authorization event (kind 24242/NIP-98) directly via `accounts.sign` without a user-facing consent step; `apps/shell/src/platform.ts:175-187` installs a generic consent handler only for undeclared-service/firewall/sign-kind requests and does not surface upload file type/size/server/requester context; no per-napplet upload rate limiter/quota exists.
- **Impact / required change:** Route first uploads through a consent view populated with the request metadata, and add per-window rate limits/quotas.

### U-03 — No metadata stripping/EXIF policy
- **Status:** Resolved. `upload-service.ts` strips PNG/JPEG/WebP metadata before upload (optional policy) and surfaces the changed bytes/EXIF disclosure; original bytes are retained when stripping is disabled. Tests: upload-service "strips PNG, JPEG, and WebP metadata..." and "retains metadata bytes when policy disables stripping".
- **Severity:** Low
- **Owner:** Shell
- **Spec:** NAP-UPLOAD lines 280, 288: SHOULD allow stripping/reflecting metadata and warn about EXIF/location leakage.
- **Evidence:** `packages/host-services/src/upload-service.ts:27-50` forwards bytes to the uploader unchanged; no metadata inspection/stripping or user disclosure exists.
- **Impact / required change:** Add optional metadata stripping and surface what is uploaded.

### U-04 — Unsupported rails/server failures lack spec error semantics
- **Status:** Resolved. Upload service normalizes unsupported-rail/server/transport failures to spec failure/error semantics and advertises only configured rails. Tests: upload-service "rejects unsupported rails, unavailable servers...", "normalizes server rejection and transport failures", and "exposes upload status and validates status queries".
- **Severity:** Low
- **Owner:** Shell / dependency
- **Spec:** NAP-UPLOAD lines 261–271: unsupported rail/policy denial should use the documented top-level error or structured failure patterns; rail selection must honor policy.
- **Evidence:** `@kehto/services` upload flow 3346–3467 and uploader 3469–3630 return a structured failed result such as `"no server configured"`; NIP-96 uploader code exists but is unwired, and `upload.info.rails` only advertises Blossom. `packages/host-services/src/upload-service.ts:38-44` does not normalize unsupported-rail errors.
- **Impact / required change:** Map unsupported rail/policy failures to the spec error codes and expose configured rails accurately.
- **Aligned:** Blossom uploader verifies returned SHA-256 and size, emits NIP-94 tags/content types, tracks upload status/progress with `upload.status.changed`, and the binding's `info/upload/status/onStatus` shapes are broadly aligned.

---

## 12. NAP-RELAY

### RL-01 — Incoming NIP-04/NIP-44 events are delivered still encrypted
- **Status:** Resolved. `packages/kehto-adapters/src/incoming-decryption.ts` decrypts NIP-04/NIP-44 events and unwraps NIP-59 gift wraps to rumors before delivery, drops ciphertext when decryption is unavailable, and is wired into relay subscription and outbox delivery. Tests: `incoming-decryption.test.ts` (5 tests) and outbox-service decryption/failure tests.
- **Severity:** Critical
- **Owner:** Dependency (`@kehto/runtime` / `@kehto/services`)
- **Spec:** NAP-RELAY lines 258, 275: the shell MUST decrypt incoming encrypted events (NIP-04/NIP-44) before delivering `relay.event`/query results; napplets receive plaintext and never ciphertext.
- **Evidence:** `@kehto/runtime` relay handler 582–936 sends raw relay results (event send at 615; result helpers 536–545) with no decryption; `@kehto/services` relay pool service 311–425 forwards raw events into the runtime. The adapter exposes signer `nip04`/`nip44` decrypt methods (`packages/kehto-adapters/src/shell-adapter.ts:87-102`), but the runtime never invokes them.
- **Impact / required change:** Decrypt matching incoming events via the account signer before any binding/event delivery or query result is emitted; define behavior when the signer cannot decrypt (skip/error per spec) and never pass ciphertext through.

### RL-02 — Binding uses legacy callback subscribe API rather than Subscription handle
- **Status:** Resolved shim. `napplet-client-shim.ts` wraps `relay.subscribe(filters, options?)` to return a closeable `Subscription` with `on("event"|"eose"|"closed")`, while preserving legacy positional callbacks. Tests: shim subscription handle/close/cleanup/legacy tests.
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/shell`)
- **Spec:** NAP-RELAY lines 23, 52–54, 64: `relay.subscribe(filters, options?)` returns a `Subscription` handle delivering `RelayEventResult` envelopes (and EOSE/close).
- **Evidence:** `@kehto/shell` `makeRelay` 1470–1521` implements `subscribe(filters, onEvent, onEose, options)` positional callbacks instead of the spec signature/returned handle.
- **Impact / required change:** Implement the spec subscribe signature returning a closeable Subscription handle streaming result objects, while preserving wire subscription lifecycle.

### RL-03 — `publishEncrypted` can publish empty content when signer lacks encryption
- **Status:** Resolved in `@kehto/runtime` 0.33.0. `handleRelayPublishEncrypted` rejects unavailable encryption (`encryption unavailable: <scheme>`), and `encryptAndPublish` rejects missing/empty/plaintext-equal ciphertext with `encryption failed` before signing or publishing (verified in installed `@kehto/runtime/dist/index.js:2375-2415`).
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/runtime`)
- **Spec:** NAP-RELAY lines 56, 257, 272: `publishEncrypted` MUST encrypt content with NIP-04/NIP-44 before signing/publishing and fail if encryption is unavailable.
- **Evidence:** `@kehto/runtime` 849–871` (line 856) falls back to `peSigner.nip44?.encrypt(...) ?? ""` / `nip04` equivalent, then signs and publishes an event with empty `content` instead of rejecting.
- **Impact / required change:** Throw a protocol error when the signer/encryption method is unavailable; never publish unencrypted/empty content.

### RL-04 — `relay.closed` sends `message` instead of optional `reason`
- **Status:** Resolved shell interposition. `outbound-message.ts` maps legacy `relay.closed.message` onto spec `reason` while preserving an existing `reason`. Tests: `outbound-message.test.ts` "maps legacy relay.closed message fields onto the spec reason field".
- **Severity:** Low
- **Owner:** Dependency (`@kehto/runtime`)
- **Spec:** NAP-RELAY wire line 79: `relay.closed` has `subId` and optional `reason?`.
- **Evidence:** `@kehto/runtime` 707–717` emits `{subId, message: ""}`; the binding ignores the payload and error docs at line 138 refer to `reason`.
- **Impact / required change:** Emit `reason` with the close cause and consume it in the binding.

### RL-05 — Scoped relay URL policy permits loopback/private-network hosts
- **Status:** Resolved. Shared strict relay policy (`packages/nostr-engine/src/relay-policy.ts` plus network policy) requires wss and blocks private/loopback/link-local hosts for napplet-supplied and scoped relays. Tests: `relay-policy.test.ts`, `network-policy.test.ts`, shell-adapter fallback policy test, and service-registration planning tests.
- **Severity:** Medium
- **Owner:** Shell / contract
- **Spec:** NAP-RELAY line 276: the shell SHOULD validate scoped relay URLs against SSRF/internal addresses; NAP-OUTBOX line 302 makes the private-network block a MUST for outbox routing (see OB-01).
- **Evidence:** `packages/nostr-engine/src/relay-policy.ts:17-50` validates scheme/credentials/fragment/count/allow-deny but never resolves or blocks private IPs/loopback; relay service registration (`packages/kehto-adapters/src/service-registration.ts:97-108`) uses this policy for napplet-supplied scoped relays, so `wss://127.0.0.1` and private-network hosts are accepted.
- **Impact / required change:** Add host/IP policy checks shared by relay and outbox URL validation, blocking loopback/private/link-local hosts.
- **Aligned:** Wire `relay` option pass-through, `relayHints` sidecar construction, query result collection, publish signing through the host, and subscription/eose/close lifecycle are otherwise broadly aligned.

---

## 13. NAP-OUTBOX

### OB-01 — `options.relays` can target loopback/private-network hosts
- **Status:** Resolved. Outbox explicit relay validation uses strict relay/network policy and rejects disallowed, private, or loopback hosts with policy errors instead of connecting. Tests: outbox-service disallowed-explicit-relay tests, `network-policy.test.ts`, and `relay-policy.test.ts`.
- **Severity:** High
- **Owner:** Shell / contract
- **Spec:** NAP-OUTBOX line 302: the shell MUST validate napplet-supplied relay URLs and MUST NOT let napplets force connections to private-network relays or disallowed hosts.
- **Evidence:** `packages/kehto-adapters/src/service-registration.ts:154` (`isRelayAllowed`) delegates only to `relayPolicy.normalize(url, "explicit")`; `packages/nostr-engine/src/relay-policy.ts:17-50` has no loopback/private-IP host blocking; the router's `allowed` filter uses this same predicate, so explicit private-network relay URLs are admitted.
- **Impact / required change:** Reject private/loopback/link-local relay hosts in the shared relay URL validator and therefore in outbox explicit-relay validation.

### OB-02 — Resolve plan `source` never reports `cache`
- **Status:** Resolved. The shell outbox service plans reads/writes and reports actual plan source including `cache`, `nip65`, `policy`, and `fallback`. Tests: outbox-service cache/source plan tests and service-registration "labels ephemeral outbox relay plans as shell fallback" and cached NIP-65 tests.
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/services`) + shell wrapper
- **Spec:** NAP-OUTBOX lines 50–53, 97–103: plan `source` enum is `nip65 | cache | policy | fallback` and must report the actual source used, including cached NIP-65 lists.
- **Evidence:** `@kehto/services` `resolvePlan` 2885–2919 sets `nip65` whenever any discovered relays exist, otherwise `fallback`/`policy`, and never emits `cache`; the shell wrapper `service-registration.ts:157-168` only overrides ephemeral-identity fallback to `"fallback"`.
- **Impact / required change:** Distinguish cache-sourced relay lists from live NIP-65 resolution in the service/runtime and surface `cache` in plan output.

### OB-03 — Own write set has no configured-relay fallback when NIP-65 is missing
- **Status:** Resolved. Outbox publish resolves the own write set from NIP-65/cache and falls back to configured write relays when unavailable, rejecting only when no usable write relays exist. Tests: outbox-service "merges own NIP-65 or cached write targets and falls back to configured write relays" and "rejects publishes without an author or usable own write relays".
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/services`) / shell wiring
- **Spec:** NAP-OUTBOX line 295: SHOULD fall back to configured relays when NIP-65 is absent/stale/unreachable for read targets and the user's own write set.
- **Evidence:** `@kehto/services` `resolvePublishTargets` 3238–3250, 3261–3285 calls `resolveRequiredRelays(ctx, [signed.pubkey], "read")`, and `resolveRequiredRelays` 2861–2884 returns an error (`"relay list unavailable"`) when the author list is missing, so a non-ephemeral signed-in user with no NIP-65 cannot publish; only the ephemeral wrapper path has fallback (`service-registration.ts:129-155`).
- **Impact / required change:** Apply the configured read/write fallback policy for the user's own write set when NIP-65 is unavailable, while preserving the spec's toInboxes/required-target failure semantics.

### OB-04 — Author derivation ignores tag hints/shell policy and partial fallback
- **Status:** Resolved. Author derivation merges filters, valid `#p` tag hints, and options; missing-author resolution falls back per author and reports incomplete planning. Tests: outbox-service derive/dedup hint, invalid-hint, missing-author fallback, and partial-error tests.
- **Severity:** Medium
- **Owner:** Dependency (`@kehto/services`)
- **Spec:** NAP-OUTBOX line 141, 295: query/subscribe derive authors from `filters.authors`, `options.authors`, tag hints, and shell policy; missing authors should fall back to configured relays and mark incomplete appropriately.
- **Evidence:** `@kehto/services` `deriveAuthors` 2846–2854 merges only `filters.authors` and `options.authors`; query/subscribe start paths (2989+, 3164+) fall back only when there are no initial targets, not per missing author when some other authors resolved.
- **Impact / required change:** Incorporate tag hints/shell policy author derivation and per-author missing-list fallback/incomplete reporting.

### OB-05 — Binding returns raw wire envelopes and mishandles error envelopes in `resolveRelays`
- **Status:** Resolved shim. `napplet-client-shim.ts` projects outbox results to documented result/plan objects and rejects error envelopes. Tests: shim outbox projection and error/malformed-result tests.
- **Severity:** Low
- **Owner:** Dependency (`@kehto/shell`)
- **Spec:** NAP-OUTBOX API/schemas lines 105–137: methods return documented result/plan objects; errors reject/throw rather than returning transport envelopes.
- **Evidence:** `@kehto/shell` `makeOutbox` 2166–2205` uses `rejectOnError: false` for all requests; `getEvent`/`query`/`publish` return wire envelopes including `type`/`id`; `resolveRelays` maps `msg.plan ?? msg` so a top-level error envelope resolves as the "plan" object with no `relays`/`source`.
- **Impact / required change:** Project wire responses to contract result objects and reject on error envelopes.

### OB-06 — Explicit denied relays are silently dropped from publish targets
- **Status:** Resolved. Explicitly requested relays that policy denies produce a policy error rather than silent filtering. Tests: outbox-service explicit-relay rejection tests across getEvent/query/subscribe/publish.
- **Severity:** Low
- **Owner:** Dependency (`@kehto/services`)
- **Spec:** NAP-OUTBOX line 145: publish uses the validated union of targets and must fail when a required target cannot be satisfied; disallowed explicit relays should produce a policy error rather than silent omission.
- **Evidence:** `@kehto/services` `resolvePublishTargets` 3238–3250, 3261–3285 adds explicit `options.relays` then filters through `allowed`; denied entries are dropped silently, and publish can still succeed because other targets exist.
- **Impact / required change:** Return a policy failure when an explicitly requested relay is denied, rather than silently filtering it.

### OB-07 — Outbox publish signs and publishes without consent or prior policy approval
- **Status:** Resolved. Outbox publish requires host consent via `apps/shell/src/outbox-consent.ts` with persisted per-napplet allowances before signing; denial, absent, or throwing consent fails closed. Tests: outbox-service consent/publish tests.
- **Severity:** Medium
- **Owner:** Shell
- **Spec:** NAP-OUTBOX line 305: the shell SHOULD show consent UI or require prior policy approval before signing and publishing events.
- **Evidence:** `@kehto/services` outbox `handlePublish` 2758–2778 calls `router.publish`, and the router signs via the injected `signEvent` callback (`packages/kehto-adapters/src/service-registration.ts:152` → `accounts.sign`), bypassing runtime consent handling. The platform consent handler (`apps/shell/src/platform.ts:175-187`) only handles requests surfaced by the runtime (undeclared-service/firewall-policy/sign-kind), and outbox publishing invokes `accounts.sign` directly with no prompt or per-napplet allowance UI.
- **Impact / required change:** Gate outbox signing/publishing through shell policy or user consent (per-napplet allowance or explicit prompt showing event kind/content/relays) before signing, preserving single-signing semantics.
- **Aligned:** Event dedup by id, signature verification via injected `verifyEvent`, `getEvent` id matching, single signing per publish, required `toInboxes` resolution/failure, publish URL dedup, subscription lifecycle, and `StoreAwareOutboxRouter` local-store hydration/echo dedup are broadly aligned apart from OB-01–OB-07.

---

## 14. Manifest and NIP-5D installation

### M-01 — `nostr://` source is accepted without validating NIP-34 kind-30617 clone URL semantics
- **Status:** Resolved. `packages/napplet-manifest/src/parser.ts` validates `nostr://` sources against NIP-34 kind-30617 clone URL grammar (naddr or author/clone segments with optional relay hint) and only accepts `source-commit` with a valid Git source; invalid optional metadata is dropped with warnings. Tests: `manifest.test.ts` "fails soft on malformed source locations and source pins without blocking loading" covers valid and invalid Nostr sources.
- **Severity:** Medium
- **Owner:** Contract (`packages/napplet-manifest`)
- **Spec:** NIP-5D Source (PR #2303, ~lines 162–197): `nostr://` source MUST identify a NIP-34 kind-30617 repository announcement using the NIP-34 clone URL format; `source-commit` is only meaningful with a valid Git source.
- **Evidence:** `packages/napplet-manifest/src/parser.ts:74-92` (`isSourceLocation`) accepts any nonempty string with the required scheme; `parser.ts:368-392` validates `source-commit` format only conditionally on presence of a source, and never checks kind-30617/clone URL structure.
- **Impact / required change:** Validate `nostr://` source strings against the NIP-34/kind-30617 clone URL grammar and reject/label invalid commit references accordingly.

### M-02 — Built-in napplets install from unsigned local manifest templates and synthetic catalog IDs
- **Status:** Resolved via formalized trusted-local exception. Built-ins install only through the explicit `allowTrustedLocalTemplates` opt-in in `PackageInstaller` with local provenance principal `development local:<catalogId>`; remote installation still requires signed manifests and cannot reach the local path. Tests: gateway "installs trusted local templates without fabricating event identity" and invalid-signature rejection; permission-adapter "isolates local templates under a development principal".
- **Severity:** Medium
- **Owner:** Shell + contract (requires explicit trusted-local policy or spec allowance)
- **Spec:** NIP-5D Identity/Manifest: resolve the signed manifest event, verify its signature and coordinate, and bind the iframe to the verified identity before loading.
- **Evidence:** `apps/shell/vite.napplets.ts:134-183` discovers built-ins and builds manifest templates from `.nip5a-manifest.json`; `packages/napplet-gateway/src/package-installer.ts:78-81` (`installLocal`) installs them using `verifyLocalManifestTemplate` (`packages/napplet-manifest/src/parser.ts:533-552`), not a signed kind 5129/15129/35129 event; `packages/napplet-manifest/src/catalog-id.ts:17-52` synthesizes local catalog IDs using a `"local"` namespace part and snapshot artifact hash.
- **Impact / required change:** Either resolve/verify signed manifest events for built-ins, or formalize a trusted-local exception policy accepted by the spec/gateway; in both cases ensure identity displays accurately and the exception cannot be reached from remote installs.

### M-03 — Valid manifests with zero `server` tags are rejected
- **Status:** Resolved. Artifact fetch allows zero `server` tags and uses configured shell/gateway fallback servers, failing only if no source matches the artifact hash. Tests: artifact-fetch "uses configured fallback servers for manifests without server tags" and gateway "uses shell fallback artifact servers when the manifest has no server tags".
- **Severity:** Medium
- **Owner:** Contract (`packages/napplet-manifest`)
- **Spec:** NIP-5D Manifest lines 110, 125: `server` tags have cardinality 0+ and SHOULD hint Blossom servers; absence of hints does not invalidate the manifest.
- **Evidence:** `packages/napplet-manifest/src/artifact-fetch.ts:92-94` rejects a manifest with zero `server` tags before attempting artifact resolution, so a valid manifest without hints cannot install even when the shell has configured/gateway artifact sources.
- **Impact / required change:** Allow 0 server tags and source the artifact from configured shell/gateway servers, failing only if no source can satisfy the artifact hash.

### M-04 — Parser accepts http server origins that artifact fetch rejects
- **Status:** Resolved. Server origin parsing and normalization reject insecure remote HTTP origins at parse/fetch time, with loopback HTTP allowed only under explicit local opt-in. Tests: artifact-fetch origin/HTTPS policy tests, gateway insecure-hint rejection and loopback opt-in tests.
- **Severity:** Low
- **Owner:** Contract (`packages/napplet-manifest`)
- **Spec:** NIP-5D Manifest/Presentation: manifest server/icon/screenshot URLs must be usable secure origins; behavior should be consistent between validation and fetch.
- **Evidence:** `packages/napplet-manifest/src/servers.ts:7-20` (`normalizeServerOrigin`) accepts `http:` origins; `packages/napplet-manifest/src/servers.ts:23-34` (`parseArtifactServer`) and `artifact-fetch.ts:95-106` skip/reject non-loopback `http:` origins.
- **Impact / required change:** Align manifest validation with fetch policy (reject insecure origins at parse time, or explicitly allow loopback with clear policy).

### M-05 — Icon/screenshot/preview metadata is parsed but never displayed or verified by shell UI
- **Status:** Documented dormant; register REG-04. Icon/screenshot/preview metadata is parsed but no shell UI displays or fetches catalog presentation metadata, and optional NIP-5D 31990 handlers are not implemented; when display is added, SHA-256 fetch/decode and type rules (PNG/JPEG/WebP, no SVG, first preview only) are required. No code change needed while dormant.
- **Severity:** Low
- **Owner:** Shell / contract (dormant feature)
- **Spec:** NIP-5D Presentation/Icon lines 201–232: when icons/screenshots/previews are displayed, fetch+verify SHA-256 and decode; icon MUST be PNG/JPEG/WebP (no SVG); multiple previews ignored per rules; NIP-5D optional shell-catalog handlers (31990/N tags) are MAY.
- **Evidence:** `packages/napplet-manifest/src/parser.ts:336-366` parses display metadata, but no shell UI consumes/fetches/renders/verifies icons, screenshots, or previews; optional 31990 handler support is absent.
- **Impact / required change:** If/when the shell displays catalog metadata, implement the fetch/hash/decode/type rules; otherwise record this as intentionally dormant.
- **Aligned:** Remote install verifies manifest signatures (`parser.ts:520-531`), computes catalog IDs per NIP-5D/NAP-INTENT (`catalog-id.ts:17-52`), fetches artifacts following BUD-01 3xx Blossom redirects with no credentials/timeout/size cap and SHA-256 verification (`packages/napplet-gateway/src/remote-package.ts:30-72`, `artifact-fetch.ts:88-148`, `artifact.ts:8-18`), skips invalid server hints, and parser constraints (one `x`, `d` only on 35129, nonempty plain content, title/source/icon/media/lineage/capabilities validation) broadly match. Optional `screenshot`/`preview` malformed-field handling is lenient as NIP-5D permits.

---

## 15. Napplet and test/fixture legacy protocol usage

### N-01 — Built-in napplets still use legacy intent object API and `inc.on` delivery
- **Status:** Resolved. Built-in napplets use canonical `intent.invoke(uri, options)` and `intent.onDelivery`; manifests updated/rebuilt. Verified by grep across `napplets/*/src`, built-in unit tests, sandbox assertion (`problem-composer/src/sandbox.test.ts` forbids `inc.on(`), and conformance.
- **Severity:** Medium
- **Owner:** Napplet (`napplets/*`)
- **Spec:** NAP-INTENT lines 34–39, 76–86, 126–137, 156–175: callers use convention URI `intent.invoke`; handlers consume deliveries via `intent.onDelivery`.
- **Evidence:** `napplets/view-problem/src/main.ts:464,474,763`; `napplets/navigate-problem-tree/src/main.ts:271`; `napplets/problem-composer/src/revise-view.ts:292` and `src/main.ts:70,77`; `napplets/request-merits/src/main.ts:274`; `napplets/nostrocket-state/src/main.ts:293` invoke legacy object intent and/or subscribe for deliveries with `inc.on(topic)`.
- **Impact / required change:** After the binding/shell implement NAP-INTENT, migrate these calls to convention URIs and `intent.onDelivery`.

### N-02 — Fixture and browser tests encode legacy transport/API assumptions
- **Status:** Resolved. Fixture and browser tests migrated to NIP-5D port transport, canonical APIs, and current shell UI behavior (`apps/shell/src/fixture.ts`, `tests/browser/shell.spec.ts`): readiness checks wait for `#status` to be hidden, dock actions use the current menu buttons or installed-napplet test hook, and preferences assertions use the current relay sections. The former stale baseline assertions were updated.
- **Severity:** Low
- **Owner:** Tests / fixture harness
- **Spec:** NIP-5D Transport/Identity (port handoff, hello bootstrap), NAP-SHELL, NAP-INTENT, NAP-INC, NAP-RESOURCE.
- **Evidence:** `apps/shell/src/fixture.ts:36-59` uses `shell.ready`/`supports`, legacy object `intent.invoke`, `inc.on` delivery, and resource `bytes`; `tests/browser/shell.spec.ts:334,355,387,502,583,695` probe/intercept window-level messages (e.g., line 583 intercepts window-level `identity.getPublicKey`, line 695 posts window-level `shell.ready` and expects window `shell.init`).
- **Impact / required change:** Update fixtures/tests with the port transport and spec APIs, while keeping unrelated baseline assertions unchanged per repository testing rules.

---

## Appendix A — Spec inconsistencies and standards/platform gaps

### SPEC-01 — NAP-CONFIG schema error field name mismatch (`message` vs `error`)
- **Status:** Recorded; implementation follows wire `error`. `config-service-guard.ts` and `@kehto/services` emit `config.schemaError {code, error}`; the client shim presents `{code, message}` to napplets. Proposed upstream change: reconcile `ConfigSchemaError` field name to `error` (or update the wire table consistently). Tests: `config-service-guard.test.ts`, `napplet-client-shim.test.ts`.
- NAP-CONFIG `ConfigSchemaError` (line 53) defines a `message` field, while the wire table and samples (lines 95, 115, 147) use `error`. The implementation follows `error` on the wire. The spec should reconcile the field name; audit treats `error` as wire truth.

### SPEC-02 — NAP-RESOURCE merge metadata vs master tree
- **Status:** Recorded; implementation audited against NAP-RESOURCE PR #80 living draft (head `ae5b9c64`) because `naps/NAP-RESOURCE.md` remains absent from master despite the PR #13 merge metadata. Proposed upstream change: publish/merge the living NAP-RESOURCE text so implementations have a stable citation.
- GitHub reports PR #13 merged (`merged_at 2026-07-03T10:55:15Z`, head `8c0645d32c`), but `naps/NAP-RESOURCE.md` is not present in the master tree at audit time. This log audits the PR head text and records the repository/publishing inconsistency for spec editors.

### SPEC-03 — NAP-RESOURCE DNS-time private-IP blocking and sandboxed Worker SVG rasterization exceed page-level fetch capabilities
- **Status:** Recorded platform limitation; mitigated; register REG-06. Page-level `fetch` cannot observe DNS-resolved IPs before connection or inspect opaque redirects, and a no-network Worker cannot be absolutely guaranteed by page APIs. Implemented mitigations: host/IP policy for literals and hostnames, manual redirects capped at 5 with per-hop validation, opaque redirect rejection (`blocked-by-policy`), raw SVG rejection with safe-SVG checks and capped worker rasterization, and `decode-failed` when rasterization is unavailable. Proposed upstream change: define a browser fetch-broker/IP-observable mechanism or relax the DNS-time/SVG-Worker invariants; tracked with R-01/R-02.
- NAP-RESOURCE lines 122–136 require blocking private/link-local/metadata addresses **after DNS resolution before connection** and re-checking every redirect, plus lines 127–130/199–200 require SVG rasterization in a **no-network sandboxed Worker**. Browser page-level `fetch` does not expose resolved IP addresses or intercept DNS resolution, and Worker/CSP facilities cannot guarantee these stronger invariants without browser/platform support. R-01/R-02 are implementation gaps to be mitigated, but full compliance needs a governing spec relaxation or platform mechanism (e.g., an out-of-page fetch broker) rather than a local convention.

### SPEC-04 — Web projection transport/handshake drift
- **Status:** Recorded; implementation follows NIP-5D MessagePort `napplet.hello` transport plus NAP-SHELL's optional readiness exchange, not the web projection's postMessage/no-handshake prose. Proposed upstream change: revise `projections/web.md` to align with NIP-5D and NAP-SHELL. Covered by T-01–T-03 and S-01–S-03.
- `projections/web.md` states no `shell` handshake is required and describes a `postMessage` carrier, while NAP-SHELL defines an optional readiness exchange (`shell.ready`/`shell.init`) that must not gate other domains, and NIP-5D requires the `napplet.hello` MessagePort handoff with postMessage limited to the hello. The projection should be revised to align with the governing NAP-SHELL and NIP-5D text.

### SPEC-05 — Draft NAPs still describe postMessage/async-boundary prose
- **Status:** Recorded; implementation follows NIP-5D port transport plus each NAP's semantic contract; no window-level NAP transport remains. Proposed upstream change: update draft NAP prose (RELAY, STORAGE, etc.) that still implies `postMessage`/async boundary messaging. Covered by T-01/T-06 and client shim tests.
- Draft NAP files (RELAY #2, STORAGE #3, etc.) retain `postMessage`/async boundary wording that predates or conflicts with the NIP-5D port-only transport. Implementation must follow NIP-5D transport plus the NAP's semantic requirements; the draft specs should be updated to avoid suggesting window-level messaging is valid.

### SPEC-06 — NAP-CONFIG error-code enum omits codes present in its error table
- **Status:** Recorded; implementation emits `no-schema`, `schema-too-deep`, and `unknown-section` per the NAP-CONFIG error table and shell behavior. Proposed upstream change: complete the `ConfigSchemaErrorCode` enum to include these codes. Covered by `config-service-guard.test.ts` and `napplet-client-shim.test.ts`.
- NAP-CONFIG `ConfigSchemaErrorCode` enumeration (line 46) omits `no-schema`, `schema-too-deep`, and `unknown-section`, which are present in the error-code table (lines 340, 342, 343) and required by the shell-behavior text (`schema-too-deep` at lines 237–239; `no-schema` referenced by shell guarantees). The implementation emits these codes; the spec enum should be completed.

---

## Appendix B — Appears aligned (verified, outside the gaps above)

- **NIP-5D sandbox basics:** `sandbox="allow-scripts"` without `allow-same-origin` (window-manager.ts:185); sealed `nostr`/`fetch`/`WebSocket`/storage globals (response-builder.ts:9-10); `connect-src 'none'`; no `window.nostr`.
- **Remote install integrity:** manifest signature verification, catalog-id computation, BUD-01 redirect-following artifact fetch with no credentials/timeout/size cap, SHA-256 verification, and rejection of invalid hints match NIP-5D/NAP-INTENT.
- **NAP-IDENTITY:** Read-only identity methods, wire/error shapes, provider mapping for standard list kinds (`packages/kehto-adapters/src/identity-providers.ts`), and account-change wiring (`service-registration.ts:173-183`) are broadly aligned aside from T-01/T-02 and ID-01.
- **NAP-INC:** Convention transposition, channel open/result ordering, `onClosed` retention, sender exclusion, exact topic routing, and channel listing are aligned aside from C-01–C-05.
- **NAP-STORAGE:** Shared vs instance scoping mechanics, `keys` filtering, default 512 KiB quota, and error for invalid scope/missing key parameter are aligned aside from ST-01–ST-03 and M-02 provenance.
- **NAP-CONFIG:** Core-subset schema validation, forbidden keywords, depth check, secret-with-default rejection, default resolution, `additionalProperties: false` top-level, orphan handling, and `no-schema` generation exist in `@kehto/services`.
- **NAP-RESOURCE service layer:** Request/result/error shapes, per-URL ordering, independent per-URL failures, blob+mime success, and cancel handling exist in `@kehto/services` (host fetch wiring remains as described).
- **NAP-LINK validation:** Relative URL rejection, forbidden schemes (`javascript/data/blob/file/local/code`), credential stripping/rejection, and `noopener/noreferrer` intent are aligned (`link-service.ts:19-79`); only prompt context/IDN display, persistence/rate-limit, result shape, and the L-04 status-signal bug remain.
- **NAP-UPLOAD Blossom path:** SHA-256/size verification, NIP-94 tags/types, status/progress events, and binding info/status shapes align.
- **NAP-OUTBOX mechanics:** Event dedup, signature verification, `getEvent` id matching, single signing, required `toInboxes` resolution/failure, subscription lifecycle, and `StoreAwareOutboxRouter` local store hydration/echo dedup align.
- **NIP-5D manifest parsing:** Single `x`, `d` only on 35129, nonempty plain content, title/source/icon/media/lineage/capabilities validation, and optional-field leniency are broadly aligned (M-01–M-05 cover remaining differences).

---

## Appendix C — Suggested remediation order

1. **Transport and isolation:** T-01, T-02, T-03, T-04, T-05, T-06, T-07, T-08.
2. **Critical data leakage:** RL-01 (decrypt incoming NAP-RELAY events before delivery).
3. **Resource security:** R-01, R-02, R-03 (SSRF/IP policy, SVG handling, scheme integrity) with SPEC-03 tracked as a platform/spec dependency.
4. **Shell identity/domain correctness:** S-01, S-02, S-03, ID-01, TH-01; ST-01 stable storage identity.
5. **Intent delivery and auth:** I-01, I-02, I-03, I-04, I-05; N-01/N-02 follow.
6. **Upload and outbox policy enforcement:** U-01, U-02, U-04; OB-01–OB-07; RL-03, RL-05.
7. **INC integrity:** C-01, C-02, C-03, C-04, C-05.
8. **Config UX/protocol:** CF-01–CF-06; ST-02/ST-03; RL-02/RL-04; L-01–L-04.
9. **Manifest/installer:** M-01–M-05 and spec reconciliations SPEC-01, SPEC-02, SPEC-04, SPEC-05, SPEC-06.

---

*The original audit baseline above remains the audit-time snapshot. Per-finding Resolution lines and the Resolution summary record the post-remediation status, evidence, and remaining dependency blockers against the verified living specs and upgraded dependencies.*

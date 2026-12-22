# Kehto + Applesauce host platform

## Build

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm test:conformance
pnpm test:browser
pnpm build
```

Production files are written to `apps/shell/dist`. The default build uses `/`
as its base path; `pnpm --filter @platform/shell build:github` uses `/rocketshell/`.

## Local agent skills

Repository-owned agent workflows live beside the scope where agents discover
them. Napplet authoring skills are mirrored at repository and `napplets/`
scope; both copies must remain aligned.

| Skill | Purpose | Local definitions |
| --- | --- | --- |
| `applesauce` | Build reactive Nostr clients with Applesauce and RxJS. | [repository agent skill](.agents/skills/applesauce/SKILL.md) |
| `build-napplet` | Implement a designed sandboxed napplet. | [repository scope](.codex/skills/build-napplet/SKILL.md), [napplets scope](napplets/.codex/skills/build-napplet/SKILL.md) |
| `commit-token-cost` | Estimate Codex, MiniMax Code, or adapted harness token cost per commit in USD and sats. | [napplets scope](napplets/.codex/skills/commit-token-cost/SKILL.md) |
| `design-napplet` | Turn a napplet idea into a build specification. | [repository scope](.codex/skills/design-napplet/SKILL.md), [napplets scope](napplets/.codex/skills/design-napplet/SKILL.md) |
| `make-napplet` | Orchestrate napplet design, build, and verification. | [repository scope](.codex/skills/make-napplet/SKILL.md), [napplets scope](napplets/.codex/skills/make-napplet/SKILL.md) |
| `nostrocket` | Discover, inspect, claim, and prove contributor DAG work. | [napplets scope](napplets/.codex/skills/nostrocket/SKILL.md) |
| `port-nostr-app` | Audit and convert a Nostr web app into a napplet. | [repository scope](.codex/skills/port-nostr-app/SKILL.md), [napplets scope](napplets/.codex/skills/port-nostr-app/SKILL.md) |
| `test-napplet` | Run browser protocol conformance before publishing. | [repository scope](.codex/skills/test-napplet/SKILL.md), [napplets scope](napplets/.codex/skills/test-napplet/SKILL.md) |

## Implemented NAP specifications

- **NAP-SHELL** (`shell`): readiness handshake, per-Napplet capability
  negotiation, synchronous capability discovery, and advertised host services.
- **NAP-IDENTITY** (`identity`): active public key and change notifications;
  NIP-65 relay permissions; profile, follows, categorized lists, zaps, mutes,
  blocked users, and NIP-58 badges. Queries use the shared event cache and
  fetch missing data from host relays.
- **NAP-OUTBOX** (`outbox`): outbox-aware queries, subscriptions, publication,
  relay-list resolution, fallback routing, event verification, and lifecycle
  cleanup.
- **NAP-RELAY** (`relay`): mediated subscriptions, queries, publication,
  signing, encryption, relay-tier selection, EOSE handling, and subscription
  cleanup.
- **NAP-STORAGE** (`storage`): persistent key-value storage scoped to the
  runtime-attested Napplet identity.
- **NAP-RESOURCE** (`resource`): policy-controlled metadata and byte fetching
  for HTTPS, approved localhost development URLs, and granted package origins.
  Image, MP4, and WebM responses are content-sniffed; shell media policy caps
  fetched and uploaded media at 64 MiB.
- **NAP-CONFIG** (`config`): scoped configuration reads, writes, schemas, and
  host-rendered settings editing.
- **NAP-THEME** (`theme`): current-theme queries and automatic theme-change
  broadcasts.
- **NAP-INTENT** (`intent`): installed-handler discovery from manifest `z`/`i`
  contracts, catalog-ID-keyed defaults and explicit-handler authorization,
  exact convention matching, derived sender identity, window reuse or creation,
  and ready-gated payload delivery.
- **NAP-INC** (`inc`): exact-match topics, subscriptions, authenticated sender
  attribution, peer channels, broadcast, listing, closure, and window-lifecycle
  cleanup.
- **NAP-LINK** (`link`): confirmed external navigation with protocol and URL
  policy enforcement.
- **NAP-UPLOAD** (`upload`): shell-mediated Blossom upload and authorization.
  The active account's BUD-03 server list takes precedence over fallback
  servers configured in shell preferences.

Hard requirements are declared by signed NIP-5D manifest `R` tags and optional
declarations by `O` tags. These tags are routing hints, not capability grants;
the shell grants only domains it actually wires. A package requiring an
unavailable domain is rejected before its code runs. Optional domains are
feature-detected after runtime injection and must degrade without breaking the
napplet's core task.

## Relay configuration

The shell uses public relay defaults on first run. Configure backup relays,
lookup relays, and fallback Blossom servers through **Preferences** in the
profile menu. Settings persist in browser storage. A connected account's
published NIP-65 inbox/outbox lists and lookup-relay list take precedence over
the corresponding fallback settings.

Relay and Blossom URLs pass host policy at runtime. Production deployment
requires secure URLs; localhost development may use plaintext URLs.

## Open a Napplet

Start development mode:

```sh
pnpm dev
```

Paste a named NIP-5D coordinate into the loader:

```text
35129:266815e0c9210dfa324c6cba3573b14bee49da4209a9456f9484e5106cd408a5:good-morning
```

Coordinates also work as deep links through the `napplet` query parameter. The
shell resolves the latest signed manifest of kinds `5129`, `15129`, or `35129`,
checks its signature, fetches the single self-contained `index.html` artifact by
its manifest `x` SHA-256 from signed `server` Blossom hints, verifies the bytes,
and opens the verified artifact. Runtime identity is derived from verified
manifest data and verified bytes, never from a caller-supplied identifier.

Gap 1 covers manifest parsing, artifact verification, catalog identity, and
storage/routing migration. Full NIP-5D runtime identity compliance still
requires the Gap 2 port handoff and embedding CSP hardening; the current shell
continues to use the window transport until that work lands.

## Built-in Napplets

Napplet source, authoring documentation, and examples live only under
[`napplets/`](napplets/). Workspace packages named `@platform/*-napplet` build
before the shell. Mark a package as loadable with `package.json#napplet`
metadata whose description, title, `requires` (`R`), `optional` (`O`), and
`archetypes` (`z`/`i`) agree with its Vite manifest options. Its build must
produce one self-contained `dist/index.html` plus the plugin-generated
`.nip5a-manifest.json` sidecar (the upstream compatibility filename; it carries
current NIP-5D manifest data).

Development serves each built artifact under `/napplets.dev/` and generates
`/napplets.dev.json`. Production emits only the single `index.html` artifact
under `apps/shell/dist/napplets/`, never the sidecar, and generates version-2
`napplets.json` entries keyed by the artifact SHA-256 and manifest metadata.
Built-ins use explicit local/trusted provenance: the shell validates the
sidecar structure and hash against the artifact and installs through the local
installer path without fabricating signed events. At startup, built-ins enter
the same package store, capability bridge, sandbox, and window manager as
external Napplets. See the [authoring spec](napplets/AUTHORING-SPEC.md) and
[loading architecture](napplets/LOADING-ARCHITECTURE.md).

### Problem media attachments

`problem-composer` accepts user-selected images and videos. It sends file bytes
to shell-owned NAP-UPLOAD; shell selects configured Blossom storage, signs
authorization, and returns a public HTTPS URL. The composer inserts that URL
directly into the problem description using Markdown image syntax:

```markdown
![Screenshot](https://blossom.example/<hash>)
```

`view-problem` never loads remote media directly. It resolves Markdown media
URLs through NAP-RESOURCE, creates temporary blob URLs, renders supported image
or video controls, and revokes those URLs when view changes. The composer
declares NAP-UPLOAD as a hard manifest requirement; failed media reads remain
visible as diagnostic fallback text.

## Static deployment

Choose the build script matching the deployment path, then publish the whole
`apps/shell/dist` directory. Server must serve `service-worker.js` from the same
application scope. Do not rewrite `/__napplet__/` virtual package responses
through server routes; service worker owns them.

## Compatibility

Exact versions live in `PLATFORM_COMPATIBILITY`, workspace manifests, and `pnpm-lock.yaml`. CI installs frozen lockfile, compiles import probes, runs unit/browser/conformance suites, and builds both shell and reference Napplet.

The supported contract is profile `platform-nap-v1`: `@napplet/nap` and
`@napplet/core` 0.31.1, Kehto runtime 0.22.0, and Kehto shell/services 0.20.0.
Manifest tooling is pinned to `@napplet/vite-plugin` 0.19.0 with isolated
conformance tooling `@napplet/conformance` 0.32.0 / `@napplet/conformance-cli`
0.7.8. The conformance CLI validates build/runtime conformance but cannot
resolve a signed manifest event from a local sidecar alone, so manifest
structure and hash checks are covered by the manifest package and build
validation tests. Application guidance lives in
[`packages/platform-contract/README.md`](packages/platform-contract/README.md).

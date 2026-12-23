# Napplet Authoring Specification

This document defines how napplets in this repository are designed, created,
built, verified, loaded, and prepared for publication. It covers napplet-owned
code only. Shell and runtime implementation belongs elsewhere.

Napplet tooling and NIP-5D remain alpha. Before changing protocol-facing code,
compare this document with the current [napplet getting-started guide],
[NIP-5D status], and [NAP domain specifications]. Normative protocol language
belongs to those upstream specifications; repository-specific requirements are
identified below.

## 1. Product boundary

A napplet is a small, single-purpose web application hosted in a sandboxed
iframe. It renders product UI and asks its shell to perform mediated work. It
does not own the user's signer, relay pool, persistence, or host navigation.

Every napplet in this monorepo MUST:

- live at `napplets/<dTag>/`;
- do one narrow product job;
- build independently;
- emit one self-contained `dist/index.html`;
- communicate through injected NAP domains;
- declare only domains it directly calls;
- tolerate optional domains being absent;
- clean up subscriptions and resource handles when no longer needed;
- pass type checking, build verification, and conformance checks before release.

Runtime packages, host services, service workers, registry generators, and
shell UI MUST NOT be placed under `napplets/`.

## 2. Sandbox contract

The host loads napplets using `sandbox="allow-scripts"` without
`allow-same-origin`. Napplet code MUST assume an opaque origin. The shell
verifies the single artifact against its NIP-5D manifest `x` hash before
injection.

The current shell loads napplets with the NIP-5D `napplet.hello` MessagePort
handoff, port-bound identity, a first-element-in-`head` CSP with
`connect-src 'none'`, and embedding-document `frame-src 'none'` hardening.
Napplet code must follow the injected `@napplet/sdk` / `window.napplet` domain
surface and must not depend on transport details.

Napplet code MUST NOT use:

- `window.nostr` or direct signer APIs;
- private keys;
- `localStorage`, `sessionStorage`, IndexedDB, Cache Storage, or service workers;
- direct `fetch`, `WebSocket`, or `EventSource` access for product data;
- `window.parent` DOM access;
- cookies or host globals;
- external runtime assets that require ambient network access.

Use shell-mediated domains instead: `storage` for persistence, `resource` or
`upload` for bytes, `outbox` or `relay` for Nostr traffic, `identity` for the
active account, `link` for external navigation, and `intent`/`inc` for napplet
coordination.

The shell authenticates the iframe through `MessageEvent.source`, not data sent
by the napplet. Napplet code MUST NOT invent or send a caller identity. Treat
incoming intent/INC payloads as application input and validate their shape.

## 3. Required project layout

```text
napplets/<dTag>/
├── src/
│   └── main.ts
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
└── dist/                    # generated, never hand-edited
    ├── index.html
    └── .nip5a-manifest.json # generated NIP-5D sidecar (compatibility filename)
```

Built-in packaging expects exactly one self-contained `dist/index.html`.
`.nip5a-manifest.json` is the upstream compatibility sidecar name; the pinned
`@napplet/vite-plugin` 0.19.0 emits current NIP-5D manifest fields
(kind `35129`, `d`, single `x`, non-empty plain-text content, `R`/`O`, `z`/`i`).
It is an unsigned template, not a signed Nostr event, and is never served as
runtime napplet content. The shell validates it against `sha256(dist/index.html)`
and rejects extra dist files for single-file built-ins.

## 4. Create and initialize

Either start from an existing sibling napplet or use the current upstream
`napplet` CLI to scaffold a project, then move it under `napplets/<dTag>/` and
align it with this repository's workspace scripts, dependencies, and metadata
surfaces. Upstream scaffold files such as `.napplet/config.json` are optional
CLI state; they are not required for built-in discovery or runtime loading.

Keep the `dTag`, package name, Vite `nappletType`, and directory name aligned.
For named manifests (`kind 35129`) the `d` value is opaque and case-sensitive;
it MUST remain stable after publication. Built-in local installs use local
catalog identity and never synthesize a signed event or fake coordinate.

## 5. Repository metadata

Built-in discovery requires `package.json#napplet`, Vite manifest options, and
the generated sidecar to agree:

```json
{
  "name": "@platform/my-napplet-napplet",
  "private": true,
  "type": "module",
  "napplet": {
    "dTag": "my-napplet",
    "title": "My Napplet",
    "description": "One precise job.",
    "requires": ["identity", "storage", "outbox"],
    "optional": ["resource"],
    "archetypes": [
      { "slug": "item", "convention": "napplet:item/open" }
    ]
  }
}
```

`description` MUST be non-empty plain text; NIP-5D clients must not treat it as
HTML or Markdown. `requires` maps to manifest `R` tags, `optional` maps to `O`
tags, and each archetype maps to a `z` tag plus an `i` tag whose second element
is the exact convention identity; remaining `i` elements are ordered parameter
names. Only include parameter names the napplet actually advertises.

Package name MUST match `@platform/*-napplet`; root build scripts use that
pattern to build napplets before shell packaging.

## 6. Dependencies and imports

Napplet application code SHOULD import typed domain wrappers from
`@napplet/sdk`:

```ts
import { identity, outbox, storage } from "@napplet/sdk";
```

Direct `window.napplet.<domain>` access is valid for post-injection optional
domain fallback checks, but this TypeScript monorepo SHOULD use SDK named
exports for calls. Napplet code MUST NOT import `@napplet/shim`; runtime owns
namespace injection before application code runs. Import public package entry
points only.

Applesauce, relay pools, account managers, and signers belong to shell/runtime
implementation here. A napplet MUST NOT create its own `EventStore`, relay pool,
or signer to bypass NAP mediation.

## 7. Capability selection

`requires` is the least-capability declaration mapped to manifest `R` tags,
not a list of everything the shell might support. Add a domain only when
production code directly invokes it. `optional` maps to `O` and is for
feature-detected enhancements.

Manifest `R`/`O` declarations are routing hints, never capability grants: the
shell exposes only domains it actually wires to the injected namespace. Unknown
bare domain names are accepted as declarations rather than rejected by a parser
allowlist; check shell compatibility against the complete required set.

Common choices:

- `identity`: active public key, profile-related identity calls, account change.
- `storage`: instance- or napplet-scoped persistent state.
- `outbox`: outbox-aware Nostr query, subscription, signing, and publication.
- `relay`: explicit shell-mediated relay operations when outbox routing is not
  correct product behavior.
- `resource`: policy-controlled remote metadata or bytes.
- `upload`: shell-mediated Blossom upload.
- `config`: host-managed settings and schema.
- `theme`: initial theme and theme updates.
- `intent`: discover or open another archetype handler.
- `inc`: exact-topic inter-napplet messages.
- `link`: confirmed external navigation.

Hard capability absent: render clear non-destructive error and stop affected
flow. Optional capability absent: degrade gracefully. Never invent a discovery
API. Use SDK/domain presence as defined by current package surface.

Keep these declarations synchronized:

1. `package.json#napplet` fields for this repository's built-in registry.
2. `nip5aManifest({ title, description, requires, optional, archetypes })` in
   `vite.config.ts`, mapped to portable manifest `R`/`O`/`z`/`i` tags.
3. Actual domain imports and calls in source.

## 8. Vite build

Use the official build plugin and single-file mode:

```ts
import { nip5aManifest } from "@napplet/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  plugins: [
    nip5aManifest({
      nappletType: "my-napplet",
      title: "My Napplet",
      description: "One precise job.",
      requires: ["identity", "storage", "outbox"],
      optional: ["resource"],
      archetypes: [
        { slug: "item", convention: "napplet:item/open" }
      ],
      artifactMode: "single-file"
    })
  ]
});
```

Expected scripts:

```json
{
  "scripts": {
    "dev": "vite build --watch",
    "build": "vite build",
    "type-check": "tsc --noEmit",
    "verify": "pnpm type-check && pnpm build",
    "test:conformance": "pnpm build && napplet-conformance ./dist"
  }
}
```

`nip5aManifest` and `.nip5a-manifest.json` keep their upstream compatibility
names, but current plugin versions emit NIP-5D manifests with one artifact `x`
hash, `R`/`O` tags, and separate `z` and `i` tags. Do not expect or reintroduce
legacy per-file hashes, aggregate hash content, `path` tags, or a combined
`archetype` tag. Production publishing signs through upstream deploy tooling;
napplet source and repository build configuration MUST NOT contain a production
signing key or environment-variable signing path.

For this monorepo, built-in registry generation reads the generated sidecar,
validates it against `sha256(dist/index.html)`, and rejects missing or extra
runtime files. Source presence does not make an app loadable; `dist/index.html`
must exist when shell dev/build begins.

## 9. HTML and assets

`index.html` MUST contain UTF-8 charset, viewport metadata, meaningful title,
description, and one application entry point. Build output MUST be self-contained
in single-file mode. Plugin-generated head metadata and the sidecar are the
capability declaration sources; do not hand-edit generated HTML or rely on a
stale hand-written `<meta name="napplet-requires">` marker in place of generated
manifest declarations.

Avoid root-relative asset URLs. Built-in packaging rejects extra dist files, so
fold JavaScript, CSS, media bytes, and any other runtime asset into
`dist/index.html` at build time or obtain them through shell-mediated NAPs.

## 10. Application lifecycle

Runtimes inject the domain namespace before napplet code executes. Current
official SDK guidance does not require application code to call
`shell.ready()` or `shell.supports()`; NAP-SHELL is optional and manifest/domain
discovery does not require it. SDK calls delegate to injected domains and report
missing domains. Follow current package API rather than older examples.

Application startup SHOULD:

1. Resolve required DOM elements.
2. Verify hard domain availability using current SDK contract.
3. Load identity, configuration, theme, and stored state concurrently where safe.
4. Render useful pending and failure states.
5. Start subscriptions only after handlers exist.
6. Close every subscription and revoke every resource handle during teardown.

Do not treat raw Vite preview as runtime proof. Without compatible shell, keys,
storage, relay policy, and injected NAP domains do not exist.

## 11. Nostr reads and writes

Prefer `outbox` for social data because shell owns NIP-65 routing and shared
event infrastructure. Use `relay` only when product explicitly requires chosen
relay semantics.

Publish unsigned event templates through shell:

```ts
const result = await outbox.publish({
  kind: 1,
  content: "Hello from a napplet",
  tags: [],
  created_at: Math.floor(Date.now() / 1000)
});

if (!result.ok) throw new Error(result.error ?? "Publish failed");
```

Napplet MUST NOT sign locally, choose user's private key, or fan out directly.
Validate filters and payloads before requests. Bound result sizes and timeouts.
Close live subscription handles when view or napplet ends.

## 12. Storage, configuration, and secrets

Persist app state through NAP-STORAGE. Choose instance scope for one mounted
instance and broader scope only when product semantics require sharing. Keys
should be stable, namespaced by feature, and versioned when stored shape changes.

NAP-CONFIG schema MUST use plugin-supported JSON Schema subset. Do not use
unsupported `$ref` or `pattern`. Secret fields MUST use supported secret marker
and MUST NOT define defaults. Never put credentials, private keys, tokens, or
deployment secrets in source, HTML, package metadata, or generated registry.

## 13. Theme and accessible UI

Use NAP-THEME when available. Apply background and text tokens to full document,
not only inner card. React to theme updates. Provide readable fallback tokens.

UI MUST support keyboard use, visible focus, semantic controls, labeled forms,
status/error announcements, reduced motion, narrow iframe sizes, and long or
localized text. Motion in this repository MUST use GSAP when technically
possible and respect reduced-motion preference.

### UX acceptance checklist

Every napplet UI MUST meet these presentation checks before release:

- **Loading states:** show a skeleton or stable, styled loading state
  (`aria-busy` / `role="status"`) instead of raw, unstyled status text. Avoid
  flashing a loader when data is already available locally.
- **Empty and error states:** state the empty condition explicitly and give
  every empty or error state a next action (retry, clear filter, create, change
  target). Never leave the user at a dead end.
- **No dead-end inputs:** every enabled control has a reachable outcome; after
  success or failure, offer the next step (edit again, start another, retry).
- **Keyboard and focus:** every control is keyboard reachable in a sensible
  order, keyboard interactions have visible focus, and menus or dialogs return
  focus when closed.
- **Shareable state:** where the app has navigable state, expose it through the
  current NAP-INTENT/archetype payload, root coordinate input, or another
  platform-supported deep-link mechanism instead of local-only state. Do not
  invent URL or protocol conventions inside the sandbox.
- **Touch targets:** interactive controls have a target of at least 40x40 CSS
  pixels, with 44px preferred for primary actions and icon buttons.
- **Theme tokens:** style surfaces, text, borders, controls, and focus rings
  with NAP-THEME tokens plus readable fallbacks, and verify light, dark, and
  system themes.

Record the checklist result for each changed built-in (manual pass plus any
focused tests) in the change verification notes.

## 14. Archetypes, intents, and INC

Convention identity is exact and queryless:

```text
napplet:<archetype>/<action>
```

Current NIP-5D manifests advertise archetype roles with `z` tags and accepted
intents with `i` tags. In `vite.config.ts`, declare one `archetypes` entry per
role/convention:

```ts
archetypes: [
  { slug: "item", convention: "napplet:item/open", params: ["id"] }
]
```

This emits `["z", "item"]` and `["i", "napplet:item/open", "id"]`. The
archetype segment of an `i` convention must match a `z` on the same manifest
to be eligible for dispatch. Parameter names are advertised names, never
event-kind constraints; omit `params` when there are none. Legacy combined
`["archetype", ...]` tags are not valid dispatch contracts and must not be used.

NAP-INTENT matching is exact equality over the stable convention; never add
prefix, wildcard, or normalization matching. Catalog identifiers are opaque
runtime-assigned values that distinguish publishers, kinds, and snapshots; never
interpret an id as a `d` tag, event address, or instance id, and never accept a
sender identity from payload data. The runtime derives delivery sender identity
from the authenticated endpoint's verified manifest. Reserved handler names
`default` and `choose` are selection controls, not catalog ids.

Use structured intent result to distinguish request success from `handled`.
Receiving delivery is separate push carrying runtime-attested sender. INC
subscriptions and handler lookup use exact queryless convention identity.

## 15. Verification gates

Run from repository root:

```sh
pnpm check
pnpm build
pnpm test
pnpm test:conformance
pnpm test:browser
```

For one napplet:

```sh
pnpm --filter @platform/my-napplet-napplet type-check
pnpm --filter @platform/my-napplet-napplet build
pnpm exec napplet-conformance napplets/my-napplet/dist
```

Inspect built artifact and generated manifest, not source alone:

```sh
test -f napplets/my-napplet/dist/index.html
rg '"d"|"x"|"R"|"O"|"z"|"i"' napplets/my-napplet/dist/.nip5a-manifest.json
rg 'window\.nostr|localStorage|sessionStorage|indexedDB|fetch\(|WebSocket|EventSource' napplets/my-napplet/src
```

The conformance CLI proves build/runtime conformance against its reference
shell, but a direct sidecar-only run does not resolve and validate a signed
NIP-5D manifest event. In this repository, `pnpm test:conformance` runs
`scripts/manifest-conformance.mjs`, which verifies sidecar/package/domain
agreement and runs the official conformance checks with an ephemeral signed
kind-35129 manifest event; all manifest checks must pass. Do not claim a signed
manifest event was validated when a local CLI report says it was skipped.

Forbidden-surface scan should return no production-code matches unless current
NAP specification explicitly documents exception. Verify manifest `R`/`O`
declarations match direct domain calls exactly, the sidecar hash matches
`sha256(dist/index.html)`, root-relative assets are absent, runtime can mount
under non-root base, missing optional domains degrade, and teardown closes
resources.

## 16. Runtime smoke test

Run through compatible shell, not raw Vite page. Official standalone flow uses
Paja:

```sh
napplet paja -- pnpm vite --host 127.0.0.1
```

For this monorepo, `pnpm dev` first builds all `@platform/*-napplet` workspaces,
starts their watch builds, then starts shell. Confirm:

- napplet appears in `/napplets.dev.json` with its artifact hash;
- single artifact resolves at `/napplets.dev/<dTag>/index.html`;
- sidecar is not served as runtime napplet content;
- shell installs locally/trusted and opens it through sandboxed window manager;
- identity/theme/config states render;
- each declared domain flow works;
- missing optional domain shows designed fallback;
- reload uses new development artifact;
- close removes subscriptions, object URLs, and session state.

## 17. Publication

Before external publication, run all gates and inspect generated manifest.
Upstream `napplet deploy` owns production signing, Blossom upload, and relay
publication; this repository must not add backend services or environment-variable
signing to do so. Record the published manifest kind, publisher/event identity
for signed manifests, `d` (named only), single `x` artifact hash, artifact
locations, `z`/`i` conventions, package versions, and verification evidence in
release notes.

Built-in inclusion and external publication are separate distribution paths but
must converge on the same single artifact and capability contract. Built-in
status grants no extra runtime API; local built-ins use explicit local/trusted
provenance without fabricated signed events.

## 18. Completion checklist

- [ ] Source located at `napplets/<dTag>/`.
- [ ] One narrow product purpose documented.
- [ ] Stable directory name, `dTag`, Vite `nappletType`, and built-in name agree.
- [ ] `package.json#napplet` metadata agrees with Vite options and generated sidecar.
- [ ] Only current `@napplet/sdk` public imports used.
- [ ] No direct signer, relay pool, storage, or ambient network access.
- [ ] `requires` (`R`) and `optional` (`O`) match direct domain calls exactly.
- [ ] Archetypes use `z` plus exact queryless `i` conventions and relevant params.
- [ ] Single `dist/index.html` produced and self-contained.
- [ ] `.nip5a-manifest.json` is NIP-5D shape with single `x`, non-empty content,
      `R`/`O`, and matching `z`/`i`; hash matches `dist/index.html`.
- [ ] Type check, build, conformance, repository unit, and browser tests pass
      (reporting known baseline browser failures separately).
- [ ] Shell smoke test completed with teardown and missing-domain cases.
- [ ] UX acceptance checklist in section 13 verified, including loading,
      empty/error actions, keyboard/focus, touch targets, and theme tokens.
- [ ] Release report records evidence and remaining gaps, referencing the
      [conformance register](../docs/CONFORMANCE-REGISTER.md) for open
      dependency/platform deviations and the documented conformance skip.

## Sources

- [Napplet getting started][napplet getting-started guide]
- [Core concepts](https://napplet.run/docs/guide/concepts.html)
- [NIP-5D explained](https://napplet.run/docs/guide/nip-5d.html)
- [`@napplet/sdk`](https://napplet.run/docs/packages/sdk.html)
- [`@napplet/vite-plugin`](https://napplet.run/docs/packages/vite-plugin.html)
- [`@napplet/cli`](https://napplet.run/docs/packages/cli.html)
- [`@napplet/conformance-cli`](https://napplet.run/docs/packages/conformance-cli.html)
- [NAP domain reference](https://napplet.run/docs/naps/)
- [NIP-5D status][NIP-5D status]
- [NAP specifications][NAP domain specifications]

[napplet getting-started guide]: https://napplet.run/docs/guide/getting-started.html
[NIP-5D status]: https://napplet.run/docs/spec.html
[NAP domain specifications]: https://github.com/napplet/naps

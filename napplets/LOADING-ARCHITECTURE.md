# Loading Built-In Napplets from a Monorepo

This document describes how this repository discovers, builds, packages, resolves,
and loads napplets that live inside the monorepo. It separates source layout from
runtime loading: the host never imports napplet source code. Built-in and
externally published napplets share the same single-artifact NIP-5D contract.

## Core model

```text
repository/
├── apps/
│   └── shell/                 # Shell application
└── napplets/
    ├── catalog/
    │   ├── src/
    │   └── dist/
    │       ├── index.html      # Single self-contained artifact
    │       └── .nip5a-manifest.json # Generated NIP-5D sidecar (not served)
    ├── item-detail/
    │   ├── src/
    │   └── dist/
    │       ├── index.html
    │       └── .nip5a-manifest.json
    └── item-editor/
        ├── src/
        └── dist/
            ├── index.html
            └── .nip5a-manifest.json
```

Each napplet is an independent application. For named manifests (`kind 35129`),
the folder name normally matches the stable deployment `d` tag and registry
name. The `d` value is opaque and case-sensitive; local built-ins are identified
at runtime by an opaque catalog id derived from their validated local manifest
template and kind/publisher-domain separation rules, never by synthesizing a
signed event or fabricating an address. NAP-INTENT catalog ids distinguish
publishers, kinds, and snapshots and are never interpreted as bare `d` tags.

The host consumes exactly one `dist/index.html`, not `src/` or extra side files.
A single-file HTML artifact lets the host fetch one byte string, inject its
runtime bridge, and assign the result to an iframe using `srcdoc`. The generated
`.nip5a-manifest.json` sidecar keeps its upstream compatibility filename but
contains current NIP-5D manifest data: kind, `d` (named only), single `x`
SHA-256 for `index.html`, non-empty plain-text content/description, optional
title, `R`/`O` domain declarations, and `z`/`i` contracts. It is an unsigned
template used for local validation, never served as runtime content and never
treated as a signed Nostr event.

## End-to-end flow

1. A route or intent selects a table entry, catalog id, or manifest reference.
2. The registry maps the built-in entry to its artifact URL, hash, and manifest
   template.
3. The host fetches the single `index.html` artifact.
4. The host verifies `sha256(bytes) === artifactHash` and validates the sidecar
   template against the package metadata before installing through the explicit
   local/trusted provenance path.
5. The host prepares the runtime boundary for declared `R`/`O` domains and
   mounts the verified HTML inside a sandboxed iframe.

```text
route / intent / launcher
    |
    v
catalog id or local registry entry
    |  artifact hash, template, metadata
    v
development or production registry (version 2)
    |
    v
single same-origin index.html artifact
    |
    v
hash verification + local manifest validation + domain wiring + sandboxing
    |
    v
iframe srcdoc
```

Source presence alone does not make a napplet loadable. A napplet becomes
loadable only after it produces one `dist/index.html` and a matching generated
sidecar that passes registry validation.

## 1. Catalog identities and conventions select behavior

Host routes and intents should resolve through verified catalog identity and
manifest contracts rather than hard-coding workspace paths or treating a bare
`d` tag as identity:

- An archetype role is advertised by `z` tags (for example `["z", "note"]`).
- An accepted intent is advertised by `i` tags whose second element is the
  exact queryless convention (for example `["i", "napplet:note/open"]`), with
  remaining elements as ordered advertised parameter names.
- A convention is eligible for dispatch only when its archetype segment matches
  a `z` on the same manifest. Legacy combined `["archetype", ...]` tags do not
  produce roles or contracts.
- Matching is exact equality over the convention; no prefix, wildcard, query
  parsing, or normalization.

An unknown requested role or convention should produce a visible configuration
or dispatch error. Silently choosing an unrelated napplet makes behavior
unpredictable.

## 2. Build every napplet independently

Each workspace builds its own application into `napplets/<name>/dist/`. A valid
built-in napplet must provide:

```text
napplets/<name>/dist/index.html
napplets/<name>/dist/.nip5a-manifest.json
```

JavaScript, CSS, and other runtime assets are inlined into `index.html` with
`artifactMode: "single-file"`. The Vite plugin generates the NIP-5D sidecar
(tags and content) and the single `x` hash for the final `index.html`. Built-in
metadata in `package.json#napplet` must agree with the generated sidecar:
description/title, `requires` (`R`), `optional` (`O`), and `archetypes`
(`z`/`i` with optional ordered params).

The shell build must run napplet builds before the host build. Otherwise host
packaging may succeed while shipping an empty registry or stale artifacts. The
build invariant is:

```text
napplet builds complete
    before
host bundle scans napplets/*/dist/index.html + .nip5a-manifest.json
```

`apps/shell/vite.napplets.ts` discovers only directories with both
`package.json#napplet` and `dist/index.html`. It rejects missing sidecars,
metadata drift, hash mismatch, and extra runtime files beyond `index.html`;
`.nip5a-manifest.json` is ignored only as the compatibility sidecar and is never
emitted or served as napplet runtime content.

## 3. Development discovery and serving

Development mode exposes two generated surfaces:

- registry: `<base>napplets.dev.json` (version 2);
- artifact route: `<base>napplets.dev/<dTag>/index.html`.

The development registry contains the same version-2 entry shape as production,
including `dTag`, `artifactHash`, description/title, `requires`/`optional`,
`archetypes` (`slug`, `convention`, `params`), `url`, and the NIP-5D manifest
`template`. Paths are base-prefixed so the host works under non-root base paths.

A development launcher normally:

1. Enumerates napplet workspaces.
2. Starts each napplet build in watch mode.
3. Generates the local registry from validated builds.
4. Starts the host development server.
5. Serves only `index.html` for `/napplets.dev/<dTag>/index.html`.

Middleware must normalize/contain-check paths, reject traversal, reject legacy
or sidecar paths, and return stale-artifact errors (HTTP 503 with
`X-Napplet-Stale`) when `src/` is newer than the built artifact. Missing or
incomplete builds return a direct build-oriented error such as:

```text
Napplet dist is older than src: item-detail. Rebuild stale Napplet artifacts before loading it.
```

The development registry is generated state and should not be committed.

## 4. Production packaging

Production cannot depend on workspace directories existing beside the deployed
host. The shell build emits only each verified single `index.html` and the
version-2 registry:

```text
host-dist/
├── index.html
├── napplets.json
└── napplets/
    ├── catalog/index.html
    ├── item-detail/index.html
    └── item-editor/index.html
```

The sidecar is not copied into production output. Registry entries carry the
single `artifactHash` plus the validated manifest `template` so startup can
verify freshly fetched bytes and install with local/trusted provenance without
reading a sidecar at runtime.

Development and production URLs are symmetric except for base path and registry
name:

```text
development: <base>napplets.dev/<dTag>/index.html
production:  <base>napplets/<dTag>/index.html
```

Production build rejects stale artifacts and emits `napplets.json` with
`version: 2`. Preview checks compare the packaged registry against the current
discovery output and refuse to preview drift.

## 5. Registry loading and validation

At startup, the shell fetches the version-2 registry with `cache: "no-store"`.
Production unavailable/invalid registries log a warning and produce no built-ins;
development startup throws when the development registry is unavailable. There
is no deterministic file fallback, because loading an unverified artifact path
would bypass registry metadata and hash validation.

Each entry is validated before installation:

1. Structural shape (`dTag`, non-empty `url`, `artifactHash`, `template`).
2. The unsigned manifest template parses as a valid NIP-5D named manifest
   (`kind 35129`), including single `x`, `d`, content, `R`/`O`, and `z`/`i`.
3. Template metadata matches the registry entry and package metadata.
4. The artifact is fetched from `entry.url` with `cache: "no-store"` and its
   SHA-256 must equal `entry.artifactHash` and the manifest `x` hash.
5. If an existing active/committed local-provenance record already matches the
   catalog id, hash, template, and metadata, it is reused or activated; otherwise
   the explicit local installer commits the new verified artifact.

Local provenance never synthesizes an all-zero signature or fake event id. It is
explicitly modeled as local/trusted provenance with an unsigned structural
template.

## 6. Artifact fetching and caching

The loader fetches artifact HTML rather than navigating an iframe directly:

```ts
const response = await fetch(url, { cache: "no-store" });
if (!response.ok) throw new Error("Built-in Napplet artifact unavailable");
const bytes = new Uint8Array(await response.arrayBuffer());
if (await sha256Hex(bytes) !== artifactHash) {
  throw new Error("Built-in Napplet artifact changed");
}
```

Fetching and verifying first lets the host:

- validate manifest metadata and artifact hash;
- install the verified bytes into the shared package store;
- inject protocol bootstrap code and domain wiring before napplet code runs;
- register artifact identity before boot;
- use `srcdoc` without granting iframe same-origin navigation privileges.

Production artifact identity keys include the catalog id and verified artifact
hash. Development bypasses in-memory caching so rebuilds appear immediately.
HTTP cache policy (`cache: "no-store"`) and application memoization are separate
concerns.

## 7. Capability declarations and grants

Capability declarations come from the validated NIP-5D manifest `R` (required)
and `O` (optional) tags, with package/sidecar agreement enforced at build time.
Declarations are routing hints, not grant material. Three pieces must align:

1. Napplet manifest/sidecar declares the domain.
2. Shell policy actually wires the domain into the injected namespace.
3. Host runtime/registered service handles domain messages.

Unknown bare `R`/`O` domains are accepted as declarations rather than rejected by
a parser allowlist. Shell policy checks the complete `R` set against wired
domains and can reject before code runs (or warn according to policy). Missing
optional `O` domains never block loading; absent domains are absent from the
injected namespace and napplets feature-detect them.

## 8. Register before boot

Iframe window and artifact identity should be registered before assigning
`srcdoc`. Napplet JavaScript can run immediately after assignment and may
announce readiness before later host bookkeeping finishes.

Typical registration data now carries host-owned identity names:

```ts
originRegistry.register(iframe.contentWindow, windowId, {
  catalogId: loaded.catalogId,
  artifactHash: loaded.artifactHash,
});
```

The Kehto boundary maps shell-owned `catalogId`/`artifactHash` explicitly to the
external library's legacy field names in dedicated adapter/identity code. Do not
leak `aggregateHash` through host-owned types or read identity claims from
napplet messages.

This ordering allows message routing and provenance checks to recognize the
first message emitted by the napplet.

If a launch carries an initial intent payload, buffer it before boot as well.
Otherwise the napplet can signal readiness before the payload exists, causing
lost initial navigation state. Use a mutable reference so a payload changed
during asynchronous fetch becomes the seeded value.

## 9. Transform and boot iframe

Final HTML is composed in controlled order:

1. Start from fetched, hash-verified artifact HTML.
2. Inject runtime namespace prelude for wired domains.
3. Install frame guards ahead of napplet application code.
4. Assign the transformed document to iframe `srcdoc`.

```ts
const prepared = injectRuntimePrelude(loaded.html, {
  domains: wiredDomains,
});

iframe.srcdoc = sealFrame(prepared);
```

The frame uses restrictive sandboxing:

```html
<iframe sandbox="allow-scripts"></iframe>
```

Omitting `allow-same-origin` gives `srcdoc` an opaque origin. The current shell
uses the NIP-5D `napplet.hello` MessagePort handoff with port-bound identity, a
first-element-in-`head` CSP with `connect-src 'none'`, no `window.nostr`, RTC
constructor removal, and embedding-document `frame-src 'none'` enforcement; see
[`docs/CONFORMANCE-REGISTER.md`](../docs/CONFORMANCE-REGISTER.md). Napplet code
must not depend on transport details.

Any prohibited ambient API must be sealed before napplet code executes. Appending
guards after application scripts is too late because parser execution order may
let the napplet capture references first.

Unmount cleanup unregisters window/session state, cancels pending intent
delivery, and ignores completion from stale asynchronous loads. A cancellation
flag prevents an artifact fetched for an old route from booting after replacement.

## 10. External overrides use the same mount path

Built-in and external napplets converge after verified identity resolution:

```text
built-in local registry entry --+
                               +-- verified artifact -- load -- mount
external signed NIP-5D event --+
```

Only artifact discovery differs:

- built-ins resolve through the local version-2 registry and explicit
  local/trusted manifest validation;
- external napplets resolve signed NIP-5D manifests of kinds `5129`, `15129`,
  and `35129` and fetch their single artifact by hash from signed `server`
  Blossom hints.

External resolution validates required manifest fields before producing a
descriptor:

- supported kind (`5129` snapshot, `15129` root, `35129` named);
- exactly one `d` only on `35129`, preserved unchanged;
- exactly one lowercase 64-hex `x` and matching fetched artifact bytes;
- non-empty plain-text content/description;
- valid signature and verified manifest event;
- artifact server hints that pass URL/scheme/size policy.

Artifact URL policy is explicit. Production accepts HTTPS; plaintext HTTP is
limited to localhost development only when policy enables it. Malformed optional
media/source metadata fails soft and never blocks loading or grants trust.

Once verified, both sources use the same capability wiring, registration, seal
injection, sandboxing, intent delivery, and cleanup code. One mount path prevents
built-ins from gaining accidental privileges unavailable to third-party napplets.

## 11. Common failure modes

### Source exists but host reports missing or stale artifact

Cause: `dist/index.html` or `.nip5a-manifest.json` absent, failed build, or
`src/` newer than `dist/`. Run the workspace build or start `pnpm dev`.

### Build rejects extra files or metadata drift

Cause: multi-file output, missing sidecar, stale pre-NIP-5D sidecar, or
`package.json#napplet` disagreeing with Vite options/generated `z`/`i`/`R`/`O`.
Rebuild with current plugin and reconcile metadata surfaces; release build does
not serve extra runtime files.

### Artifact exists but route says no napplet configured

Cause: no catalog entry/launcher mapped to the requested role/convention. Add a
valid `z`+`i` contract and registry entry; artifact scanning alone does not
decide route ownership.

### Napplet loads but APIs are absent

Cause: domain omitted from manifest `R`/`O` declarations, shell policy did not
wire it, or build plugin skipped manifest generation. Capability declarations
are not grants.

### Napplet declares API but calls remain unrouted

Cause: host declared/wired domain but registered no runtime/service handler.

### Manifest rejected

Cause: legacy aggregate/path/`requires`/combined-`archetype` manifest, invalid
or missing single `x`, missing/duplicate `d`, empty content, or forged
signature. Legacy manifests are rejected with migration errors and no dual-read
fallback.

### Development works but production does not

Likely causes: host built before napplets; stale artifacts; production registry
omitted an entry; absolute development URLs packaged; or packaged registry drift.

### Production works but rebuilds appear stale in development

Cause: in-memory caching enabled during development, browser cache not disabled,
or watch build has not rewritten `dist/index.html`.

### First protocol message is rejected

Cause: iframe window/session registration occurs after boot. Register before
assigning `srcdoc`.

## 12. Portability checklist

- Define napplet workspace root, such as `napplets/*`.
- Require stable folder name and `d` tag relationship for named manifests.
- Configure every workspace to emit one self-contained `dist/index.html` and
  generated NIP-5D sidecar.
- Prefer single-file artifact mode and reject extra runtime dist files.
- Keep package metadata, Vite options, and generated `R`/`O`/`z`/`i` sidecar
  synchronized.
- Use explicit local/trusted provenance for built-ins; never fake signed events.
- Build napplets before host packaging and reject stale builds.
- Generate version-2 development and production registries from validated builds.
- Serve/emit only the single `index.html`; never serve the sidecar.
- Normalize, contain-check, and contain all development file paths.
- Verify fetched artifact SHA-256 against registry/manifest `x` before install.
- Treat `R`/`O` declarations as hints and check them against wired domains.
- Resolve external manifests of all supported kinds by verified event identity.
- Use opaque catalog ids that distinguish publishers, kinds, and snapshots.
- Register iframe identity before application code starts.
- Buffer initial intent before readiness can fire.
- Inject bridge and guards before napplet scripts.
- Mount with restrictive iframe sandbox.
- Clean registry state on unmount.
- Disable in-memory artifact caching during development.
- Test missing build, stale artifact, metadata drift, hash mismatch, and
  first-message races.

## Design principle

Treat built-in napplets as packaged applications, not privileged source modules.
The monorepo makes development and bundling convenient; it does not erase the
runtime boundary. The same descriptor validation, artifact hash verification,
capability checks, registration order, sandbox, and message bridge govern every
napplet regardless of where its source was written.

# Formal-model trace fixtures — provenance and license

These files are copied verbatim from the independent Lean 4 formal model of the
Napplet protocol:

- Repository: https://github.com/nostrocket/Nostr-Applet-Protocol-Formal-Verification
- Pinned commit: `0ffc82f59adba7de8e7aaa94bcebad8d1be79628` (2026-12-17)
- Source directory: `lean/traces/`
- License: MPL-2.0 (see `tests/formal/LICENSE`, copied verbatim from the
  repository root `LICENSE`).

The model is an independent oracle and audit aid. It is not a normative
specification and is not a runtime or build dependency of this repository.

## Copied traces

- `relay-query-signed.in.ndjson` / `.out.ndjson`
- `nip5d.in.ndjson` / `.out.ndjson`
- `shell-check.in.ndjson` / `.out.ndjson`
- `identity-teardown.in.ndjson` / `.out.ndjson`
- `storage-quota.in.ndjson` / `.out.ndjson`
- `resource-redirect.in.ndjson` / `.out.ndjson`
- `outbox.in.ndjson` / `.out.ndjson`
- `link-denied.in.ndjson` / `.out.ndjson`
- `upload-refused.in.ndjson` / `.out.ndjson`
- `relay-ciphertext.in.ndjson` / `.out.ndjson`

The deterministic unit replay tests read these files from
`tests/formal/traces/` and exercise the real shell host/runtime path; they do
not require Lean, elan, or network access. Run them directly with
`pnpm test:formal` (also included in the normal `pnpm test` suite). The
optional pinned Lean workflow (`.github/workflows/formal-model.yml`) runs
manually and on a schedule, verifies the model itself from the same pinned
commit, and is not part of the pull-request or Pages deploy gates.

## Trace dispositions

Every formal trace has an explicit disposition in
[`docs/CONFORMANCE-REGISTER.md`](../../docs/CONFORMANCE-REGISTER.md), including
traces this shell intentionally does not replay.

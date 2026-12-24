# NOSTROCKET State napplet

Read-only static napplet for kind `31108` rocket state, showing NOSTROCKET by default with a discovery summary instead of a rocket dropdown. Kind `1409` requests matching the selected rocket are shown as pending when their IDs are absent from state merit lots. Holder and requester names come from NIP-01 kind `0` metadata through OUTBOX routing. Profile pictures load through required NAP-RESOURCE capability; missing or invalid images retain deterministic generated avatars. Merit distribution uses the same integer aggregation as the expandable holder ledger.

Discovered rockets are limited to the web of trust: the NOSTROCKET author and its NIP-02 kind `3` follows, plus the connected account and its follows. Membership in either list is enough. Rockets by other authors are hidden and counted in the discovery summary. The connected account's follow list is read through NAP-IDENTITY, the NOSTROCKET author's through NAP-OUTBOX, and each root's last confirmed list is cached under its own NAP-STORAGE key so cached inputs render immediately while live revalidation runs and an unreachable relay falls back only to that root's confirmed list instead of widening the gate.

Initial loading starts the hint-relay state read, kind `31108` census, and parallel trust reads immediately; NIP-66 discovery runs alongside them and its relays are adopted when available. A validated state event renders before kind `1409` pending requests finish; holder kind `0` metadata streams through `outbox.subscribe` and renders names as events arrive without waiting for EOSE, and each profile picture patches independently through `resource.bytes`. NIP-65-derived outbox read plans are capped to 16 relay origins per plan so broad author sets cannot fan out across hundreds of relays. Account changes are debounced and incremental: the visible state, profiles, avatars, pending requests, cached anchor follows, and known rockets are reused, only the new viewer's follows and untrusted-to-trusted discovery delta are fetched, and an untrusted selection moves to the next valid trusted rocket without blanking the view.

The napplet advertises the `napplet:rocket/open` convention (archetype `rocket`) so another napplet can open a specific rocket's ledger through NAP-INTENT. The dispatch payload is `{ coordinate: "31108:<author pubkey>:<identifier>" }`; the viewer follows the requested rocket even when discovery has not seen it yet.

The complete fetched reference event is checked in at `src/fixtures/nostrocket-state.json`. Event ID: `2aff6b8c5e9560dbe6cab403c0a3eea478ddfe06f1361dfb05fa582a0dddb207`. Tests use this fixture; production runtime never renders it as fallback data.

Protocol references:

- NAP-OUTBOX: https://github.com/napplet/naps/blob/master/naps/NAP-OUTBOX.md
- NIP-66: https://github.com/nostr-protocol/nips/blob/master/66.md
- Nostrocket kind 31108: https://github.com/nostrocket/NIPS/blob/main/31108.md
- Ruleset 334000: https://github.com/nostrocket/NIPS/blob/main/MSBR334000.md

Commands: `pnpm verify`, `pnpm test:conformance`.

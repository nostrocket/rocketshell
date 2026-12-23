# Built-in napplet UX acceptance audit

Verification record for the UX acceptance checklist in
[`AUTHORING-SPEC.md`](../napplets/AUTHORING-SPEC.md#13-theme-and-accessible-ui),
run against the built-in napplets changed for `docs/SHELL-UX-GOAL.md`
requirement 11.

Method: manual source/markup review of the rendered states in each napplet,
focused source-coupled UX regression tests (`src/ux.test.ts` in each changed
napplet), existing napplet unit tests, `pnpm -r --filter '@platform/*-napplet'
type-check`, and the manifest-enabled conformance gate (`pnpm
test:conformance`). Changes are presentation-only: no event kinds, tags,
manifest metadata, `R`/`O` declarations, NAP domains, wire envelopes, or
capability semantics changed.

## Checklist summary

| Napplet | Loading | Empty / error actions | No dead ends | Keyboard / focus | Shareable state | Touch targets | Theme tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `problem-composer` | Stable parent card with `aria-busy`; edit loading state with `aria-busy` + `role="status"` | Parent load failure shows Try again; compose/revise load errors show retry | Parent retry, reload editor, publish errors recover; child waits on resolved parent | Labeled fields, scripted buttons, visible focus ring, keyboard shortcuts with `preventDefault` | NAP-INTENT child/edit conventions carry `problemId` | Parent/reload/attachment/parent-row buttons raised to 44px | `--theme-*` tokens with fallbacks in both modes |
| `request-merits` | Rocket menu/trigger `aria-busy` with styled status line | Rocket query failure offers Try again; validation errors announced | Publish success has Request another; preview error shown; form resets cleanly | Menu keyboard arrows/Escape/outside close, focus restored, visible focus ring | NAP-INTENT merit-request payload fills problem; rocket selector is in-app | Type switch and retry button are 44px; primary controls 46px | Theme tokens applied to root and focused fields |
| `view-problem` | Delayed loading view with styled glyph and `aria-busy`; profile shimmers use GSAP and honor reduced motion | Setup shows inline error while keeping input; failed discussion/query copy points to Reload | Reload problem button recovers live/query failures; Change problem remains available | Semantic buttons, visible focus ring, keyboard comment posting | NAP-INTENT `napplet:note/open` target opens a problem | Topbar, reload, related, and comment controls at least 44px | Theme tokens with fallbacks; light/dark verified by existing theme tests |
| `create-rocket` | Stable `choice-state` boxes with `aria-busy` while references load | Explicit empty problem/repository copy with Try again; load errors show retry | Publish success offers Ignite another rocket and resets form; error line in review | Labeled fields, radio cards with keyboard focus ring, Enter-to-preview | No navigable page state; form draft stays local by design | Text button, choice rows, and primary controls at least 44px | Theme tokens applied; fallback palette available |
| `discover-rockets` | Styled boot state with pulse, `role="status"`, `aria-busy` | Empty state explains trust/relay context; Clear filter or Refresh action; error state has Try again | Filter empty state links back to clear/refresh | Tree toggles labeled, focus ring uses theme primary, search focus visible | Filter/collapse are transient UI state; no navigable page URL exists | Tree toggle and spacer 44x44 at all widths | Theme tokens plus fallbacks |
| `navigate-problem-tree` | Setup shows `aria-busy` and Loading button state while querying | Empty leaf state explains next step; filtered empty has Clear filters; load errors stay in setup | Live-subscription loss points to Reload; reload button present | Tree/list controls keyboard reachable, visible focus ring, reduced-motion guards | Root problem coordinate is the shareable entry; NAP-INTENT child composer | Log child, reload, filters, and clear-filters at least 44px | Theme tokens with fallback palette |
| `nostrocket-state` | Styled boot state with pulse, `role="status"`, `aria-busy` | No-rocket errors have Try again; pending-request failure has Try again; empty pending copy explicit | Pending retry reloads selected rocket; Refresh state remains | Native select, details/summary, keyboard-accessible refresh, visible theme focus | NAP-INTENT `napplet:rocket/open` selects a rocket; picker available | Refresh, select, summary rows meet 44px targets | Theme tokens with fallbacks |

`nip34-explorer` was reviewed and already met the bar; it is unchanged.

## Focused verification

- New tests: `napplets/{problem-composer,request-merits,view-problem,create-rocket,discover-rockets,navigate-problem-tree,nostrocket-state}/src/ux.test.ts`.
- Napplet suite run: 53 files, 326 tests passed across the seven changed apps.
- Type check: `pnpm -r --filter '@platform/*-napplet' type-check` passed.
- Artifacts rebuilt for every changed napplet; `pnpm test:conformance` passed
  for all eight packaged napplets (13 passed, 0 failed, 1 documented skip each),
  confirming generated sidecars and `x` artifact hashes match `dist/index.html`.

## Remaining gaps

- Interactive end-to-end flows against live relays and real shell signing are
  covered by existing shell/napplet integration paths rather than new browser
  tests for each built-in; the UX checks above are source/markup-verified and
  unit-tested where the app has a test suite.
- Deep-linkable state relies on NAP-INTENT payloads and root-coordinate entry
  rather than URL routing because sandboxed napplet frames have no shareable
  top-level URL contract.

import { describe, expect, it } from "vitest";
import { diffStateRefs, extractState, resolveDefaultBranch, selectLatestState } from "./state";
import { event, pk, commit, FIXED_NOW } from "../test/helpers";
import { KINDS } from "./kinds";

const ALICE = pk("alice");
const BOB = pk("bob");

function stateEvent(tags: string[][], overrides: Record<string, unknown> = {}) {
  return event({
    kind: KINDS.REPO_STATE,
    pubkey: ALICE,
    created_at: 1000,
    content: "",
    tags: [["d", "repo"], ...tags],
    ...overrides
  });
}

describe("repository state", () => {
  it("extracts refs, HEAD, default branch, and peeled tags", () => {
    const eventObj = stateEvent([
      ["refs/heads/main", commit("main"), commit("main-parent")],
      ["refs/heads/feature", commit("feature")],
      ["refs/tags/v1.0", commit("tagobj")],
      ["refs/tags/v1.0^{}", commit("tagtarget")],
      ["HEAD", "ref: refs/heads/feature"]
    ]);
    const extracted = extractState(eventObj, "repo");
    expect(extracted).toBeDefined();
    expect(extracted?.refs.map((r) => r.name)).toEqual([
      "refs/heads/main",
      "refs/heads/feature",
      "refs/tags/v1.0"
    ]);
    expect(extracted?.refs.find((r) => r.name === "refs/tags/v1.0")?.peeled).toBe(commit("tagtarget"));
    expect(extracted?.head?.branch).toBe("feature");
    expect(extracted?.defaultBranch?.name).toBe("refs/heads/feature");
    expect(extractState(eventObj, "other")).toBeUndefined();
  });

  it("resolves default branches with HEAD then main then master then first branch fallback", () => {
    const refs = [
      { name: "refs/heads/trunk", type: "branch" as const, commit: commit("a"), parents: [] },
      { name: "refs/heads/main", type: "branch" as const, commit: commit("b"), parents: [] }
    ];
    expect(resolveDefaultBranch(refs, { raw: "ref: refs/heads/trunk", branch: "trunk" })?.name).toBe("refs/heads/trunk");
    expect(resolveDefaultBranch(refs, { raw: commit("b"), commit: commit("b") })?.name).toBe("refs/heads/main");
    expect(resolveDefaultBranch(refs)?.name).toBe("refs/heads/main");
    expect(resolveDefaultBranch(refs.slice(0, 1))?.name).toBe("refs/heads/trunk");
  });

  it("selects the latest authorized state and warns about ignored newer states", () => {
    const older = stateEvent([["refs/heads/main", commit("main")]], { created_at: 1000, id: "1".repeat(64) });
    const newer = stateEvent([["refs/heads/main", commit("other")]], { created_at: 2000, pubkey: BOB, id: "2".repeat(64) });
    const selection = selectLatestState([older, newer], (pubkey, ts) => pubkey === ALICE && ts >= 500);
    expect(selection.selected?.event.id).toBe(older.id);
    expect(selection.ignored).toHaveLength(1);
    expect(selection.ignored[0]?.reason).toBe("non-maintainer");
    expect(selection.ignored[0]?.newerThanSelected).toBe(true);
    expect(selection.warnings.some((w) => w.code === "ignored-newer-state")).toBe(true);
  });

  it("ties on created_at by choosing the lower event id", () => {
    const low = stateEvent([["refs/heads/main", commit("main")]], { created_at: 1000, id: "a".repeat(64) });
    const high = stateEvent([["refs/heads/main", commit("other")]], { created_at: 1000, id: "b".repeat(64) });
    const selection = selectLatestState([high, low], () => true);
    expect(selection.selected?.event.id).toBe(low.id);
    expect(selection.previous?.event.id).toBe(high.id);
  });

  it("ignores state from a maintainer who had ended at state.created_at", () => {
    const beforeEnd = stateEvent([["refs/heads/main", commit("main")]], { created_at: 150 });
    const afterEnd = stateEvent([["refs/heads/main", commit("late")]], { created_at: 250, id: "3".repeat(64) });
    const selection = selectLatestState([beforeEnd, afterEnd], (pubkey, ts) => pubkey === ALICE && ts >= 100 && ts < 200);
    expect(selection.selected?.event.id).toBe(beforeEnd.id);
    expect(selection.ignored).toHaveLength(1);
    expect(selection.ignored[0]?.event.id).toBe(afterEnd.id);
    expect(selection.warnings.some((w) => w.code === "ignored-newer-state")).toBe(true);
  });

  it("warns when no authorized state is available", () => {
    const unauthorized = stateEvent([["refs/heads/main", commit("main")]], { pubkey: BOB });
    const empty = selectLatestState([], () => true);
    expect(empty.selected).toBeUndefined();
    expect(empty.warnings.some((w) => w.code === "missing-state")).toBe(true);
    const ignored = selectLatestState([unauthorized], () => false);
    expect(ignored.selected).toBeUndefined();
    expect(ignored.warnings.some((w) => w.code === "missing-state")).toBe(true);
    expect(ignored.warnings.some((w) => w.code === "ignored-state")).toBe(true);
  });

  it("filters out wrong identifier states", () => {
    const wrong = stateEvent([["refs/heads/main", commit("main")]], { tags: [["d", "other"], ["refs/heads/main", commit("main")]] });
    const selection = selectLatestState([wrong], () => true, { identifier: "repo" });
    expect(selection.selected).toBeUndefined();
    expect(selection.ignored[0]?.reason).toBe("wrong-identifier");
  });

  it("diffs refs with added/removed/unchanged/advanced/rewound/diverged statuses", () => {
    const prev = [
      { name: "refs/heads/main", type: "branch" as const, commit: "1".repeat(40), parents: ["0".repeat(40)] },
      { name: "refs/heads/feat", type: "branch" as const, commit: "2".repeat(40), parents: [] },
      { name: "refs/heads/old", type: "branch" as const, commit: "3".repeat(40), parents: [] },
      { name: "refs/heads/gone", type: "branch" as const, commit: "4".repeat(40), parents: [] }
    ];
    const next = [
      { name: "refs/heads/main", type: "branch" as const, commit: "5".repeat(40), parents: ["1".repeat(40)] },
      { name: "refs/heads/feat", type: "branch" as const, commit: "2".repeat(40), parents: [] },
      { name: "refs/heads/old", type: "branch" as const, commit: "6".repeat(40), parents: [] },
      { name: "refs/heads/new", type: "branch" as const, commit: "7".repeat(40), parents: [] }
    ];
    const changes = diffStateRefs(next, prev);
    const byName = new Map(changes.map((change) => [change.name, change.status]));
    expect(byName.get("refs/heads/main")).toBe("advanced");
    expect(byName.get("refs/heads/feat")).toBe("unchanged");
    expect(byName.get("refs/heads/old")).toBe("diverged");
    expect(byName.get("refs/heads/gone")).toBe("removed");
    expect(byName.get("refs/heads/new")).toBe("added");
    const rewound = diffStateRefs(
      [{ name: "refs/heads/main", type: "branch", commit: "1".repeat(40), parents: [] }],
      [{ name: "refs/heads/main", type: "branch", commit: "5".repeat(40), parents: ["1".repeat(40)] }]
    );
    expect(rewound[0]?.status).toBe("rewound");
  });
});

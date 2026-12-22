import { describe, expect, it } from "vitest";
import { resolveRepositoryGroup } from "./maintainer-model";
import { event, pk, FIXED_NOW } from "../test/helpers";
import { KINDS } from "./kinds";

const ALICE = pk("alice");
const BOB = pk("bob");
const CAROL = pk("carol");
const MOD = pk("mod");
const DAVE = pk("dave");

function repo(author: string, tags: string[][], overrides: Record<string, unknown> = {}) {
  return event({
    kind: KINDS.REPO,
    pubkey: author,
    created_at: 1000,
    content: "",
    tags: [["d", "repo"], ...tags],
    ...overrides
  });
}

describe("resolveRepositoryGroup", () => {
  it("treats a role-free repo with no maintainers tag as an implicit sole maintainer", () => {
    const group = resolveRepositoryGroup([repo(ALICE, [["name", "Demo"]])], { now: FIXED_NOW });
    expect(group.identifier).toBe("repo");
    expect(group.confirmedMaintainers).toEqual([ALICE]);
    expect(group.confirmedModerators).toEqual([]);
    expect(group.confirmedMembers).toEqual([ALICE]);
    expect(group.confirmedCoordinates).toEqual([`30617:${ALICE}:repo`]);
    expect(group.maintainers[0]?.primaryRole).toBe("sole");
    expect(group.maintainers[0]?.source).toBe("implicit");
    expect(group.legacyFallback).toBe(true);
    expect(group.fields.name).toBe("Demo");
    expect(group.maintainerAtTime(ALICE, 1000)).toBe(true);
    expect(group.maintainerAtTime(ALICE, 999)).toBe(false);
    expect(group.membersAtTime(ALICE, 1500)).toBe(true);
    expect(group.maintainerAtTime(MOD, 1500)).toBe(false);
  });

  it("uses legacy maintainers tags as role-free co-maintainer assignments and warns on bad entries", () => {
    const group = resolveRepositoryGroup(
      [repo(ALICE, [["maintainers", BOB, "not-hex"]])],
      { now: FIXED_NOW }
    );
    expect(group.confirmedMaintainers).toEqual([ALICE, BOB].sort());
    expect(group.maintainers.every((entry) => entry.primaryRole === "legacy")).toBe(true);
    expect(group.maintainerAtTime(BOB, 1000)).toBe(true);
    expect(group.maintainerAtTime(BOB, 999)).toBe(false);
    expect(group.warnings.some((w) => w.code === "invalid-role-record")).toBe(true);
  });

  it("confirms reciprocal role records and flags unreciprocated announcements", () => {
    const alice = repo(ALICE, [["M", ALICE], ["m", BOB], ["m", CAROL]]);
    const bob = repo(BOB, [["m", BOB], ["M", ALICE]], { id: "b".repeat(64) });
    const carol = repo(CAROL, [["m", CAROL], ["M", DAVE]], { id: "c".repeat(64) });
    const group = resolveRepositoryGroup([alice, bob, carol], { now: FIXED_NOW });
    expect(group.confirmedMaintainers).toEqual([ALICE, BOB].sort());
    expect(group.unconfirmedAnnouncements.map((e) => e.pubkey)).toEqual([CAROL]);
    expect(group.maintainers.find((entry) => entry.pubkey === ALICE)?.primaryRole).toBe("lead");
    expect(group.maintainers.find((entry) => entry.pubkey === BOB)?.primaryRole).toBe("co-maintainer");
    expect(group.maintainerAtTime(BOB, FIXED_NOW)).toBe(true);
    expect(group.maintainerAtTime(CAROL, FIXED_NOW)).toBe(false);
    expect(group.warnings.some((w) => w.code === "unconfirmed-announcement" && w.pubkey === CAROL)).toBe(true);
  });

  it("grants nothing for conflicting duplicate role tags", () => {
    const alice = repo(ALICE, [["M", ALICE], ["m", BOB], ["m", BOB]]);
    const bob = repo(BOB, [["m", BOB], ["M", ALICE]], { id: "b".repeat(64) });
    const group = resolveRepositoryGroup([alice, bob], { now: FIXED_NOW });
    expect(group.confirmedMaintainers).toEqual([ALICE]);
    expect(group.maintainerAtTime(BOB, FIXED_NOW)).toBe(false);
    expect(group.warnings.some((w) => w.code === "role-conflict")).toBe(true);
  });

  it("rejects self-defer role records and does not let them grant authority", () => {
    const alice = repo(ALICE, [["M", ALICE], ["m", BOB]]);
    const bob = repo(BOB, [["m", BOB, "100", "defer"], ["M", ALICE]], { id: "b".repeat(64) });
    const group = resolveRepositoryGroup([alice, bob], { now: FIXED_NOW });
    expect(group.confirmedMaintainers).toEqual([ALICE]);
    expect(group.maintainerAtTime(BOB, FIXED_NOW)).toBe(false);
    expect(group.warnings.some((w) => w.code === "self-defer-invalid")).toBe(true);
  });

  it("treats non-self defer records as historical-only and not current edges", () => {
    const alice = repo(ALICE, [["M", ALICE], ["m", BOB, "300", "defer"]]);
    const bob = repo(BOB, [["m", BOB], ["M", ALICE]], { id: "b".repeat(64) });
    const group = resolveRepositoryGroup([alice, bob], { now: FIXED_NOW });
    expect(group.confirmedMaintainers).toEqual([ALICE]);
    expect(group.maintainerAtTime(BOB, 400)).toBe(false);
  });

  it("enforces numeric role windows for past authorization", () => {
    const alice = repo(ALICE, [["M", ALICE], ["m", BOB, "100", "200"]]);
    const bob = repo(BOB, [["m", BOB, "100", "200"], ["M", ALICE]], { id: "b".repeat(64) });
    const group = resolveRepositoryGroup([alice, bob], { now: FIXED_NOW });
    expect(group.confirmedMaintainers).toEqual([ALICE, BOB].sort());
    expect(group.maintainerAtTime(BOB, 150)).toBe(true);
    expect(group.maintainerAtTime(BOB, 250)).toBe(false);
    expect(group.maintainerAtTime(BOB, 50)).toBe(false);
    const entry = group.maintainers.find((m) => m.pubkey === BOB);
    expect(entry?.activeNow).toBe(false);
    expect(entry?.windows.some((w) => w.start === 100 && w.end === 200)).toBe(true);
  });

  it("confirms moderators only with an active invite and self-naming o record", () => {
    const alice = repo(ALICE, [["M", ALICE], ["o", MOD], ["o", DAVE]]);
    const mod = repo(MOD, [["o", MOD, "100"]], { id: "d".repeat(64) });
    const dave = repo(DAVE, [["m", DAVE], ["M", ALICE]], { id: "e".repeat(64) });
    const group = resolveRepositoryGroup([alice, mod, dave], { now: FIXED_NOW });
    expect(group.confirmedModerators).toEqual([MOD]);
    expect(group.confirmedMaintainers).toEqual([ALICE]);
    expect(group.membersAtTime(MOD, 150)).toBe(true);
    expect(group.membersAtTime(MOD, 50)).toBe(false);
    expect(group.membersAtTime(DAVE, FIXED_NOW)).toBe(false);
    expect(group.warnings.some((w) => w.code === "moderator-pending" && w.pubkey === DAVE)).toBe(true);
  });

  it("merges announcement fields from the latest confirmed announcement with union hints", () => {
    const alice = repo(ALICE, [
      ["M", ALICE],
      ["m", BOB],
      ["name", "Old Name"],
      ["description", "old description"],
      ["web", "https://old.example"],
      ["clone", "https://a.example/repo.git"],
      ["relays", "wss://r1.example"],
      ["blossoms", "https://b1.example"],
      ["t", "old-tag"],
      ["u", `30617:${ALICE}:old | https://up.example/old`],
      ["private", "true"]
    ], { created_at: 1000 });
    const bob = repo(BOB, [
      ["m", BOB],
      ["M", ALICE],
      ["name", "New Name"],
      ["description", "new description"],
      ["web", "https://new.example"],
      ["clone", "https://b.example/repo.git"],
      ["relays", "wss://r2.example"],
      ["blossoms", "https://b2.example"],
      ["t", "new-tag"],
      ["u", `30617:${BOB}:new | https://up.example/new`]
    ], { created_at: 2000, id: "f".repeat(64) });
    const group = resolveRepositoryGroup([alice, bob], { now: FIXED_NOW });
    expect(group.confirmedMaintainers).toEqual([ALICE, BOB].sort());
    expect(group.fields.name).toBe("New Name");
    expect(group.fields.description).toBe("new description");
    expect(group.fields.web).toEqual(["https://new.example"]);
    expect(group.fields.hashtags).toEqual(["new-tag"]);
    expect(group.fields.upstreams.map((u) => u.coordinate?.raw)).toEqual([`30617:${BOB}:new`]);
    expect(group.fields.clone).toEqual(["https://a.example/repo.git", "https://b.example/repo.git"]);
    expect(group.fields.relays).toEqual(["wss://r1.example", "wss://r2.example"]);
    expect(group.fields.blossoms).toEqual(["https://b1.example", "https://b2.example"]);
    expect(group.fields.private).toBe(true);
    expect(group.latestAnnouncement?.pubkey).toBe(BOB);
  });

  it("warns when there is no terminal seed or a cycle without a seed", () => {
    const alice = repo(ALICE, [["m", ALICE], ["m", BOB]]);
    const bob = repo(BOB, [["m", BOB], ["m", ALICE]], { id: "b".repeat(64) });
    const group = resolveRepositoryGroup([alice, bob], { now: FIXED_NOW });
    expect(group.confirmedMaintainers).toEqual([]);
    expect(group.warnings.some((w) => w.code === "no-seed")).toBe(true);
    expect(group.warnings.some((w) => w.code === "cycle-no-seed")).toBe(true);
  });

  it("returns an empty group with warnings for missing announcements", () => {
    const group = resolveRepositoryGroup([], { identifier: "missing", now: FIXED_NOW });
    expect(group.confirmedMembers).toEqual([]);
    expect(group.maintainerAtTime(ALICE, FIXED_NOW)).toBe(false);
    expect(group.warnings.some((w) => w.code === "no-seed")).toBe(true);
  });
});

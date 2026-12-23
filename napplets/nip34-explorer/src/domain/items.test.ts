import { describe, expect, it } from "vitest";
import {
  applyDeletions,
  authorizeLabelEvents,
  buildThread,
  extractIssue,
  extractPatch,
  extractPr,
  extractPrUpdate,
  extractRepoItems,
  itemActivitySummary,
  itemStatus,
  latestCoverNote,
  prVersions,
  prUpdateApplication,
  isSafeLabel
} from "./items";
import { event, pk, commit, hexId } from "../test/helpers";
import { KINDS } from "./kinds";

const ALICE = pk("alice");
const BOB = pk("bob");
const MOD = pk("mod");
const COORD = `30617:${ALICE}:repo`;
const OTHER_COORD = `30617:${BOB}:other`;

describe("item extraction", () => {
  it("extracts issues with confirmed root coordinates and excludes mentions", () => {
    const issue = event({
      kind: KINDS.ISSUE,
      pubkey: BOB,
      created_at: 1200,
      tags: [
        ["a", COORD],
        ["a", OTHER_COORD, "", "mention"],
        ["subject", "Bug report"],
        ["t", "bug"],
        ["p", ALICE]
      ],
      content: "Something broke"
    });
    const extracted = extractIssue(issue);
    expect(extracted?.type).toBe("issue");
    expect(extracted?.repoCoordinates).toEqual([COORD]);
    expect(extracted?.subject).toBe("Bug report");
    expect(extracted?.labels).toEqual(["bug"]);
    expect(extracted?.recipients).toEqual([ALICE]);
    expect(extractIssue(event({ kind: KINDS.REPO, tags: [["d", "repo"]] }))).toBeUndefined();
  });

  it("extracts patches with mail subject, diff/body split, and chain labels", () => {
    const content = [
      "From: Bob <bob@example.com>",
      "Subject: [PATCH 0/2] Add feature",
      "",
      "Body text",
      "",
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new"
    ].join("\n");
    const patch = event({
      kind: KINDS.PATCH,
      pubkey: BOB,
      created_at: 1300,
      tags: [
        ["a", COORD],
        ["t", "root"],
        ["t", "enhancement"],
        ["commit", commit("head")]
      ],
      content
    });
    const extracted = extractPatch(patch);
    expect(extracted?.type).toBe("patch");
    expect(extracted?.subject).toBe("Add feature");
    expect(extracted?.emailSubject).toBe("[PATCH 0/2] Add feature");
    expect(extracted?.isCoverLetter).toBe(true);
    expect(extracted?.labels).toEqual(["enhancement"]);
    expect(extracted?.chainLabels).toEqual(["root"]);
    expect(extracted?.isRoot).toBe(true);
    expect(extracted?.commit).toBe(commit("head"));
    expect(extracted?.bodyText).toContain("Body text");
    expect(extracted?.bodyText).not.toContain("diff --git");
    expect(extracted?.diffText).toContain("diff --git a/src/a.ts b/src/a.ts");
  });

  it("extracts pull requests and updates with clone and tip metadata", () => {
    const prId = hexId("pr-event");
    const pr = event({
      id: prId,
      kind: KINDS.PR,
      pubkey: BOB,
      created_at: 1400,
      tags: [
        ["a", COORD],
        ["subject", "Add feature"],
        ["c", commit("tip1")],
        ["merge-base", commit("base1")],
        ["b", "main"],
        ["clone", "https://example.com/fork.git"],
        ["e", hexId("patch1")],
        ["t", "ready"]
      ],
      content: ""
    });
    const extracted = extractPr(pr);
    expect(extracted?.type).toBe("pr");
    expect(extracted?.subject).toBe("Add feature");
    expect(extracted?.tipCommit).toBe(commit("tip1"));
    expect(extracted?.mergeBase).toBe(commit("base1"));
    expect(extracted?.targetBranch).toBe("main");
    expect(extracted?.cloneUrls).toEqual(["https://example.com/fork.git"]);
    expect(extracted?.rootPatchIds).toEqual([hexId("patch1")]);

    const updateEvent = event({
      kind: KINDS.PR_UPDATE,
      pubkey: BOB,
      created_at: 1500,
      tags: [
        ["E", prId],
        ["c", commit("tip2")],
        ["clone", "ssh://git@example.com/fork2.git"],
        ["clone", "javascript:evil"]
      ],
      content: "Rebased"
    });
    const update = extractPrUpdate(updateEvent);
    expect(update?.rootPrId).toBe(prId);
    expect(update?.cloneUrls).toEqual(["ssh://git@example.com/fork2.git"]);
    const applied = prUpdateApplication(extracted!, [update!]);
    expect(applied.tipCommit).toBe(commit("tip2"));
    expect(applied.cloneUrls).toEqual([
      "https://example.com/fork.git",
      "ssh://git@example.com/fork2.git"
    ]);
    expect(applied.updates).toHaveLength(1);
  });

  it("filters repo items to confirmed coordinates and sorts newest first", () => {
    const issueA = event({ kind: KINDS.ISSUE, pubkey: BOB, created_at: 100, tags: [["a", COORD], ["subject", "A"]], content: "a" });
    const issueB = event({ kind: KINDS.ISSUE, pubkey: BOB, created_at: 200, tags: [["a", COORD], ["subject", "B"]], content: "b" });
    const unconfirmed = event({ kind: KINDS.ISSUE, pubkey: BOB, created_at: 300, tags: [["a", OTHER_COORD], ["subject", "C"]], content: "c" });
    const mention = event({ kind: KINDS.ISSUE, pubkey: BOB, created_at: 400, tags: [["a", COORD, "", "mention"], ["subject", "D"]], content: "d" });
    const result = extractRepoItems([issueA, issueB, unconfirmed, mention, { bad: true }], [COORD]);
    expect(result.issues.map((issue) => issue.subject)).toEqual(["B", "A"]);
    expect(result.ignored).toBe(3);
  });
});

describe("statuses and cover notes", () => {
  it("selects the latest authorized status with default open", () => {
    const issue = event({ kind: KINDS.ISSUE, pubkey: BOB, created_at: 100, tags: [["a", COORD]], content: "x" });
    const openEvent = event({ kind: KINDS.STATUS_OPEN, pubkey: ALICE, created_at: 200, tags: [["e", issue.id, "", "root"]], content: "" });
    const closedEvent = event({ kind: KINDS.STATUS_CLOSED, pubkey: ALICE, created_at: 300, tags: [["e", issue.id, "", "root"]], content: "" });
    const unauthorized = event({ kind: KINDS.STATUS_RESOLVED, pubkey: MOD, created_at: 400, tags: [["e", issue.id, "", "root"]], content: "" });
    const none = itemStatus(issue, [], () => true);
    expect(none.status).toBe("unspecified");
    expect(none.label).toBe("Open (default)");
    const result = itemStatus(issue, [openEvent, closedEvent, unauthorized], (raw) => raw.pubkey === ALICE);
    expect(result.status).toBe("closed");
    expect(result.label).toBe("Closed");
    expect(result.event?.id).toBe(closedEvent.id);
    expect(result.history).toHaveLength(2);
    expect(result.ignored).toBe(1);
  });

  it("selects the latest authorized cover note", () => {
    const rootId = hexId("root-item");
    const oldNote = event({ kind: KINDS.COVER_NOTE, pubkey: ALICE, created_at: 100, tags: [["e", rootId, "", "root"]], content: "old" });
    const newNote = event({ kind: KINDS.COVER_NOTE, pubkey: ALICE, created_at: 200, tags: [["e", rootId, "", "root"]], content: "new" });
    const badAuthor = event({ kind: KINDS.COVER_NOTE, pubkey: MOD, created_at: 300, tags: [["e", rootId, "", "root"]], content: "untrusted" });
    const result = latestCoverNote([oldNote, newNote, badAuthor], rootId, (raw) => raw.pubkey === ALICE);
    expect(result.content).toBe("new");
    expect(result.author).toBe(ALICE);
    expect(result.ignored).toBe(1);
    expect(latestCoverNote([], rootId, () => true).note).toBeUndefined();
  });
});

describe("deletions and threads", () => {
  it("applies same-author deletions only and honours timestamps", () => {
    const own = event({ kind: KINDS.ISSUE, pubkey: ALICE, created_at: 100, tags: [["a", COORD]], content: "own" });
    const other = event({ kind: KINDS.ISSUE, pubkey: BOB, created_at: 100, tags: [["a", COORD]], content: "other" });
    const repoEvent = event({ kind: KINDS.REPO, pubkey: ALICE, created_at: 100, tags: [["d", "repo"]], content: "" });
    const deleteOwn = event({ kind: KINDS.DELETION, pubkey: ALICE, created_at: 200, tags: [["e", own.id]], content: "" });
    const deleteOther = event({ kind: KINDS.DELETION, pubkey: ALICE, created_at: 200, tags: [["e", other.id]], content: "" });
    const deleteRepo = event({ kind: KINDS.DELETION, pubkey: ALICE, created_at: 200, tags: [["a", COORD]], content: "" });
    const tooEarly = event({ kind: KINDS.DELETION, pubkey: ALICE, created_at: 50, tags: [["e", own.id]], content: "" });
    const result = applyDeletions([own, other, repoEvent], [deleteOwn, deleteOther, deleteRepo, tooEarly]);
    expect(result.visible.map((e) => e.id)).toEqual([other.id]);
    expect(result.deletedIds.has(own.id)).toBe(true);
    expect(result.deletedCoordinates.has(COORD)).toBe(true);
    expect(result.notices.length).toBeGreaterThan(0);
  });

  it("builds nested NIP-22 and legacy threads with parent resolution and deletion placeholders", () => {
    const rootId = hexId("thread-root");
    const c1 = event({ kind: KINDS.COMMENT, pubkey: BOB, created_at: 100, tags: [["E", rootId], ["e", rootId]], content: "first" });
    const c2 = event({ kind: KINDS.COMMENT, pubkey: MOD, created_at: 200, tags: [["E", rootId], ["e", c1.id]], content: "reply" });
    const legacy = event({ kind: KINDS.LEGACY_REPLY, pubkey: ALICE, created_at: 300, tags: [["e", rootId, "", "root"], ["e", c1.id, "", "reply"]], content: "legacy" });
    const orphan = event({ kind: KINDS.COMMENT, pubkey: BOB, created_at: 400, tags: [["E", rootId], ["e", hexId("missing-parent")]], content: "orphan" });
    const extraneous = event({ kind: KINDS.COMMENT, pubkey: BOB, created_at: 500, tags: [["E", hexId("other-root")]], content: "nope" });
    const thread = buildThread(rootId, [c2, c1, legacy, orphan, extraneous], { deletedIds: new Set([c2.id]) });
    expect(thread.total).toBe(4);
    expect(thread.ignored).toBe(1);
    expect(thread.roots.map((node) => node.id)).toEqual([c1.id, orphan.id]);
    expect(thread.roots[0]?.children.map((node) => node.id)).toEqual([c2.id, legacy.id]);
    const deleted = thread.all.find((node) => node.id === c2.id);
    expect(deleted?.deleted).toBe(true);
    expect(deleted?.depth).toBe(1);
    expect(thread.roots[1]?.depth).toBe(0);
  });

  it("handles self-parent cycles and clamps thread size", () => {
    const rootId = hexId("cycle-root");
    const cycleId = hexId("cycle-comment");
    const cyclic = event({ id: cycleId, kind: KINDS.COMMENT, pubkey: BOB, created_at: 100, tags: [["E", rootId], ["e", cycleId]], content: "self" });
    const thread = buildThread(rootId, [cyclic]);
    expect(thread.roots).toHaveLength(1);
    expect(thread.warnings.length).toBeGreaterThan(0);

    const comments = Array.from({ length: 5 }, (_, index) => event({
      kind: KINDS.COMMENT,
      pubkey: BOB,
      created_at: 100 + index,
      tags: [["E", rootId], ["e", rootId]],
      content: "c" + index
    }));
    const clamped = buildThread(rootId, comments, { maxPerRoot: 2 });
    expect(clamped.total).toBe(5);
    expect(clamped.clamped).toBe(true);
    expect(clamped.roots).toHaveLength(2);
    expect(clamped.roots.map((node) => node.content)).toEqual(["c3", "c4"]);
  });

  it("authorizes label events and validates labels", () => {
    const labelEvent = event({ kind: KINDS.LABEL, pubkey: ALICE, created_at: 100, tags: [["t", "bug"], ["t", "help wanted"]], content: "" });
    const bad = event({ kind: KINDS.LABEL, pubkey: MOD, created_at: 100, tags: [["t", "nope"]], content: "" });
    const result = authorizeLabelEvents([labelEvent, bad, { nope: true }], (raw) => raw.pubkey === ALICE);
    expect(result.labels.map((label) => label.label)).toEqual(["bug", "help wanted"]);
    expect(result.ignored).toBe(2);
    expect(isSafeLabel("bug")).toBe(true);
    expect(isSafeLabel("bad\u0000label")).toBe(false);
    expect(isSafeLabel("")).toBe(false);
  });
});

describe("PR revision diffs and activity summaries", () => {
  const diffContent = (label: string): string => [
    "Description",
    "",
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1 +1 @@",
    `-old ${label}`,
    `+new ${label}`
  ].join("\n");

  it("extracts PR and update diff text and orders versions chronologically", () => {
    const prId = hexId("pr-history");
    const pr = extractPr(event({
      id: prId,
      kind: KINDS.PR,
      pubkey: BOB,
      created_at: 100,
      tags: [["a", COORD], ["subject", "History"], ["c", commit("tip-v1")]],
      content: diffContent("v1")
    }))!;
    expect(pr.diffText).toContain("diff --git a/src/a.ts b/src/a.ts");
    const later = extractPrUpdate(event({
      kind: KINDS.PR_UPDATE,
      pubkey: BOB,
      created_at: 300,
      tags: [["E", prId], ["c", commit("tip-v3")]],
      content: diffContent("v3")
    }))!;
    const earlier = extractPrUpdate(event({
      kind: KINDS.PR_UPDATE,
      pubkey: BOB,
      created_at: 200,
      tags: [["E", prId], ["c", commit("tip-v2")]],
      content: "No diff in this revision"
    }))!;
    expect(later.diffText).toContain("v3");
    expect(earlier.diffText).toBeUndefined();
    const applied = prUpdateApplication(pr, [later, earlier]);
    const versions = prVersions(applied);
    expect(versions.map((version) => version.label)).toEqual([
      "Version 1 (initial)",
      `Version 2 (update ${earlier.id.slice(0, 8)})`,
      `Version 3 (update ${later.id.slice(0, 8)})`
    ]);
    expect(versions.map((version) => version.createdAt)).toEqual([100, 200, 300]);
    expect(versions[0]!.tipCommit).toBe(commit("tip-v1"));
    expect(versions[2]!.tipCommit).toBe(commit("tip-v3"));
    expect(versions[2]!.diffText).toContain("v3");
    expect(versions[1]!.diffText).toBeUndefined();
  });

  it("summarizes comment counts and latest activity across statuses, covers, threads, and PR updates", () => {
    const issue = extractIssue(event({
      kind: KINDS.ISSUE,
      pubkey: BOB,
      created_at: 100,
      tags: [["a", COORD], ["subject", "Activity"]],
      content: "body"
    }))!;
    expect(itemActivitySummary(issue, undefined)).toEqual({ commentCount: 0, lastActivityAt: 100 });
    const comment = event({ kind: KINDS.COMMENT, pubkey: BOB, created_at: 700, tags: [["E", issue.id], ["e", issue.id]], content: "hi" });
    const thread = buildThread(issue.id, [comment]);
    const summary = itemActivitySummary(issue, {
      statuses: new Map([[issue.id, { status: "closed" as const, label: "Closed", updatedAt: 500, history: [event({ kind: KINDS.STATUS_OPEN, created_at: 450 })], ignored: 0 }]]),
      covers: new Map([[issue.id, { createdAt: 600, ignored: 0 }]]),
      threads: new Map([[issue.id, thread]])
    });
    expect(summary).toEqual({ commentCount: 1, lastActivityAt: 700 });
    const pr = extractPr(event({
      id: hexId("pr-activity"),
      kind: KINDS.PR,
      pubkey: BOB,
      created_at: 100,
      tags: [["a", COORD], ["subject", "PR"]],
      content: ""
    }))!;
    const update = extractPrUpdate(event({ kind: KINDS.PR_UPDATE, pubkey: BOB, created_at: 900, tags: [["E", pr.id]], content: "Rebased" }))!;
    expect(itemActivitySummary(prUpdateApplication(pr, [update]), undefined).lastActivityAt).toBe(900);
  });
});

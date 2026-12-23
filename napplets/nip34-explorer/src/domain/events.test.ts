import { describe, expect, it } from "vitest";
import { commit, event, pk } from "../test/helpers";
import {
  extractRepoAnnouncement,
  getEventD,
  getPatchBodyText,
  getPatchChainState,
  getPatchDiffText,
  getRepoBlossoms,
  getRepoCloneUrls,
  getRepoDescription,
  getRepoHashtags,
  getRepoIsPrivate,
  getRepoLegacyMaintainers,
  getRepoRelays,
  getRepoUpstreams,
  getRootRepositoryCoordinates,
  getStateHead,
  getStateRefs,
  getStatusRootId,
  selectLatestAddressable,
  selectLatestPerAuthor
} from "./events";

const alice = pk("alice");
const bob = pk("bob");

describe("event validation and replacement selection", () => {
  it("selects latest replaceable events with lower-id tiebreak", () => {
    const older = event({ id: "1".repeat(64), kind: 30617, pubkey: alice, created_at: 100, tags: [["d", "repo"]] });
    const newer = event({ id: "2".repeat(64), kind: 30617, pubkey: alice, created_at: 200, tags: [["d", "repo"]] });
    expect(selectLatestPerAuthor([older, newer])).toEqual([newer]);
    const tieHigh = event({ id: "f".repeat(64), kind: 30617, pubkey: alice, created_at: 200, tags: [["d", "repo"]] });
    expect(selectLatestPerAuthor([tieHigh, newer])).toEqual([newer]);
    expect(selectLatestAddressable([older, newer])).toEqual([newer]);
    const otherD = event({ id: "3".repeat(64), kind: 30617, pubkey: alice, created_at: 150, tags: [["d", "other"]] });
    expect(selectLatestAddressable([older, newer, otherD])).toHaveLength(2);
  });
});

describe("repository announcement extractors", () => {
  it("extracts metadata with URL validation and multi-value tags", () => {
    const repo = event({
      kind: 30617,
      pubkey: alice,
      created_at: 100,
      content: "content description",
      tags: [
        ["d", "my-repo"],
        ["name", "My Repo"],
        ["clone", "https://git.example/my-repo.git", "git@example.com:my-repo.git", "javascript:evil"],
        ["relays", "wss://relay.example", "http://bad.example", "ws://relay2.example"],
        ["blossoms", "https://blossom.example", "ftp://bad.example"],
        ["web", "https://web.example", "javascript:bad"],
        ["u", `30617:${bob}:upstream|https://git.example/up.git`],
        ["u", "bad-upstream"],
        ["t", "nostr", "git", "nostr"],
        ["maintainers", bob, "invalid-hex"]
      ]
    });
    const fields = extractRepoAnnouncement(repo)!;
    expect(fields.d).toBe("my-repo");
    expect(fields.name).toBe("My Repo");
    expect(fields.clone).toEqual(["https://git.example/my-repo.git", "git@example.com:my-repo.git"]);
    expect(getRepoRelays(repo)).toEqual(["wss://relay.example", "ws://relay2.example"]);
    expect(getRepoBlossoms(repo)).toEqual(["https://blossom.example"]);
    expect(fields.web).toEqual(["https://web.example"]);
    expect(getRepoUpstreams(repo)).toHaveLength(1);
    expect(getRepoUpstreams(repo)[0]!.coordinate?.raw).toBe(`30617:${bob}:upstream`);
    expect(getRepoHashtags(repo)).toEqual(["nostr", "git"]);
    expect(getRepoLegacyMaintainers(repo)).toEqual([bob]);
    expect(getEventD(repo)).toBe("my-repo");
  });

  it("falls back description to content and name to d, and detects privacy markers", () => {
    const repo = event({ kind: 30617, pubkey: alice, content: "fallback text", tags: [["d", "fallback"]] });
    const fields = extractRepoAnnouncement(repo)!;
    expect(fields.name).toBe("fallback");
    expect(fields.description).toBe("fallback text");
    expect(getRepoIsPrivate(repo)).toBe(false);
    const privateRepo = event({ kind: 30617, tags: [["d", "x"], ["private", "true"]] });
    expect(getRepoIsPrivate(privateRepo)).toBe(true);
    const buzzRepo = event({ kind: 30617, tags: [["d", "x"], ["buzz-channel", "abc"]] });
    expect(getRepoIsPrivate(buzzRepo)).toBe(true);
    const emptyRepo = event({ kind: 30617, tags: [["d", "x"]] });
    expect(getRepoCloneUrls(emptyRepo)).toEqual([]);
    const blob = "A".repeat(160);
    const blobRepo = event({ kind: 30617, pubkey: alice, content: blob, tags: [["d", "opaque"], ["name", "Opaque"], ["description", blob]] });
    expect(getRepoDescription(blobRepo)).toBe("");
    expect(extractRepoAnnouncement(blobRepo)!.description).toBe("");
    const mixedRepo = event({ kind: 30617, pubkey: alice, content: "readable fallback", tags: [["d", "opaque"], ["description", blob]] });
    expect(getRepoDescription(mixedRepo)).toBe("readable fallback");
  });
});

describe("root attribution and status roots", () => {
  it("excludes mention-marked repository coordinates", () => {
    const issue = event({
      kind: 1621,
      tags: [
        ["a", `30617:${alice}:repo`],
        ["a", `30617:${bob}:mentioned`, "wss://relay.example", "mention"],
        ["a", `30617:${alice}:legacy-mentioned`, "mention"],
        ["a", "30617:bad:coord"]
      ]
    });
    expect(getRootRepositoryCoordinates(issue)).toEqual([`30617:${alice}:repo`]);
  });

  it("finds status root ids from markers or the first e tag", () => {
    expect(getStatusRootId(event({ kind: 1631, tags: [["e", "a".repeat(64), "", "root"], ["e", "b".repeat(64), "", "reply"]] }))).toBe("a".repeat(64));
    expect(getStatusRootId(event({ kind: 1630, tags: [["e", "c".repeat(64)], ["e", "d".repeat(64), "", "root"]] }))).toBe("d".repeat(64));
    expect(getStatusRootId(event({ kind: 1630, tags: [] }))).toBeUndefined();
  });
});

describe("repository state refs and HEAD", () => {
  it("parses refs, parents, peeled tags, and HEAD", () => {
    const state = event({
      kind: 30618,
      tags: [
        ["d", "repo"],
        ["refs/heads/main", commit("main"), commit("p1"), commit("p2")],
        ["refs/heads/feature", commit("feat")],
        ["refs/tags/v1.0", commit("tagobj")],
        ["refs/tags/v1.0^{}", commit("tagpeeled")],
        ["refs/heads/bad", "not-a-commit"],
        ["refs/notes/x", commit("notes")],
        ["HEAD", "ref: refs/heads/main"]
      ]
    });
    const parsed = getStateRefs(state);
    expect(parsed.refs).toEqual([
      { name: "refs/heads/main", type: "branch", commit: commit("main"), parents: [commit("p1"), commit("p2")] },
      { name: "refs/heads/feature", type: "branch", commit: commit("feat"), parents: [] },
      { name: "refs/tags/v1.0", type: "tag", commit: commit("tagobj"), parents: [], peeled: commit("tagpeeled") }
    ]);
    expect(parsed.warnings.length).toBeGreaterThanOrEqual(2);
    expect(getStateHead(state)).toEqual({ raw: "ref: refs/heads/main", branch: "main" });
    expect(getStateHead(event({ kind: 30618, tags: [["HEAD", commit("head")]] }))).toEqual({ raw: commit("head"), commit: commit("head") });
    expect(getStateHead(event({ kind: 30618, tags: [] }))).toBeUndefined();
  });
});

describe("patch extraction", () => {
  const patchContent = [
    "From 1234 Mon Sep 17 00:00:00 2001",
    "From: Alice <alice@example.com>",
    "Date: Mon, 1 Jan 2026 00:00:00 +0000",
    "Subject: [PATCH 0/2] Cover letter subject",
    "",
    "Cover body",
    "---",
    "diff --git a/README.md b/README.md",
    "index 111..222 100644",
    "--- a/README.md",
    "+++ b/README.md",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    ""
  ].join("\n");

  it("extracts subject, body, diff, and chain metadata", () => {
    const patch = event({
      kind: 1617,
      content: patchContent,
      tags: [
        ["a", `30617:${alice}:repo`],
        ["t", "cover-letter"],
        ["t", "root"],
        ["t", "root-revision"],
        ["t", "legacy-label"],
        ["commit", commit("c1")],
        ["parent-commit", commit("c0")]
      ]
    });
    const subject = "Cover letter subject";
    const chain = getPatchChainState(patch, subject);
    expect(chain.isCoverLetter).toBe(true);
    expect(chain.isRoot).toBe(true);
    expect(chain.isRootRevision).toBe(true);
    expect(chain.labels).toEqual(["legacy-label"]);
    expect(chain.chainLabels).toEqual(["cover-letter", "root", "root-revision"]);
    expect(getPatchDiffText(patch.content)).toContain("diff --git a/README.md");
    expect(getPatchBodyText(patch.content)).toContain("Cover body");
    expect(getPatchBodyText(patch.content)).not.toContain("diff --git");
    expect(getPatchChainState(event({ kind: 1617, tags: [["t", "revision-root"]] }), "[PATCH 2/2] fix").isCoverLetter).toBe(false);
    expect(getPatchChainState(event({ kind: 1617, tags: [] }), "[PATCH 0/3] intro").isCoverLetter).toBe(true);
    expect(getPatchChainState(event({ kind: 1617, tags: [["t", "cover-letter"]] }), undefined).isCoverLetter).toBe(true);
  });
});

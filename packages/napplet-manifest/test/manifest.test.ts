import { describe, expect, it } from "vitest";
import { naddrEncode, npubEncode } from "nostr-tools/nip19";
import {
  ArtifactVerificationError,
  LegacyManifestError,
  ManifestSignatureError,
  ManifestStructureError,
  computeCatalogId,
  deriveRuntimeIdentity,
  parseManifestStructure,
  verifyLocalManifestTemplate,
  verifyManifestEvent,
  type IntentContract,
  type ManifestIntent,
  type NappletManifest,
  type SignedManifestEvent,
} from "../src/index.js";
import {
  ARTIFACT_BYTES,
  SECOND_PUBKEY,
  SECOND_SECRET_KEY,
  TEST_PUBKEY,
  artifactHashFor,
  namedManifestEvent,
  rawTemplate,
  rootManifestEvent,
  signManifest,
  snapshotManifestEvent,
} from "./fixtures.js";

const HEX_A = "a".repeat(64);
const HEX_B = "b".repeat(64);
const HEX_C = "c".repeat(64);
const HEX_D = "d".repeat(40);
const HEX_E = "e".repeat(64);

function expectCode(error: unknown, name: string, code: string): void {
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).name).toBe(name);
  expect((error as { code?: string }).code).toBe(code);
}

describe("NIP-5D manifest structure and verification", () => {
  it("parses a valid signed named manifest with metadata and intents", async () => {
    const hash = await artifactHashFor();
    const event = namedManifestEvent({
      d: "my-napplet",
      x: hash,
      content: "A feed viewer and editor hosted on Nostr",
      extraTags: [
        ["z", "profile"],
        ["i", "napplet:feed/edit", "filters", "relays"],
        ["i", "napplet:feed/open"],
        ["z", "feed"],
        ["R", "relay"],
        ["O", "theme"],
        ["R", "custom-declaration"],
        ["O", "another-domain"],
        ["icon", HEX_A, "image/png"],
        ["screenshot", "x " + HEX_B, "m image/png", "dim 1200x750", "size 184320", "alt The puzzle board"],
        ["preview", "x " + HEX_C, "m video/webm", "dim 960x600", "duration 8.5", "alt Building a bridge"],
        ["server", "https://blossom.example.com/"],
        ["title", "My Napplet"],
        ["source", "https://github.com/example/my-napplet"],
        ["source-commit", HEX_D],
        ["source-archive", "https://example.com/source.tar.gz", HEX_E, "application/gzip"],
        ["unknown", "kept-only-in-raw-tags"],
      ],
    });
    const verified = verifyManifestEvent(event);
    expect(verified.provenance).toEqual({ type: "remote", event });
    const manifest = verified.manifest;
    expect(manifest.kind).toBe(35129);
    if (manifest.kind !== 35129) throw new Error("expected named manifest");
    expect(manifest.dTag).toBe("my-napplet");
    expect(manifest.eventId).toBe(event.id);
    expect(manifest.pubkey).toBe(TEST_PUBKEY);
    expect(manifest.createdAt).toBe(event.created_at);
    expect(manifest.artifactHash).toBe(hash);
    expect(manifest.description).toBe("A feed viewer and editor hosted on Nostr");
    expect(manifest.title).toBe("My Napplet");
    expect(manifest.archetypes).toEqual(["profile", "feed"]);
    expect(manifest.intents).toEqual<ManifestIntent[]>([
      { convention: "napplet:feed/edit", archetype: "feed", action: "edit", params: ["filters", "relays"] },
      { convention: "napplet:feed/open", archetype: "feed", action: "open", params: [] },
    ]);
    expect(manifest.contracts).toEqual<IntentContract[]>([
      { convention: "napplet:feed/edit", params: ["filters", "relays"] },
      { convention: "napplet:feed/open", params: [] },
    ]);
    expect(manifest.requiredDomains).toEqual(["relay", "custom-declaration"]);
    expect(manifest.optionalDomains).toEqual(["theme", "another-domain"]);
    expect(manifest.servers).toEqual(["https://blossom.example.com"]);
    expect(manifest.metadata.icon).toEqual({ sha256: HEX_A, mimeType: "image/png" });
    expect(manifest.metadata.screenshots).toEqual([
      { sha256: HEX_B, mimeType: "image/png", dim: { width: 1200, height: 750 }, size: 184320, alt: "The puzzle board" },
    ]);
    expect(manifest.metadata.preview).toEqual({
      sha256: HEX_C,
      mimeType: "video/webm",
      dim: { width: 960, height: 600 },
      duration: 8.5,
      alt: "Building a bridge",
    });
    expect(manifest.metadata.source).toBe("https://github.com/example/my-napplet");
    expect(manifest.metadata.sourceCommit).toBe(HEX_D);
    expect(manifest.metadata.sourceArchive).toEqual({ url: "https://example.com/source.tar.gz", sha256: HEX_E, mimeType: "application/gzip" });
    expect(manifest.rawTags.some((tag) => tag[0] === "unknown")).toBe(true);
    expect(manifest.warnings).toEqual([]);
    expect("dTag" in manifest).toBe(true);
  });

  it("parses root and snapshot manifests without inventing a d tag", async () => {
    const hash = await artifactHashFor();
    const rootEvent = rootManifestEvent({ x: hash, extraTags: [["z", "feed"], ["i", "napplet:feed/open"]] });
    const root = verifyManifestEvent(rootEvent).manifest;
    expect(root.kind).toBe(15129);
    expect("dTag" in root).toBe(false);
    expect(root.archetypes).toEqual(["feed"]);
    expect(root.contracts).toEqual([{ convention: "napplet:feed/open", params: [] }]);

    const snapshotEvent = snapshotManifestEvent({
      x: hash,
      extraTags: [
        ["a", "35129:" + TEST_PUBKEY + ":parent-d"],
        ["A", "35129:" + SECOND_PUBKEY + ":RootD"],
      ],
    });
    const snapshot = verifyManifestEvent(snapshotEvent).manifest;
    expect(snapshot.kind).toBe(5129);
    expect("dTag" in snapshot).toBe(false);
    expect(snapshot.metadata.lineageParent).toBe("35129:" + TEST_PUBKEY + ":parent-d");
    expect(snapshot.metadata.lineageRoot).toBe("35129:" + SECOND_PUBKEY + ":RootD");
    expect(snapshot.warnings).toEqual([]);
  });

  it("accepts a root address without a trailing d segment and malformed lineage fails soft", async () => {
    const hash = await artifactHashFor();
    const simpleRoot = snapshotManifestEvent({
      x: hash,
      extraTags: [
        ["a", "15129:" + TEST_PUBKEY],
        ["A", "15129:" + TEST_PUBKEY + ":"],
      ],
    });
    const manifest = verifyManifestEvent(simpleRoot).manifest;
    expect(manifest.metadata.lineageParent).toBe("15129:" + TEST_PUBKEY);
    expect(manifest.metadata.lineageRoot).toBe("15129:" + TEST_PUBKEY + ":");

    const malformed = snapshotManifestEvent({
      x: hash,
      extraTags: [
        ["a", "not-an-address"],
        ["capture", "ignored"],
        ["A", "35129:" + TEST_PUBKEY + ":ok"],
      ],
    });
    const soft = verifyManifestEvent(malformed).manifest;
    expect(soft.metadata.lineageParent).toBeUndefined();
    expect(soft.metadata.lineageRoot).toBe("35129:" + TEST_PUBKEY + ":ok");
    expect(soft.warnings.length).toBeGreaterThan(0);

    const repeated = snapshotManifestEvent({
      x: hash,
      extraTags: [
        ["a", "35129:" + TEST_PUBKEY + ":one"],
        ["a", "35129:" + TEST_PUBKEY + ":two"],
      ],
    });
    const repeatedManifest = verifyManifestEvent(repeated).manifest;
    expect(repeatedManifest.metadata.lineageParent).toBeUndefined();
    expect(repeatedManifest.warnings.length).toBeGreaterThan(0);
  });

  it("treats JSON-looking content as plain text unless it is legacy aggregate JSON", async () => {
    const hash = await artifactHashFor();
    const content = "{\"note\":\"plain text description\"}";
    const manifest = verifyManifestEvent(namedManifestEvent({ d: "json-text", x: hash, content })).manifest;
    expect(manifest.description).toBe(content);
    expect(manifest.kind).toBe(35129);
  });

  it("preserves an opaque named d value exactly, including case and punctuation", async () => {
    const hash = await artifactHashFor();
    const d = "Case/Sensitive+d-Tag";
    const manifest = verifyManifestEvent(namedManifestEvent({ d, x: hash })).manifest;
    expect(manifest.kind).toBe(35129);
    if (manifest.kind === 35129) expect(manifest.dTag).toBe(d);
    expect(manifest.rawTags.find((tag) => tag[0] === "d")?.[1]).toBe(d);
  });

  it("derives eligible contracts only for matching z archetypes while keeping advertisements independent", async () => {
    const hash = await artifactHashFor();
    const manifest = verifyManifestEvent(
      namedManifestEvent({
        d: "independent-order",
        x: hash,
        extraTags: [
          ["i", "napplet:feed/open"],
          ["i", "napplet:profile/open", "pubkey"],
          ["z", "feed"],
          ["i", "napplet:feed/edit", "filters"],
          ["z", "feed"],
        ],
      }),
    ).manifest;
    expect(manifest.archetypes).toEqual(["feed"]);
    expect(manifest.intents).toEqual<ManifestIntent[]>([
      { convention: "napplet:feed/open", archetype: "feed", action: "open", params: [] },
      { convention: "napplet:profile/open", archetype: "profile", action: "open", params: ["pubkey"] },
      { convention: "napplet:feed/edit", archetype: "feed", action: "edit", params: ["filters"] },
    ]);
    expect(manifest.contracts).toEqual<IntentContract[]>([
      { convention: "napplet:feed/open", params: [] },
      { convention: "napplet:feed/edit", params: ["filters"] },
    ]);
    expect(manifest.warnings).toEqual([]);
  });

  it("allows orphan z and i advertisements without contracts", async () => {
    const hash = await artifactHashFor();
    const orphanI = verifyManifestEvent(
      namedManifestEvent({ d: "orphan-i", x: hash, extraTags: [["i", "napplet:feed/open"], ["z", "profile"]] }),
    ).manifest;
    expect(orphanI.intents.length).toBe(1);
    expect(orphanI.contracts).toEqual([]);
    expect(orphanI.warnings).toEqual([]);

    const orphanZ = verifyManifestEvent(namedManifestEvent({ d: "orphan-z", x: hash, extraTags: [["z", "feed"]] })).manifest;
    expect(orphanZ.archetypes).toEqual(["feed"]);
    expect(orphanZ.intents).toEqual([]);
    expect(orphanZ.contracts).toEqual([]);
  });

  it("rejects invalid signatures and forged manifests by default", async () => {
    const hash = await artifactHashFor();
    const event = namedManifestEvent({ d: "signed", x: hash });
    const tampered: SignedManifestEvent = { ...event, content: "Tampered content" };
    expect(() => verifyManifestEvent(tampered)).toThrow(ManifestSignatureError);
    try {
      verifyManifestEvent(tampered);
    } catch (error) {
      expectCode(error, "ManifestSignatureError", "invalid-signature");
    }
    const forged: SignedManifestEvent = { ...event, sig: "0".repeat(128) };
    expect(() => verifyManifestEvent(forged)).toThrow(ManifestSignatureError);
    const wrongPubkey: SignedManifestEvent = { ...event, pubkey: SECOND_PUBKEY };
    expect(() => verifyManifestEvent(wrongPubkey)).toThrow(ManifestSignatureError);
    expect(() => verifyManifestEvent(event, () => false)).toThrow(ManifestSignatureError);
    expect(() => verifyManifestEvent({ ...event, kind: 30078 }, () => true)).toThrow(ManifestStructureError);
  });

  it("rejects legacy aggregate, path, requires, and archetype manifests with migration errors", async () => {
    const hash = await artifactHashFor();
    const legacyCases: string[][][] = [
      [["d", "legacy"], ["x", hash], ["path", "/index.html", hash]],
      [["d", "legacy"], ["x", hash], ["requires", "identity"]],
      [["d", "legacy"], ["x", hash], ["archetype", "greeting", "napplet:greeting/open"]],
      [["d", "legacy"], ["x", hash, "aggregate"]],
      [["d", "legacy"], ["x", hash], ["path", "/index.html", hash], ["archetype", "greeting", "napplet:greeting/open"]],
    ];
    for (const tags of legacyCases) {
      const event = signManifest({ kind: 35129, tags });
      expect(() => verifyManifestEvent(event)).toThrow(LegacyManifestError);
      try {
        verifyManifestEvent(event);
      } catch (error) {
        expectCode(error, "LegacyManifestError", "legacy-manifest");
      }
    }
    const legacyContent = JSON.stringify({
      dTag: "legacy",
      aggregateHash: hash,
      entrypoint: "index.html",
      requires: ["identity"],
      archetypes: [{ slug: "greeting", convention: "napplet:greeting/open" }],
      artifacts: [{ path: "index.html", sha256: hash, mediaType: "text/html" }],
    });
    const contentLegacy = signManifest({ kind: 35129, content: legacyContent, tags: [["d", "legacy"], ["x", hash]] });
    expect(() => verifyManifestEvent(contentLegacy)).toThrow(LegacyManifestError);
    try {
      verifyManifestEvent(contentLegacy);
    } catch (error) {
      expectCode(error, "LegacyManifestError", "legacy-manifest");
    }
  });

  it("rejects unsupported kinds and invalid d tag cardinality", async () => {
    const hash = await artifactHashFor();
    for (const kind of [0, 1, 30078, 35128, 35130]) {
      const event = signManifest({ kind, tags: [["d", "wrong-kind"], ["x", hash]] });
      expect(() => verifyManifestEvent(event)).toThrow(ManifestStructureError);
      try {
        verifyManifestEvent(event);
      } catch (error) {
        expectCode(error, "ManifestStructureError", "invalid-kind");
      }
    }
    const badDTags: Array<{ kind: number; tags: string[][] }> = [
      { kind: 35129, tags: [["x", hash]] },
      { kind: 35129, tags: [["d", "one"], ["d", "two"], ["x", hash]] },
      { kind: 35129, tags: [["d", ""], ["x", hash]] },
      { kind: 35129, tags: [["d", "one", "extra"], ["x", hash]] },
      { kind: 35129, tags: [["d"], ["x", hash]] },
      { kind: 15129, tags: [["d", "root"], ["x", hash]] },
      { kind: 5129, tags: [["d", "snapshot"], ["x", hash]] },
    ];
    for (const item of badDTags) {
      const event = signManifest({ kind: item.kind, tags: item.tags });
      expect(() => verifyManifestEvent(event)).toThrow(ManifestStructureError);
      try {
        verifyManifestEvent(event);
      } catch (error) {
        expectCode(error, "ManifestStructureError", "invalid-d-tag");
      }
    }
  });

  it("rejects missing, duplicate, malformed, and wrong-case x tags", async () => {
    const hash = await artifactHashFor();
    const badX: string[][][] = [
      [["d", "x"],],
      [["d", "x"], ["x", hash], ["x", hash]],
      [["d", "x"], ["x", hash.toUpperCase()]],
      [["d", "x"], ["x", " " + hash]],
      [["d", "x"], ["x", hash + " "]],
      [["d", "x"], ["x", "f".repeat(63)]],
      [["d", "x"], ["x", "g".repeat(64)]],
      [["d", "x"], ["x", hash, "other"]],
      [["d", "x"], ["x"]],
      [["d", "x"], ["X", hash]],
    ];
    for (const tags of badX) {
      const event = signManifest({ kind: 35129, tags });
      expect(() => verifyManifestEvent(event)).toThrow(ManifestStructureError);
      try {
        verifyManifestEvent(event);
      } catch (error) {
        expectCode(error, "ManifestStructureError", "invalid-x-tag");
      }
    }
  });

  it("rejects empty content and malformed tag/event shapes", async () => {
    const hash = await artifactHashFor();
    for (const content of ["", "   ", "\n\t"]) {
      const event = signManifest({ kind: 35129, content, tags: [["d", "empty"], ["x", hash]] });
      expect(() => verifyManifestEvent(event)).toThrow(ManifestStructureError);
      try {
        verifyManifestEvent(event);
      } catch (error) {
        expectCode(error, "ManifestStructureError", "invalid-content");
      }
    }
    expect(() => parseManifestStructure(rawTemplate({ kind: 35129, tags: "not-array", content: "text" }))).toThrow(ManifestStructureError);
    expect(() => parseManifestStructure(rawTemplate({ kind: 35129, tags: [[1, "x"]], content: "text" }))).toThrow(ManifestStructureError);
    expect(() => parseManifestStructure(rawTemplate({ kind: 35129, tags: [], content: 42 }))).toThrow(ManifestStructureError);
    expect(() => verifyManifestEvent(rawTemplate({ id: "x", tags: [], content: "text" }) as unknown as SignedManifestEvent)).toThrow(ManifestStructureError);
  });

  it("rejects malformed R and O domain declarations while accepting unknown bare domains", async () => {
    const hash = await artifactHashFor();
    const badDomains: string[][] = [
      ["R"],
      ["R", ""],
      ["R", "NAP-RELAY"],
      ["R", "a:b"],
      ["R", "a.b"],
      ["R", "relay", "extra"],
      ["R", "relay hub"],
      ["O", "NAP-X"],
      ["O", "a:b"],
      ["O", "a.b"],
      ["O", "two words"],
      ["O", "x", "extra"],
    ];
    for (const tag of badDomains) {
      const event = namedManifestEvent({ d: "domain", x: hash, extraTags: [tag] });
      expect(() => verifyManifestEvent(event)).toThrow(ManifestStructureError);
      try {
        verifyManifestEvent(event);
      } catch (error) {
        expectCode(error, "ManifestStructureError", "invalid-domain");
      }
    }
    const unknown = verifyManifestEvent(
      namedManifestEvent({
        d: "domain-ok",
        x: hash,
        extraTags: [["R", "completely-unknown"], ["O", "other_unknown"], ["R", "nap-lowercase"]],
      }),
    ).manifest;
    expect(unknown.requiredDomains).toEqual(["completely-unknown", "nap-lowercase"]);
    expect(unknown.optionalDomains).toEqual(["other_unknown"]);
  });

  it("rejects lineage tags on root and named manifests", async () => {
    const hash = await artifactHashFor();
    for (const kind of [15129, 35129]) {
      for (const name of ["a", "A"]) {
        const tags: string[][] = [["x", hash], [name, "35129:" + TEST_PUBKEY + ":parent"]];
        if (kind === 35129) tags.unshift(["d", "lineage"]);
        const event = signManifest({ kind, tags });
        expect(() => verifyManifestEvent(event)).toThrow(ManifestStructureError);
        try {
          verifyManifestEvent(event);
        } catch (error) {
          expectCode(error, "ManifestStructureError", "invalid-lineage");
        }
      }
    }
  });

  it("fails soft on malformed optional presentation, source, server, and title metadata", async () => {
    const hash = await artifactHashFor();
    const event = namedManifestEvent({
      d: "soft-fail",
      x: hash,
      extraTags: [
        ["z", "feed"],
        ["i", "napplet:feed/open"],
        ["icon", "NOTHEX", "image/png"],
        ["icon", HEX_A, "image/jpeg"],
        ["screenshot", "m image/png"],
        ["screenshot", "x nothex"],
        ["screenshot", "x " + HEX_C, "x " + HEX_D],
        ["screenshot", "x " + HEX_C, "m image/svg+xml"],
        ["screenshot", "x " + HEX_C, "m image/png", "m image/webp", "dim 10x20", "unknown ignored"],
        ["preview", "x " + HEX_B, "m video/webm"],
        ["preview", "x " + HEX_C, "m video/webm"],
        ["source", "https://example.com/one"],
        ["source", "https://example.com/two"],
        ["source-commit", HEX_D],
        ["source-archive", "http://example.com/source.tar.gz", HEX_E, "application/gzip"],
        ["source-archive", "https://example.com/source.tar.gz", HEX_E.toUpperCase(), "application/gzip"],
        ["source-archive", "https://user:pass@example.com/source.tar.gz", HEX_E, "application/gzip"],
        ["source-archive", "https://example.com/source.tar.gz#frag", HEX_E, "application/gzip"],
        ["server", "https://user:pass@blossom.example.com"],
        ["server", "https://blossom.example.com/?query=1"],
        ["server", "https://blossom.example.com/#frag"],
        ["server", "https://blossom.example.com/path"],
        ["server", "ftp://blossom.example.com"],
        ["server", "http://blossom.example.com"],
        ["server", "http://localhost:9000"],
        ["title", "one"],
        ["title", "two"],
      ],
    });
    const manifest = verifyManifestEvent(event).manifest;
    expect(manifest.metadata.icon).toBeUndefined();
    expect(manifest.metadata.screenshots).toEqual([{ sha256: HEX_C, dim: { width: 10, height: 20 } }]);
    expect(manifest.metadata.preview).toBeUndefined();
    expect(manifest.metadata.source).toBeUndefined();
    expect(manifest.metadata.sourceCommit).toBeUndefined();
    expect(manifest.metadata.sourceArchive).toBeUndefined();
    expect(manifest.servers).toEqual([]);
    expect(manifest.title).toBeUndefined();
    expect(manifest.contracts).toEqual([{ convention: "napplet:feed/open", params: [] }]);
    expect(manifest.warnings.length).toBeGreaterThan(5);
  });

  it("fails soft on malformed source locations and source pins without blocking loading", async () => {
    const hash = await artifactHashFor();
    const badSources = ["file:///tmp/source", "./relative/repo", "C:/repo", "ftp://example.com/repo", "https://"];
    for (const source of badSources) {
      const manifest = verifyManifestEvent(
        namedManifestEvent({
          d: "source-soft",
          x: hash,
          extraTags: [
            ["source", source],
            ["source-commit", HEX_D],
          ],
        }),
      ).manifest;
      expect(manifest.metadata.source).toBeUndefined();
      expect(manifest.metadata.sourceCommit).toBeUndefined();
      expect(manifest.warnings.length).toBeGreaterThan(0);
    }
    const scp = verifyManifestEvent(
      namedManifestEvent({ d: "scp", x: hash, extraTags: [["source", "git@git.example.com:owner/napplet.git"], ["source-commit", HEX_D]] }),
    ).manifest;
    expect(scp.metadata.source).toBe("git@git.example.com:owner/napplet.git");
    expect(scp.metadata.sourceCommit).toBe(HEX_D);
    const naddr = naddrEncode({ kind: 30617, pubkey: TEST_PUBKEY, identifier: "repo" });
    const npub = npubEncode(TEST_PUBKEY);
    const validNostrSources = [
      "nostr://" + naddr,
      "nostr://" + npub + "/repo",
      "nostr://" + npub + "/relay.ngit.dev/repo",
      "nostr://" + npub + "/my%20repo",
      "nostr://danconwaydev.com/ws%3A%2F%2Flocalhost%3A7334/my-local-only-repo",
    ];
    for (const source of validNostrSources) {
      const nostr = verifyManifestEvent(
        namedManifestEvent({ d: "nostr", x: hash, extraTags: [["source", source], ["source-commit", HEX_D]] }),
      ).manifest;
      expect(nostr.metadata.source).toBe(source);
      expect(nostr.metadata.sourceCommit).toBe(HEX_D);
    }
    const invalidNostrSources = [
      "nostr://",
      "nostr://naddr1example",
      "nostr://" + naddrEncode({ kind: 1, pubkey: TEST_PUBKEY, identifier: "repo" }),
      "nostr://" + npub + "/repo with space",
      "nostr://" + npub + "/%ZZ",
      "nostr://" + npub + "//repo",
      "nostr://not-an-npub/repo",
    ];
    for (const source of invalidNostrSources) {
      const invalid = verifyManifestEvent(
        namedManifestEvent({ d: "nostr-invalid", x: hash, extraTags: [["source", source], ["source-commit", HEX_D]] }),
      ).manifest;
      expect(invalid.metadata.source).toBeUndefined();
      expect(invalid.metadata.sourceCommit).toBeUndefined();
      expect(invalid.warnings.length).toBeGreaterThan(0);
    }
    const badCommit = verifyManifestEvent(
      namedManifestEvent({ d: "commit", x: hash, extraTags: [["source", "https://example.com/repo.git"], ["source-commit", "ABC"]] }),
    ).manifest;
    expect(badCommit.metadata.sourceCommit).toBeUndefined();
    expect(badCommit.warnings.length).toBeGreaterThan(0);
  });

  it("fails soft on malformed z and i advertisements and rejects legacy archetype tags", async () => {
    const hash = await artifactHashFor();
    const event = namedManifestEvent({
      d: "bad-adverts",
      x: hash,
      extraTags: [
        ["z", ""],
        ["z", "bad slug"],
        ["z", "feed", "extra"],
        ["z", "feed"],
        ["i"],
        ["i", ""],
        ["i", "napplet:feed/open?x=1"],
        ["i", "napplet:feed/open#fragment"],
        ["i", "feed/open"],
        ["i", "napplet:feed"],
        ["i", "napplet:feed/open", ""],
        ["i", "napplet:feed/open", "bad param"],
        ["i", "napplet:feed/open", "bad\tparam"],
        ["i", "napplet:feed/open", "filters", "relays"],
      ],
    });
    const manifest = verifyManifestEvent(event).manifest;
    expect(manifest.archetypes).toEqual(["feed"]);
    expect(manifest.intents).toEqual<ManifestIntent[]>([
      { convention: "napplet:feed/open", archetype: "feed", action: "open", params: ["filters", "relays"] },
    ]);
    expect(manifest.contracts).toEqual<IntentContract[]>([
      { convention: "napplet:feed/open", params: ["filters", "relays"] },
    ]);
    expect(manifest.warnings.length).toBeGreaterThan(5);
    expect(() =>
      verifyManifestEvent(namedManifestEvent({ d: "legacy-archetype", x: hash, extraTags: [["z", "feed"], ["archetype", "feed", "napplet:feed/open"]] })),
    ).toThrow(LegacyManifestError);
  });

  it("validates local templates without fabricating signed events or identity", async () => {
    const hash = await artifactHashFor();
    const template = { kind: 35129, tags: [["d", "local-app"], ["x", hash], ["z", "feed"]], content: "Local built-in napplet" };
    const verified = verifyLocalManifestTemplate(template);
    expect(verified.provenance).toEqual({ type: "local", template });
    expect(verified.manifest.kind).toBe(35129);
    expect("eventId" in verified.manifest).toBe(false);
    expect("pubkey" in verified.manifest).toBe(false);
    expect(verified.manifest.warnings).toEqual([]);

    const fakeSigned = {
      kind: 35129,
      tags: [["d", "local-app"], ["x", hash]],
      content: "Local built-in napplet",
      id: "f".repeat(64),
      pubkey: TEST_PUBKEY,
      sig: "0".repeat(128),
    };
    const local = verifyLocalManifestTemplate(fakeSigned as never);
    expect(local.provenance.type).toBe("local");
    expect("eventId" in local.manifest).toBe(false);
    expect("pubkey" in local.manifest).toBe(false);
    expect(JSON.stringify(local.provenance)).not.toContain("f".repeat(64));
    expect(() => verifyLocalManifestTemplate(rawTemplate({ kind: 30078, tags: [], content: "x" }) as never)).toThrow(ManifestStructureError);
  });

  it("derives identity from verified manifest and bytes and refuses tampered bytes", async () => {
    const hash = await artifactHashFor();
    const verified = verifyManifestEvent(namedManifestEvent({ d: "identity-app", x: hash }));
    const identity = await deriveRuntimeIdentity(verified, ARTIFACT_BYTES);
    expect(identity).toEqual({
      kind: 35129,
      artifactHash: hash,
      dTag: "identity-app",
      pubkey: TEST_PUBKEY,
      eventId: verified.manifest.eventId,
    });
    const tampered = new Uint8Array(ARTIFACT_BYTES);
    tampered[0] = (tampered[0] ?? 0) ^ 1;
    await expect(deriveRuntimeIdentity(verified, tampered)).rejects.toBeInstanceOf(ArtifactVerificationError);
    const catalog = await computeCatalogId(verified);
    expect(catalog).toMatch(/^cat_[a-f0-9]{64}$/);
    expect(catalog).not.toBe("identity-app");
  });
});

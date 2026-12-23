import { describe, expect, it } from "vitest";
import {
  decodeNaddr,
  displayRepoName,
  encodeRepoNaddr,
  formatRepoCoordinate,
  naddrFromCoordinate,
  isAllowedLinkUrl,
  isOpaqueBlob,
  isOpaqueIdentifier,
  normalizeRelayUrls,
  parseRepoCoordinate,
  publicRelayHint,
  publicRelayHints,
  relativeTime,
  shortCommit,
  shortIdentifier,
  shortPubkey,
  validateCloneUrl,
  validateLinkUrl,
  validateRelayUrl
} from "./format";
import { encodeNaddr, encodeNpub, pk } from "../test/helpers";

describe("format helpers", () => {
  it("shortens pubkeys and commits deterministically", () => {
    const pubkey = "a".repeat(64);
    expect(shortPubkey(pubkey)).toBe("aaaaaaaa…aaaaaaaa");
    expect(shortCommit("b".repeat(40))).toBe("bbbbbbbb");
    expect(shortCommit("bbbbbbbb", 8)).toBe("bbbbbbbb");
    expect(relativeTime(1000, 1060)).toBe("1m ago");
    expect(relativeTime(1000, 1000)).toBe("just now");
    expect(relativeTime(1000, 900)).toBe("in 1m");
    expect(relativeTime(1000, 980)).toBe("in a moment");
    expect(relativeTime(1000, 1000 + 3600 * 5)).toBe("5h ago");
  });

  it("validates link, clone, and relay URLs", () => {
    expect(validateLinkUrl("https://example.com/path")).toBe("https://example.com/path");
    expect(isAllowedLinkUrl("http://example.com")).toBe(true);
    expect(validateLinkUrl("javascript:alert(1)")).toBeUndefined();
    expect(validateLinkUrl("data:text/html,hi")).toBeUndefined();
    expect(validateLinkUrl("wss://relay.example")).toBeUndefined();
    expect(validateCloneUrl("git@github.com:org/repo.git")).toBe("git@github.com:org/repo.git");
    expect(validateCloneUrl("ssh://git@example.com/repo.git")).toBe("ssh://git@example.com/repo.git");
    expect(validateCloneUrl("git://example.com/repo.git")).toBe("git://example.com/repo.git");
    expect(validateCloneUrl("nostr://npub1abc/repo")).toBe("nostr://npub1abc/repo");
    expect(validateCloneUrl("https://example.com/repo.git")).toBe("https://example.com/repo.git");
    expect(validateCloneUrl("file:///etc/passwd")).toBeUndefined();
    expect(validateCloneUrl("javascript:alert(1)")).toBeUndefined();
    expect(validateCloneUrl("@github.com:repo")).toBeUndefined();
    expect(validateRelayUrl("wss://relay.example")).toBe("wss://relay.example");
    expect(validateRelayUrl("ws://relay.example/path")).toBe("ws://relay.example/path");
    expect(validateRelayUrl("https://relay.example")).toBeUndefined();
    expect(normalizeRelayUrls(["wss://a.example", "http://bad", "wss://a.example", "ws://b.example"], 10)).toEqual(["wss://a.example", "ws://b.example"]);
  });

  it("filters relay hints for the strict public wss policy", () => {
    expect(publicRelayHint("wss://relay.example")).toBe("wss://relay.example");
    expect(publicRelayHint("ws://relay.example")).toBeUndefined();
    expect(publicRelayHint("wss://localhost/relay")).toBeUndefined();
    expect(publicRelayHint("wss://192.168.178.91:8080/ws")).toBeUndefined();
    expect(publicRelayHint("wss://10.0.0.4")).toBeUndefined();
    expect(publicRelayHint("wss://relay.example/path#frag")).toBeUndefined();
    expect(publicRelayHint("wss://user:pass@relay.example")).toBeUndefined();
    expect(publicRelayHint("https://relay.example")).toBeUndefined();
    expect(publicRelayHints(["ws://a.example", "wss://ok.example", "wss://ok.example", "wss://LAN.local", "wss://ok2.example"], 2)).toEqual(["wss://ok.example", "wss://ok2.example"]);
  });

  it("separates opaque blobs and identifiers from human-readable repository names", () => {
    expect(isOpaqueBlob("A".repeat(160))).toBe(true);
    expect(isOpaqueBlob("A readable description with spaces and a reasonably long sentence that keeps going for a while so it exceeds the threshold length easily.")).toBe(false);
    expect(isOpaqueBlob("shortblob")).toBe(false);
    expect(isOpaqueIdentifier("a".repeat(64))).toBe(true);
    expect(isOpaqueIdentifier("my-repo")).toBe(false);
    expect(displayRepoName("My Repo", "my-repo")).toBe("My Repo");
    expect(displayRepoName("a".repeat(64), "a".repeat(64))).toBe("Unnamed repository");
    expect(displayRepoName("repo", "a".repeat(64))).toBe("repo");
    expect(displayRepoName("a".repeat(64), "readable-id")).toBe("readable-id");
    expect(displayRepoName("readable-id", "readable-id")).toBe("readable-id");
    expect(shortIdentifier("a".repeat(64))).toBe(`${"a".repeat(22)}…${"a".repeat(6)}`);
    expect(shortIdentifier("short")).toBe("short");
  });

  it("parses repository coordinates defensively", () => {
    const pubkey = pk("alice");
    const parsed = parseRepoCoordinate(`30617:${pubkey}:my-repo`);
    expect(parsed).toEqual({ kind: 30617, pubkey, identifier: "my-repo", raw: formatRepoCoordinate(pubkey, "my-repo") });
    expect(parseRepoCoordinate(`30618:${pubkey}:my-repo`)).toBeNull();
    expect(parseRepoCoordinate(`30617:${pubkey}:`)).toBeNull();
    expect(parseRepoCoordinate(`30617:not-hex:repo`)).toBeNull();
    expect(parseRepoCoordinate("garbage")).toBeNull();
    expect(parseRepoCoordinate(`30617:${pubkey}:repo:with:colons`)?.identifier).toBe("repo:with:colons");
  });

  it("decodes valid naddr values and rejects invalid or wrong-kind addresses", () => {
    const pubkey = pk("alice");
    const naddr = encodeNaddr({ kind: 30617, pubkey, identifier: "my-repo", relays: ["wss://relay.example"] });
    const decoded = decodeNaddr(naddr);
    expect(decoded).toMatchObject({ ok: true, kind: 30617, pubkey, identifier: "my-repo", relays: ["wss://relay.example"], coordinate: `30617:${pubkey}:my-repo` });
    expect(decodeNaddr("npub1invalid")).toMatchObject({ ok: false });
    expect(decodeNaddr(encodeNpub(pubkey))).toMatchObject({ ok: false, code: "hrp" });
    expect(decodeNaddr("naddr1invalid")).toMatchObject({ ok: false });
    expect(decodeNaddr(encodeNaddr({ kind: 1, pubkey, identifier: "x" }))).toMatchObject({ ok: false, code: "wrong-kind" });
    expect(decodeNaddr(encodeNaddr({ kind: 30617, pubkey, identifier: undefined }))).toMatchObject({ ok: false, code: "missing-field" });
    const badChecksum = `${naddr.slice(0, -1)}${naddr.endsWith("q") ? "p" : "q"}`;
    expect(decodeNaddr(badChecksum)).toMatchObject({ ok: false, code: "format" });
    expect(decodeNaddr(naddr.toUpperCase().slice(0, 10) + naddr.slice(10).toLowerCase())).toMatchObject({ ok: false });
  });

  it("encodes repository coordinates as naddr values without relay hints", () => {
    const pubkey = pk("alice");
    const naddr = encodeRepoNaddr(pubkey, "my-repo");
    expect(naddr).toBeTruthy();
    expect(naddr!.startsWith("naddr1")).toBe(true);
    expect(decodeNaddr(naddr)).toEqual({
      ok: true,
      kind: 30617,
      pubkey,
      identifier: "my-repo",
      relays: [],
      coordinate: `30617:${pubkey}:my-repo`
    });
    expect(naddrFromCoordinate(`30617:${pubkey}:my-repo`)).toBe(naddr);
    expect(encodeRepoNaddr("not-hex", "repo")).toBeUndefined();
    expect(encodeRepoNaddr(pubkey, "")).toBeUndefined();
    expect(encodeRepoNaddr(pubkey, " bad ")).toBeUndefined();
    expect(encodeRepoNaddr(pubkey, "bad\u0000id")).toBeUndefined();
    expect(naddrFromCoordinate("30617:bad:repo")).toBeUndefined();
  });
});

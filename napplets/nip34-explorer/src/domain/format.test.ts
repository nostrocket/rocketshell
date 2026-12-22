import { describe, expect, it } from "vitest";
import {
  decodeNaddr,
  formatRepoCoordinate,
  isAllowedLinkUrl,
  normalizeRelayUrls,
  parseRepoCoordinate,
  relativeTime,
  shortCommit,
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
});

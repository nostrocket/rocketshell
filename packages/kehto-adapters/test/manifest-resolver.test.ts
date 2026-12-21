import { describe, expect, it } from "vitest";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { nip19 } from "nostr-tools";
import { parseNappletCoordinate } from "../src/index.js";

describe("Napplet manifest coordinates", () => {
  const naddr = "naddr1qqxxwmm0vskk6mmjde5kueczyqnxs90qeyssm73jf3kt5dtnk997ujw6ggy6j3t0jjzw2yrv6sy22qcyqqqgjwg7c0wh8";
  const expected = {
    kind: 35129,
    pubkey: "266815e0c9210dfa324c6cba3573b14bee49da4209a9456f9484e5106cd408a5",
    identifier: "good-morning"
  };

  it("parses named NIP-5D coordinates", () => {
    expect(parseNappletCoordinate("35129:266815E0C9210DFA324C6CBA3573B14BEE49DA4209A9456F9484E5106CD408A5:good-morning")).toEqual(expected);
  });

  it("preserves opaque named identifiers exactly", () => {
    const pubkey = "1".repeat(64);
    expect(parseNappletCoordinate("35129:" + pubkey + ":Case-Sensitive ")).toEqual({
      kind: 35129, pubkey, identifier: "Case-Sensitive "
    });
  });

  it("parses root coordinates and naddr pointers", () => {
    const pubkey = "2".repeat(64);
    expect(parseNappletCoordinate("15129:" + pubkey)).toEqual({ kind: 15129, pubkey });
    expect(parseNappletCoordinate("15129:" + pubkey + ":")).toEqual({ kind: 15129, pubkey });
    expect(parseNappletCoordinate(nip19.naddrEncode({ kind: 15129, pubkey, identifier: "" }))).toEqual({ kind: 15129, pubkey });
  });

  it("parses snapshot nevent and raw event id references", () => {
    const id = "3".repeat(64);
    expect(parseNappletCoordinate(id)).toEqual({ kind: 5129, id });
    expect(parseNappletCoordinate(nip19.neventEncode({ id, kind: 5129 }))).toEqual({ kind: 5129, id });
  });

  it("parses bare and NIP-21-prefixed naddr pointers", () => {
    expect(parseNappletCoordinate(naddr)).toEqual(expected);
    expect(parseNappletCoordinate(`nostr:${naddr}`)).toEqual(expected);
  });

  it("rejects malformed and unsupported coordinates", () => {
    expect(() => parseNappletCoordinate("good-morning")).toThrow("naddr or kind:pubkey:identifier");
    expect(() => parseNappletCoordinate(`35128:${"1".repeat(64)}:good-morning`)).toThrow("Unsupported napplet manifest kind: 35128");
    expect(() => parseNappletCoordinate(`35129:${"1".repeat(64)}`)).toThrow("Named napplet identifier is required");
    expect(() => parseNappletCoordinate(`15129:${"1".repeat(64)}:named`)).toThrow("Root napplet coordinate must not include an identifier");
    expect(() => parseNappletCoordinate(`5129:${"1".repeat(64)}`)).toThrow("Snapshot manifests must be referenced by nevent or event id");
  });
});

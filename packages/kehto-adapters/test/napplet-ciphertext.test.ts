import { describe, expect, it } from "vitest";
import { ciphertextRefusalForNappletMessage, looksLikeNappletCiphertext } from "../src/index.js";

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return Buffer.from(binary, "binary").toString("base64");
}

describe("NIP-5D napplet ciphertext heuristic", () => {
  it("recognises well-formed NIP-04 and NIP-44 v2 payloads", () => {
    expect(looksLikeNappletCiphertext("Zm9v?iv=YmFy")).toBe(true);
    expect(looksLikeNappletCiphertext("aGVsbG8=?iv=AAAA")).toBe(true);
    const nip44Min = new Uint8Array(99);
    nip44Min[0] = 0x02;
    expect(looksLikeNappletCiphertext(base64(nip44Min))).toBe(true);
    const nip44Max = new Uint8Array(65603);
    nip44Max[0] = 0x02;
    expect(looksLikeNappletCiphertext(base64(nip44Max))).toBe(true);
  });

  it("does not flag ordinary text, URLs, or out-of-range base64", () => {
    expect(looksLikeNappletCiphertext("hello world")).toBe(false);
    expect(looksLikeNappletCiphertext("https://example.com/?iv=1")).toBe(false);
    expect(looksLikeNappletCiphertext("hello ?iv=world")).toBe(false);
    expect(looksLikeNappletCiphertext("?iv=")).toBe(false);
    expect(looksLikeNappletCiphertext("")).toBe(false);
    expect(looksLikeNappletCiphertext(undefined)).toBe(false);
    expect(looksLikeNappletCiphertext({ content: "Zm9v?iv=YmFy" })).toBe(false);
    const short = new Uint8Array(98);
    short[0] = 0x02;
    expect(looksLikeNappletCiphertext(base64(short))).toBe(false);
    const tooLong = new Uint8Array(65604);
    tooLong[0] = 0x02;
    expect(looksLikeNappletCiphertext(base64(tooLong))).toBe(false);
    const wrongVersion = new Uint8Array(99);
    wrongVersion[0] = 0x03;
    expect(looksLikeNappletCiphertext(base64(wrongVersion))).toBe(false);
  });

  it("builds refusal envelopes for relay and outbox writes only", () => {
    expect(ciphertextRefusalForNappletMessage({
      type: "relay.publish",
      id: "b3",
      event: { kind: 4, content: "Zm9v?iv=YmFy", tags: [], created_at: 1 }
    })).toEqual({
      type: "relay.publish.result",
      id: "b3",
      ok: false,
      error: "blocked: ciphertext from napplet"
    });
    expect(ciphertextRefusalForNappletMessage({
      type: "relay.publishEncrypted",
      id: "f6",
      event: { kind: 4, content: "Zm9v?iv=YmFy" },
      recipient: "recipient"
    })).toEqual({
      type: "relay.publishEncrypted.result",
      id: "f6",
      ok: false,
      error: "blocked: ciphertext from napplet"
    });
    expect(ciphertextRefusalForNappletMessage({
      type: "outbox.publish",
      id: "p2",
      event: { kind: 4, content: "Zm9v?iv=YmFy", tags: [], created_at: 1 }
    })).toEqual({
      type: "outbox.publish.result",
      id: "p2",
      ok: false,
      error: "blocked: ciphertext from napplet"
    });
    expect(ciphertextRefusalForNappletMessage({
      type: "relay.publish",
      id: "ok",
      event: { kind: 1, content: "plain text" }
    })).toBeUndefined();
    expect(ciphertextRefusalForNappletMessage({
      type: "relay.publishEncrypted",
      id: "plain",
      event: { kind: 4, content: "secret message" }
    })).toBeUndefined();
    expect(ciphertextRefusalForNappletMessage({
      type: "storage.get",
      id: "s",
      event: { content: "Zm9v?iv=YmFy" }
    })).toBeUndefined();
    expect(ciphertextRefusalForNappletMessage(null)).toBeUndefined();
    expect(ciphertextRefusalForNappletMessage([])).toBeUndefined();
  });
});

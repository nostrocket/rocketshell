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
    expect(looksLikeNappletCiphertext(
      "AgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABee0G5VSK0/9YypIObAtDKfYEAjD35uVkHyB0F4DwrcNaCXlCWZKaArsGrY6M9wnuTMxWfp1RTN9Xga8no+kF5Vsb"
    )).toBe(true);
    for (const [noncePrefix, secondChar] of [[0x00, "g"], [0x10, "h"], [0xf0, "v"]] as const) {
      const payload = new Uint8Array(99);
      payload[0] = 0x02;
      payload[1] = noncePrefix;
      const encoded = base64(payload);
      expect(encoded.slice(0, 2)).toBe("A" + secondChar);
      expect(looksLikeNappletCiphertext(encoded)).toBe(true);
    }
    const nip44MaxSmall = new Uint8Array(65603);
    nip44MaxSmall[0] = 0x02;
    expect(looksLikeNappletCiphertext(base64(nip44MaxSmall))).toBe(true);
    const nip44Extended = new Uint8Array(70000);
    nip44Extended[0] = 0x02;
    nip44Extended[1] = 0xff;
    expect(looksLikeNappletCiphertext(base64(nip44Extended))).toBe(true);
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
    const wrongVersion = new Uint8Array(99);
    wrongVersion[0] = 0x03;
    wrongVersion[1] = 0xff;
    expect(looksLikeNappletCiphertext(base64(wrongVersion))).toBe(false);
    const badPadding = base64((() => { const p = new Uint8Array(99); p[0] = 0x02; p[1] = 0xff; return p; })()).slice(0, -1);
    expect(looksLikeNappletCiphertext(badPadding)).toBe(false);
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

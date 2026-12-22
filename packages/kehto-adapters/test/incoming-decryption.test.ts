import { describe, expect, it } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { freshAdapters } from "./fresh.js";

async function load() {
  const { engine } = await freshAdapters();
  const { decryptIncomingEvent } = await import("../src/incoming-decryption.js");
  return { engine, decryptIncomingEvent };
}

describe("incoming event decryption", () => {
  it("passes through unencrypted events unchanged without an active account", async () => {
    const { engine, decryptIncomingEvent } = await load();
    try {
      const event = finalizeEvent({ kind: 1, created_at: 1, content: "plain", tags: [] }, generateSecretKey());
      expect(await decryptIncomingEvent(event)).toBe(event);
      const encrypted = finalizeEvent({ kind: 4, created_at: 1, content: "ciphertext?iv=abc", tags: [] }, generateSecretKey());
      expect(await decryptIncomingEvent(encrypted)).toBeNull();
      const wrap = finalizeEvent({ kind: 1059, created_at: 1, content: "ciphertext", tags: [] }, generateSecretKey());
      expect(await decryptIncomingEvent(wrap)).toBeNull();
    } finally {
      engine.shutdownNostrServices();
    }
  });

  it("decrypts incoming NIP-44 and NIP-04 kind 4 events and preserves event metadata", async () => {
    const { engine, decryptIncomingEvent } = await load();
    try {
      const activePubkey = await engine.accounts.connectEphemeral();
      const peerSecret = generateSecretKey();
      const peerPubkey = getPublicKey(peerSecret);
      const nip44Ciphertext = await engine.accounts.nip44Encrypt(peerPubkey, "nip44 secret");
      const nip44Event = finalizeEvent({
        kind: 4,
        created_at: 100,
        content: nip44Ciphertext,
        tags: [["p", activePubkey]]
      }, peerSecret);
      const decrypted44 = await decryptIncomingEvent(nip44Event);
      expect(decrypted44).toMatchObject({
        id: nip44Event.id,
        pubkey: peerPubkey,
        created_at: 100,
        kind: 4,
        content: "nip44 secret",
        sig: nip44Event.sig
      });
      expect(decrypted44?.tags).toEqual(nip44Event.tags);
      expect(decrypted44).not.toBe(nip44Event);
      expect(decrypted44?.tags).not.toBe(nip44Event.tags);
      expect(decrypted44?.tags[0]).not.toBe(nip44Event.tags[0]);

      const nip04Ciphertext = await engine.accounts.nip04Encrypt(peerPubkey, "nip04 secret");
      expect(nip04Ciphertext).toContain("?iv=");
      const nip04Event = finalizeEvent({
        kind: 4,
        created_at: 101,
        content: nip04Ciphertext,
        tags: [["p", activePubkey]]
      }, peerSecret);
      const decrypted04 = await decryptIncomingEvent(nip04Event);
      expect(decrypted04).toMatchObject({ id: nip04Event.id, kind: 4, content: "nip04 secret" });

      const outgoingCiphertext = await engine.accounts.nip44Encrypt(peerPubkey, "outgoing secret");
      const outgoingEvent = await engine.accounts.sign({
        kind: 4,
        created_at: 102,
        content: outgoingCiphertext,
        tags: [["p", peerPubkey]]
      });
      const decryptedOutgoing = await decryptIncomingEvent(outgoingEvent);
      expect(decryptedOutgoing).toMatchObject({
        id: outgoingEvent.id,
        pubkey: activePubkey,
        kind: 4,
        content: "outgoing secret"
      });
    } finally {
      engine.shutdownNostrServices();
    }
  });

  it("returns null instead of ciphertext when encrypted content cannot be decrypted", async () => {
    const { engine, decryptIncomingEvent } = await load();
    try {
      await engine.accounts.connectEphemeral();
      const peerSecret = generateSecretKey();
      for (const [kind, content] of [
        [4, "not-valid-nip44"],
        [4, "not-valid-nip04?iv=broken"],
        [1059, "not-valid-wrap"]
      ] as const) {
        const event = finalizeEvent({ kind, created_at: 1, content, tags: [] }, peerSecret);
        expect(await decryptIncomingEvent(event), kind + ":" + content).toBeNull();
      }
    } finally {
      engine.shutdownNostrServices();
    }
  });

  it("unwraps NIP-59 gift wraps to the inner rumor event", async () => {
    const { engine, decryptIncomingEvent } = await load();
    try {
      const activePubkey = await engine.accounts.connectEphemeral();
      expect(activePubkey).toMatch(/^[a-f0-9]{64}$/);
      const senderSecret = generateSecretKey();
      const senderPubkey = getPublicKey(senderSecret);
      const wrapSecret = generateSecretKey();
      const wrapPubkey = getPublicKey(wrapSecret);
      const rumor = {
        id: "99".repeat(32),
        pubkey: senderPubkey,
        created_at: 123,
        kind: 1,
        tags: [["t", "dm"], ["p", activePubkey]],
        content: "gift wrapped plaintext",
        sig: "88".repeat(64)
      };
      const sealContent = await engine.accounts.nip44Encrypt(senderPubkey, JSON.stringify(rumor));
      const seal = {
        id: "77".repeat(32),
        pubkey: senderPubkey,
        created_at: 110,
        kind: 13,
        tags: [],
        content: sealContent,
        sig: "66".repeat(64)
      };
      const wrapContent = await engine.accounts.nip44Encrypt(wrapPubkey, JSON.stringify(seal));
      const wrapEvent = {
        id: "55".repeat(32),
        pubkey: wrapPubkey,
        created_at: 100,
        kind: 1059,
        tags: [],
        content: wrapContent,
        sig: "44".repeat(64)
      };
      expect(await decryptIncomingEvent(wrapEvent)).toEqual(rumor);
    } finally {
      engine.shutdownNostrServices();
    }
  });

  it("returns null for malformed seals or rumors and passes non-seal payloads as parsed content", async () => {
    const { engine, decryptIncomingEvent } = await load();
    try {
      await engine.accounts.connectEphemeral();
      const senderSecret = generateSecretKey();
      const senderPubkey = getPublicKey(senderSecret);
      const wrapPubkey = getPublicKey(generateSecretKey());
      const encryptWrap = async (sealPayload: unknown) => ({
        id: "55".repeat(32),
        pubkey: wrapPubkey,
        created_at: 1,
        kind: 1059,
        tags: [],
        content: await engine.accounts.nip44Encrypt(wrapPubkey, JSON.stringify(sealPayload)),
        sig: "44".repeat(64)
      });

      expect(await decryptIncomingEvent(await encryptWrap({ kind: 13, pubkey: senderPubkey }))).toBeNull();
      expect(await decryptIncomingEvent(await encryptWrap("not an object"))).toBeNull();

      const badRumorPayload = JSON.stringify({ id: "x" });
      const badSeal = {
        kind: 13,
        pubkey: senderPubkey,
        content: await engine.accounts.nip44Encrypt(senderPubkey, badRumorPayload)
      };
      expect(await decryptIncomingEvent(await encryptWrap(badSeal))).toBeNull();

      const nonSeal = {
        kind: 1,
        pubkey: senderPubkey,
        content: "not a seal",
        created_at: 10,
        tags: [["t", "x"]],
        id: "11".repeat(32),
        sig: "22".repeat(64)
      };
      const nonSealEvent = await encryptWrap(nonSeal);
      const result = await decryptIncomingEvent(nonSealEvent);
      expect(result).toMatchObject({
        id: nonSealEvent.id,
        pubkey: wrapPubkey,
        kind: 1059,
        content: JSON.stringify(nonSeal)
      });
    } finally {
      engine.shutdownNostrServices();
    }
  });
});

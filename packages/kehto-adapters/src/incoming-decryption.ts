import type { NostrEvent } from "applesauce-core/helpers/event";
import { accounts } from "@platform/nostr-engine";

const copyEvent = (event: NostrEvent, content: string): NostrEvent => ({
  id: event.id,
  pubkey: event.pubkey,
  created_at: event.created_at,
  kind: event.kind,
  tags: event.tags.map((tag) => [...tag]),
  content,
  sig: event.sig
});

const firstTagValue = (event: NostrEvent, name: string): string | undefined =>
  event.tags.find((tag) => tag[0] === name && typeof tag[1] === "string")?.[1];

const needsDecryption = (event: NostrEvent): boolean => event.kind === 4 || event.kind === 1059;

/**
 * Decrypt NIP-04/NIP-44 event content before it reaches an napplet.
 * Returns null when encrypted content cannot be decrypted so ciphertext is never
 * delivered. Non-encrypted events pass through unchanged.
 */
export async function decryptIncomingEvent(event: NostrEvent): Promise<NostrEvent | null> {
  if (!needsDecryption(event)) return event;
  const activePubkey = accounts.publicKey;
  if (!activePubkey) return null;
  try {
    if (event.kind === 4) {
      const peer = event.pubkey === activePubkey ? firstTagValue(event, "p") : event.pubkey;
      if (!peer) return null;
      const plaintext = event.content.includes("?iv=")
        ? await accounts.nip04Decrypt(peer, event.content)
        : await accounts.nip44Decrypt(peer, event.content);
      return typeof plaintext === "string" ? copyEvent(event, plaintext) : null;
    }
    // NIP-59 gift wrap: outer wrap and inner seal are NIP-44 encrypted.
    const sealJson = await accounts.nip44Decrypt(event.pubkey, event.content);
    const seal = JSON.parse(sealJson) as Partial<NostrEvent>;
    if (!seal || typeof seal !== "object" || typeof seal.pubkey !== "string" || typeof seal.content !== "string") return null;
    if (seal.kind === 13) {
      const rumorJson = await accounts.nip44Decrypt(seal.pubkey, seal.content);
      const rumor = JSON.parse(rumorJson) as Partial<NostrEvent>;
      if (!rumor || typeof rumor !== "object" || typeof rumor.content !== "string") return null;
      return {
        id: typeof rumor.id === "string" ? rumor.id : event.id,
        pubkey: typeof rumor.pubkey === "string" ? rumor.pubkey : seal.pubkey,
        created_at: typeof rumor.created_at === "number" ? rumor.created_at : event.created_at,
        kind: typeof rumor.kind === "number" ? rumor.kind : event.kind,
        tags: Array.isArray(rumor.tags) ? rumor.tags.filter((tag): tag is string[] => Array.isArray(tag)) : [],
        content: rumor.content,
        sig: typeof rumor.sig === "string" ? rumor.sig : event.sig
      };
    }
    return copyEvent(event, JSON.stringify(seal));
  } catch {
    return null;
  }
}

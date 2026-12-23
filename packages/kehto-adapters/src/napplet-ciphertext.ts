/**
 * Shell-owned NIP-5D ciphertext refusal for napplet-supplied event content.
 *
 * Governing sources:
 * - NIP-5D (draft, nostr-protocol/nips PR #2303, head
 *   c56ab13d448b9995db58885813e9901569a96218), Security §7: "shells SHOULD NOT
 *   sign or broadcast napplet-supplied content they have reason to believe is
 *   ciphertext", and where a NAP offers encryption the shell encrypts plaintext
 *   supplied by the napplet.
 * - NIP-04 (https://github.com/nostr-protocol/nips/blob/master/04.md): encrypted
 *   content is `<base64-ciphertext>?iv=<base64-iv>`.
 * - NIP-44 v2 (https://github.com/nostr-protocol/nips/blob/master/44.md):
 *   payload is padded base64 of version byte 0x02 + 32-byte nonce +
 *   padded ciphertext + 32-byte MAC. `decode_payload` requires at least 132
 *   base64 chars (99 decoded bytes) and version 0x02; the theoretical maximum
 *   payload is 4,294,967,367 decoded bytes. Padding-bit canonicality is not
 *   validated. Version 0x02 is the first decoded
 *   byte, so the base64 text starts with `A` followed by `g`..`v` (the second
 *   character also encodes the nonce's high nibble; `Ag` alone is only nonce
 *   high nibble 0x0).
 *
 * The heuristic is intentionally conservative: it matches only well-formed
 * NIP-04 and NIP-44 v2 payloads, not arbitrary strings that merely contain
 * "?iv=". NIP-5D notes detection is heuristic and cannot be complete.
 */
import type { NappletMessage } from "@napplet/core";

const NIP04_PATTERN = /^[A-Za-z0-9+/]+={0,2}\?iv=[A-Za-z0-9+/]+={0,2}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const NIP44_MIN_BYTES = 99;
const NIP44_MAX_BYTES = 4_294_967_367;
const NIP44_MIN_CHARS = 132;

function decodedBase64Length(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

/** True when content looks like NIP-04 or NIP-44 v2 ciphertext. */
export function looksLikeNappletCiphertext(content: unknown): boolean {
  if (typeof content !== "string" || content.length === 0) return false;
  if (NIP04_PATTERN.test(content)) return true;
  if (content.length < NIP44_MIN_CHARS || content.length % 4 !== 0 || !BASE64_PATTERN.test(content)) return false;
  const second = content.charCodeAt(1);
  if (content[0] !== "A" || second < 103 || second > 118) return false;
  const bytes = decodedBase64Length(content);
  return bytes >= NIP44_MIN_BYTES && bytes <= NIP44_MAX_BYTES;
}

function eventContent(event: unknown): unknown {
  if (typeof event !== "object" || event === null || Array.isArray(event)) return undefined;
  return (event as { readonly content?: unknown }).content;
}

function requestId(record: Record<string, unknown>): string {
  return typeof record.id === "string" ? record.id : "";
}

/**
 * Return the refusal envelope for a napplet write request whose supplied
 * content looks like ciphertext, or undefined when the message is allowed.
 */
export function ciphertextRefusalForNappletMessage(message: unknown): NappletMessage | undefined {
  if (typeof message !== "object" || message === null || Array.isArray(message)) return undefined;
  const record = message as Record<string, unknown>;
  if (!looksLikeNappletCiphertext(eventContent(record.event))) return undefined;
  const id = requestId(record);
  if (record.type === "relay.publish") {
    return { type: "relay.publish.result", id, ok: false, error: "blocked: ciphertext from napplet" } as unknown as NappletMessage;
  }
  if (record.type === "relay.publishEncrypted") {
    return { type: "relay.publishEncrypted.result", id, ok: false, error: "blocked: ciphertext from napplet" } as unknown as NappletMessage;
  }
  if (record.type === "outbox.publish") {
    return { type: "outbox.publish.result", id, ok: false, error: "blocked: ciphertext from napplet" } as unknown as NappletMessage;
  }
  return undefined;
}

import type { NostrEvent } from "../domain/types";

let idCounter = 0;

export function resetIds(): void {
  idCounter = 0;
}

export function hexId(seed: number | string): string {
  const text = String(seed);
  if (/^[0-9a-f]$/i.test(text)) return text.repeat(64);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  let out = "";
  let state = hash;
  for (let i = 0; i < 8; i += 1) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    out += (state >>> 0).toString(16).padStart(8, "0");
  }
  return out.slice(0, 64);
}

export function pk(seed: number | string): string {
  return hexId(seed);
}

export function commit(seed: number | string): string {
  return hexId(seed).slice(0, 40);
}

export function event(partial: Partial<NostrEvent> & { kind: number }): NostrEvent {
  idCounter += 1;
  return {
    id: partial.id ?? hexId(`event-${idCounter}`),
    pubkey: partial.pubkey ?? pk(1),
    created_at: partial.created_at ?? 1000,
    kind: partial.kind,
    tags: partial.tags ?? [],
    content: partial.content ?? ""
  };
}

export function tap<T>(value: T): T {
  return value;
}

// Minimal bech32 encoder used only for naddr test fixtures.
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values: number[]): number {
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i += 1) {
      if ((top >>> i) & 1) chk ^= GENERATOR[i]!;
    }
  }
  return chk >>> 0;
}

function expandHrp(hrp: string): number[] {
  const result: number[] = [];
  for (const char of hrp) result.push(char.charCodeAt(0) >>> 5);
  result.push(0);
  for (const char of hrp) result.push(char.charCodeAt(0) & 31);
  return result;
}

function convertBits(data: number[], fromBits: number, toBits: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const result: number[] = [];
  const maxValue = (1 << toBits) - 1;
  for (const value of data) {
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      result.push((acc >> bits) & maxValue);
    }
  }
  if (pad && bits > 0) result.push((acc << (toBits - bits)) & maxValue);
  return result;
}

function encodeBech32(hrp: string, bytes: number[]): string {
  const words = convertBits(bytes, 8, 5, true);
  const values = [...expandHrp(hrp), ...words, 0, 0, 0, 0, 0, 0];
  const mod = polymod(values) ^ 1;
  const checksum: number[] = [];
  for (let i = 0; i < 6; i += 1) checksum.push((mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...words, ...checksum].map((word) => CHARSET[word]).join("")}`;
}

function utf8Bytes(text: string): number[] {
  return [...new TextEncoder().encode(text)];
}

function tlv(type: number, data: number[]): number[] {
  return [type, data.length, ...data];
}

export function encodeNaddr(input: { kind: number; pubkey: string; identifier?: string; relays?: string[] }): string {
  const bytes: number[] = [];
  if (input.identifier !== undefined) bytes.push(...tlv(0, utf8Bytes(input.identifier)));
  for (const relay of input.relays ?? []) bytes.push(...tlv(1, utf8Bytes(relay)));
  bytes.push(...tlv(2, hexToBytes(input.pubkey)));
  bytes.push(...tlv(3, [(input.kind >>> 24) & 255, (input.kind >>> 16) & 255, (input.kind >>> 8) & 255, input.kind & 255]));
  return encodeBech32("naddr", bytes);
}

export function encodeNpub(pubkey: string): string {
  return encodeBech32("npub", hexToBytes(pubkey));
}

export function hexToBytes(hex: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16));
  return bytes;
}

export const FIXED_NOW = 2_000_000;

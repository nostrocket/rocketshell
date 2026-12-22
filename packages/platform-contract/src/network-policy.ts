/**
 * Host/IP policy shared by shell-owned resource, link, and relay URL checks.
 *
 * Browsers expose no DNS resolution API to page code, so only literal IP
 * addresses and reserved hostnames can be inspected before a request. Callers
 * must combine these checks with per-redirect re-validation and document the
 * DNS-time limitation (docs/NAP-SPEC-GAPS.md SPEC-03).
 */

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.goog"
]);

const parseIpv4 = (hostname: string): number[] | null => {
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    bytes.push(value);
  }
  return bytes;
};

const isBlockedIpv4 = (bytes: readonly number[]): boolean => {
  const [a = 0, b = 0] = bytes;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19 || b === 51 || b === 100 || b === 101 || b === 102)) return true;
  if (a === 203 && b === 0) return true;
  if (a >= 224) return true;
  return false;
};

const parseIpv6 = (hostname: string): number[] | null => {
  let input = hostname.toLowerCase();
  if (!input.includes(":")) return null;
  if (input.includes("%")) return null;
  const lastColon = input.lastIndexOf(":");
  const tail = input.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    input = input.slice(0, lastColon + 1) + ((v4[0]! << 8) | v4[1]!).toString(16) + ":" + ((v4[2]! << 8) | v4[3]!).toString(16);
  }
  const parseGroups = (part: string): string[] => (part === "" ? [] : part.split(":"));
  let groups: string[] | null = null;
  const split = input.indexOf("::");
  if (split >= 0) {
    if (input.indexOf("::", split + 2) >= 0) return null;
    const left = parseGroups(input.slice(0, split));
    const right = parseGroups(input.slice(split + 2));
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...Array.from({ length: missing }, () => "0"), ...right];
  } else {
    const parsed = parseGroups(input);
    if (parsed.length === 8) groups = parsed;
  }
  if (!groups) return null;
  const bytes: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    const value = Number.parseInt(group, 16);
    bytes.push(value >> 8, value & 0xff);
  }
  return bytes;
};

const isBlockedIpv6 = (bytes: readonly number[]): boolean => {
  const allZero = bytes.every((byte) => byte === 0);
  if (allZero) return true;
  if (bytes.slice(0, 7).every((byte) => byte === 0) && bytes[7] === 1) return true;
  if (bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isBlockedIpv4(bytes.slice(12, 16));
  }
  if (bytes.slice(0, 12).every((byte) => byte === 0)) return isBlockedIpv4(bytes.slice(12, 16));
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b
    && bytes.slice(4, 12).every((byte) => byte === 0)) {
    return isBlockedIpv4(bytes.slice(12, 16));
  }
  if ((bytes[0]! & 0xfe) === 0xfc) return true;
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true;
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0xc0) return true;
  if (bytes[0] === 0xff) return true;
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
  return false;
};

/** Returns true when a URL hostname is loopback, private, link-local, or reserved. */
export function isBlockedHostname(hostname: string): boolean {
  let normalized = hostname.trim().toLowerCase();
  if (normalized.startsWith("[") && normalized.endsWith("]")) normalized = normalized.slice(1, -1);
  if (normalized.endsWith(".")) normalized = normalized.slice(0, -1);
  if (normalized === "") return true;
  if (BLOCKED_HOSTNAMES.has(normalized) || normalized.endsWith(".localhost") || normalized.endsWith(".local")) return true;
  const v4 = parseIpv4(normalized);
  if (v4) return isBlockedIpv4(v4);
  const v6 = parseIpv6(normalized);
  if (v6) return isBlockedIpv6(v6);
  return false;
}

export function assertPublicUrlHost(url: URL, message = "Private or loopback host blocked by policy"): void {
  if (isBlockedHostname(url.hostname)) throw new Error(message);
}

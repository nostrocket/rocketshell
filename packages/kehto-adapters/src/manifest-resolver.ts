import { decode as decodeBech32 } from "nostr-tools/nip19";
import { defaultIfEmpty, firstValueFrom, timeout } from "rxjs";
import { verifyManifestEvent, type EventVerifier, type SignedManifestEvent } from "@platform/napplet-manifest";
import { eventLoader, eventStore, relayPolicy } from "@platform/nostr-engine";

const LOAD_TIMEOUT_MS = 16_000;
const NAMED_NAPPLET_KIND = 35129;
const ROOT_NAPPLET_KIND = 15129;
const SNAPSHOT_NAPPLET_KIND = 5129;

export type NappletCoordinate =
  | { readonly kind: 35129; readonly pubkey: string; readonly identifier: string }
  | { readonly kind: 15129; readonly pubkey: string }
  | { readonly kind: 5129; readonly id: string };

function normalizePubkey(raw: string): string {
  const pubkey = raw.toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(pubkey)) throw new Error("Napplet pubkey must be 64 hexadecimal characters");
  return pubkey;
}

function parseEncodedCoordinate(value: string): NappletCoordinate {
  let decoded: ReturnType<typeof decodeBech32>;
  try {
    decoded = decodeBech32(value);
  } catch {
    throw new Error("Invalid NIP-19 napplet reference");
  }
  if (decoded.type === "naddr") {
    const pubkey = normalizePubkey(decoded.data.pubkey);
    if (decoded.data.kind === NAMED_NAPPLET_KIND) {
      if (decoded.data.identifier.length === 0) throw new Error("Named napplet identifier is required");
      return { kind: NAMED_NAPPLET_KIND, pubkey, identifier: decoded.data.identifier };
    }
    if (decoded.data.kind === ROOT_NAPPLET_KIND) {
      if (decoded.data.identifier !== "") throw new Error("Root napplet naddr must not include an identifier");
      return { kind: ROOT_NAPPLET_KIND, pubkey };
    }
    throw new Error("Unsupported napplet manifest kind: " + decoded.data.kind);
  }
  if (decoded.type === "nevent") {
    const id = decoded.data.id.toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Snapshot napplet event id must be 64 hexadecimal characters");
    if (decoded.data.kind !== undefined && decoded.data.kind !== SNAPSHOT_NAPPLET_KIND) {
      throw new Error("Unsupported napplet manifest kind: nevent must reference kind 5129");
    }
    return { kind: SNAPSHOT_NAPPLET_KIND, id };
  }
  throw new Error("Use naddr for named/root napplets, nevent for snapshot manifests, or a named kind:pubkey:identifier coordinate");
}

export function parseNappletCoordinate(raw: string): NappletCoordinate {
  const value = raw.startsWith("nostr:") ? raw.slice("nostr:".length) : raw;
  if (value.startsWith("naddr1") || value.startsWith("nevent1")) return parseEncodedCoordinate(value);
  if (/^[a-fA-F0-9]{64}$/.test(value)) return { kind: SNAPSHOT_NAPPLET_KIND, id: value.toLowerCase() };
  const match = /^(\d+):([a-fA-F0-9]{64})(?::([\s\S]*))?$/.exec(value);
  if (!match) throw new Error("Use naddr or kind:pubkey:identifier");
  const kind = Number(match[1]);
  const pubkey = normalizePubkey(match[2]!);
  const identifier = match[3];
  if (kind === NAMED_NAPPLET_KIND) {
    if (identifier === undefined || identifier.length === 0) throw new Error("Named napplet identifier is required");
    return { kind: NAMED_NAPPLET_KIND, pubkey, identifier };
  }
  if (kind === ROOT_NAPPLET_KIND) {
    if (identifier !== undefined && identifier !== "") throw new Error("Root napplet coordinate must not include an identifier");
    return { kind: ROOT_NAPPLET_KIND, pubkey };
  }
  if (kind === SNAPSHOT_NAPPLET_KIND) throw new Error("Snapshot manifests must be referenced by nevent or event id");
  throw new Error("Unsupported napplet manifest kind: " + kind);
}

export interface ManifestResolverOptions {
  readonly verifyEvent?: EventVerifier;
}

export interface ManifestLookupProgress {
  readonly relays: readonly string[];
  readonly timedOut: boolean;
  readonly cached: boolean;
}

export interface ManifestResolverCallOptions {
  readonly onProgress?: (progress: ManifestLookupProgress) => void;
}

export function createManifestResolver(relayUrls: readonly string[], options: ManifestResolverOptions = {}) {
  // Selected per call rather than once at construction. The previous version
  // snapshotted the relay list here, which was the one path a settings-panel
  // edit never reached.
  const discoveryRelays = (): string[] => relayPolicy.select([...relayUrls], "discovery");

  return async (rawCoordinate: string, callOptions: ManifestResolverCallOptions = {}): Promise<SignedManifestEvent> => {
    const coordinate = parseNappletCoordinate(rawCoordinate);
    const relays = discoveryRelays();
    if (relays.length === 0) throw new Error("No discovery relays configured");
    const pointer = coordinate.kind === SNAPSHOT_NAPPLET_KIND
      ? { id: coordinate.id, relays }
      : coordinate.kind === ROOT_NAPPLET_KIND
        ? { kind: ROOT_NAPPLET_KIND, pubkey: coordinate.pubkey, relays }
        : { kind: NAMED_NAPPLET_KIND, pubkey: coordinate.pubkey, identifier: coordinate.identifier, relays };
    let timedOut = false;
    const loaded = await firstValueFrom(eventLoader(pointer).pipe(
      timeout({ first: LOAD_TIMEOUT_MS }), defaultIfEmpty(undefined)
    )).catch(() => { timedOut = true; return undefined; });
    const cached = coordinate.kind === SNAPSHOT_NAPPLET_KIND
      ? eventStore.getEvent(coordinate.id)
      : eventStore.getReplaceable(
          coordinate.kind,
          coordinate.pubkey,
          coordinate.kind === NAMED_NAPPLET_KIND ? coordinate.identifier : undefined,
        );
    callOptions.onProgress?.({ relays, timedOut, cached: loaded === undefined && cached !== undefined });
    const resolved = loaded ?? cached;
    if (!resolved) throw new Error("Napplet manifest not found on discovery relays");
    if (resolved.kind !== coordinate.kind) throw new Error("Resolved event kind does not match the requested napplet manifest");
    if (coordinate.kind === SNAPSHOT_NAPPLET_KIND) {
      if (resolved.id !== coordinate.id) throw new Error("Resolved event id does not match the requested napplet snapshot");
    } else if (resolved.pubkey !== coordinate.pubkey) {
      throw new Error("Resolved event pubkey does not match the requested napplet coordinate");
    }
    const verified = verifyManifestEvent(resolved as SignedManifestEvent, options.verifyEvent);
    if (verified.manifest.kind === NAMED_NAPPLET_KIND) {
      if (coordinate.kind !== NAMED_NAPPLET_KIND || verified.manifest.dTag !== coordinate.identifier) {
        throw new Error("Napplet manifest identifier does not match the requested coordinate");
      }
    }
    return resolved as SignedManifestEvent;
  };
}

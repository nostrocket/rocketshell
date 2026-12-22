import type { PermissionAdapter, PermissionPrincipal } from "@kehto/shell";

export const INC_CHANNEL_OPEN_LIMIT = 10;
export const INC_CHANNEL_OPEN_WINDOW_MS = 10_000;

const HEX64 = /^[a-f0-9]{64}$/;
const NAMED_KIND = 35129;
const ROOT_KIND = 15129;
const SNAPSHOT_KIND = 5129;

export interface PermissionPrincipalInput {
  readonly kind: number;
  readonly catalogId: string;
  readonly artifactHash: string;
  readonly provenanceType: "remote" | "local";
  readonly pubkey?: string;
  readonly eventId?: string;
  readonly dTag?: string;
}

/**
 * Derive the runtime permission principal from the verified installation.
 *
 * Remote manifests use the NIP-5D catalog identity tuple. Trusted-local
 * built-ins have no signed publisher identity, so they map to an isolated
 * development target explicitly authorized by shell policy (M-02).
 */
export function createPermissionPrincipal(input: PermissionPrincipalInput): PermissionPrincipal {
  const artifactHash = input.artifactHash;
  if (!HEX64.test(artifactHash)) throw new Error("Invalid permission artifact identity");
  if (input.provenanceType === "remote") {
    if (input.kind === NAMED_KIND) {
      if (input.pubkey === undefined || !HEX64.test(input.pubkey) || input.dTag === undefined || input.dTag.length === 0) {
        throw new Error("Invalid verified named napplet permission identity");
      }
      return Object.freeze({
        kind: "verified" as const,
        manifestKey: `nip5d:35129:${input.pubkey}:${input.dTag}`,
        artifactHash
      });
    }
    if (input.kind === ROOT_KIND) {
      if (input.pubkey === undefined || !HEX64.test(input.pubkey)) {
        throw new Error("Invalid verified root napplet permission identity");
      }
      return Object.freeze({
        kind: "verified" as const,
        manifestKey: `nip5d:15129:${input.pubkey}`,
        artifactHash
      });
    }
    if (input.kind === SNAPSHOT_KIND) {
      if (input.eventId === undefined || !HEX64.test(input.eventId)) {
        throw new Error("Invalid verified snapshot napplet permission identity");
      }
      return Object.freeze({
        kind: "verified" as const,
        manifestKey: `nip5d:5129:${input.eventId}`,
        artifactHash
      });
    }
    throw new Error("Unsupported remote napplet permission identity kind");
  }
  return Object.freeze({
    kind: "development" as const,
    target: `local:${input.catalogId}`,
    artifactHash
  });
}

/**
 * Shell-owned default permission policy.
 *
 * Domain exposure, ACL capabilities, relay/outbox/link/upload policy, and
 * per-domain consent are enforced by the shell and registrations before
 * runtime authorization runs. The default decision allows those already
 * mediated interfaces and network origins without asking for a second, generic
 * approval prompt; explicit grant persistence is not enabled by default.
 */
export interface PlatformPermissionAdapterOptions {
  readonly now?: () => number;
}

/**
 * NAP-INC requires runtimes to rate-limit channel opens. The runtime charges
 * `inc.channel.open` against the host temporal policy before dispatch, and
 * replies with an `inc.channel.open.result` error when the budget is spent.
 */
export function createPlatformPermissionAdapter(
  options: PlatformPermissionAdapterOptions = {}
): PermissionAdapter {
  const now = options.now ?? (() => Date.now());
  const openWindows = new Map<string, number[]>();
  const keyOf = (subject: string, lifecycle: string): string => subject + "\u0000" + lifecycle;
  return {
    now,
    defaultDecision: () => "allow",
    createCancellation() {
      const controller = new AbortController();
      return { signal: controller.signal, abort: () => controller.abort() };
    },
    schedule(callback, delayMs) {
      const timer = setTimeout(callback, delayMs);
      return () => clearTimeout(timer);
    },
    rateLimiter: {
      evaluate(observation) {
        if (observation.operation !== "inc.channel.open") {
          return { allowed: true, action: "flag", reason: "within-budget" };
        }
        const key = keyOf(observation.subject, observation.lifecycle);
        const cutoff = observation.now - INC_CHANNEL_OPEN_WINDOW_MS;
        const stamps = (openWindows.get(key) ?? []).filter((stamp) => stamp > cutoff);
        if (stamps.length >= INC_CHANNEL_OPEN_LIMIT) {
          openWindows.set(key, stamps);
          return { allowed: false, action: "block", reason: "rate-exceeded" };
        }
        stamps.push(observation.now);
        openWindows.set(key, stamps);
        return { allowed: true, action: "flag", reason: "within-budget" };
      },
      retire(subject, lifecycle) {
        openWindows.delete(keyOf(subject, lifecycle));
      }
    }
  };
}

/**
 * Explicit compatibility mapping at the @kehto/shell and @kehto/runtime boundary.
 *
 * Kehto 0.20 still names the opaque catalog identifier "dTag" and the verified
 * artifact hash "aggregateHash" in OriginIdentity, SessionEntry, AclCheckEvent,
 * and the resource service identity callback. Host-owned code uses
 * catalogId/artifactHash; convert only at these external boundaries.
 */
export interface KehtoBoundaryIdentity {
  readonly dTag: string;
  readonly aggregateHash: string;
}

export function toKehtoOriginIdentity(identity: {
  readonly catalogId: string;
  readonly artifactHash: string;
}): KehtoBoundaryIdentity {
  return Object.freeze({ dTag: identity.catalogId, aggregateHash: identity.artifactHash });
}

export function fromKehtoSessionIdentity(entry: {
  readonly dTag: string;
  readonly aggregateHash: string;
}): { readonly catalogId: string; readonly artifactHash: string } {
  return Object.freeze({ catalogId: entry.dTag, artifactHash: entry.aggregateHash });
}

export function fromKehtoAclIdentity(identity: {
  readonly dTag: string;
  readonly hash: string;
}): { readonly catalogId: string; readonly artifactHash: string } {
  return Object.freeze({ catalogId: identity.dTag, artifactHash: identity.hash });
}

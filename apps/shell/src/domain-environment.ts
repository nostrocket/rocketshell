export interface NappletDomainRequest {
  readonly requiredDomains: readonly string[];
  readonly optionalDomains: readonly string[];
}

export interface ResolvedNappletDomains {
  /** Wired subset of declared R/O domains, in declaration order. Declarations are never grants. */
  readonly exposedDomains: readonly string[];
  /** Required declarations the shell policy does not currently wire. */
  readonly missingRequiredDomains: readonly string[];
}

/**
 * Resolve manifest R/O declarations against domains the shell policy actually
 * wires into the injected namespace. Unknown domains are kept as declarations
 * for diagnostics; they are never added to the injected environment.
 */
export function resolveNappletDomains(request: NappletDomainRequest, wired: ReadonlySet<string>): ResolvedNappletDomains {
  const exposed: string[] = [];
  const seen = new Set<string>();
  // NAP-SHELL is protocol-mandatory for every napplet when the host wires it.
  if (wired.has("shell")) { seen.add("shell"); exposed.push("shell"); }
  for (const domain of [...request.requiredDomains, ...request.optionalDomains]) {
    if (!wired.has(domain) || seen.has(domain)) continue;
    seen.add(domain);
    exposed.push(domain);
  }
  const missingRequiredDomains = [...new Set(request.requiredDomains.filter((domain) => !wired.has(domain)))];
  return Object.freeze({
    exposedDomains: Object.freeze(exposed),
    missingRequiredDomains: Object.freeze(missingRequiredDomains)
  });
}

export function requireWiredDomains(required: readonly string[], wired: ReadonlySet<string>): readonly string[] {
  const resolved = resolveNappletDomains({ requiredDomains: required, optionalDomains: [] }, wired);
  if (resolved.missingRequiredDomains.length) {
    throw new Error(`Missing required Napplet domains: ${resolved.missingRequiredDomains.join(", ")}`);
  }
  return resolved.exposedDomains;
}

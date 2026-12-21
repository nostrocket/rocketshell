import { describe, expect, it } from "vitest";
import { resolveNappletDomains, requireWiredDomains } from "./domain-environment.js";

describe("Napplet domain environment", () => {
  it("blocks navigation requirements that the host cannot provide", () => {
    expect(requireWiredDomains(["identity", "resource"], new Set(["identity", "resource"]))).toEqual(["identity", "resource"]);
    expect(() => requireWiredDomains(["identity", "notify"], new Set(["identity"]))).toThrow("Missing required Napplet domains: notify");
  });

  it("exposes only wired R/O domains and never blocks on missing optional domains", () => {
    const resolved = resolveNappletDomains({
      requiredDomains: ["identity", "notify"],
      optionalDomains: ["upload", "unknown-domain", "identity"]
    }, new Set(["identity", "upload"]));
    expect(resolved.exposedDomains).toEqual(["identity", "upload"]);
    expect(resolved.missingRequiredDomains).toEqual(["notify"]);
  });

  it("leaves optional-only declarations absent without error", () => {
    const resolved = resolveNappletDomains({
      requiredDomains: ["identity"],
      optionalDomains: ["notify", "media"]
    }, new Set(["identity"]));
    expect(resolved.exposedDomains).toEqual(["identity"]);
    expect(resolved.missingRequiredDomains).toEqual([]);
  });

  it("accepts unknown bare declarations without treating them as grants", () => {
    const resolved = resolveNappletDomains({
      requiredDomains: ["future-domain"],
      optionalDomains: ["another-future-domain"]
    }, new Set(["identity"]));
    expect(resolved.exposedDomains).toEqual([]);
    expect(resolved.missingRequiredDomains).toEqual(["future-domain"]);
  });
});

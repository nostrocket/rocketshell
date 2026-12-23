import { describe, expect, it } from "vitest";
import { describeDomain, describeDomains, provenancePresentation, shortPubkey } from "./provenance.js";

describe("provenance presentation", () => {
  it("labels built-in trusted-local installs without claiming remote verification", () => {
    const presentation = provenancePresentation({ provenance: "local" });
    expect(presentation?.kind).toBe("local");
    expect(presentation?.visibleLabel).toBe("Built-in");
    expect(presentation?.accessibleLabel).toContain("trusted-local");
  });

  it("includes a short author hint for remote manifest-verified installs", () => {
    const author = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
    const presentation = provenancePresentation({ provenance: "remote", authorPubkey: author });
    expect(presentation?.visibleLabel).toBe("Verified · " + shortPubkey(author));
    expect(presentation?.accessibleLabel).toContain(shortPubkey(author));
    expect(provenancePresentation({ provenance: "remote" })?.visibleLabel).toBe("Verified");
  });

  it("never labels unknown records as verified", () => {
    expect(provenancePresentation(undefined)).toBeUndefined();
  });

  it("describes protocol domains in plain language with a fallback", () => {
    expect(describeDomain("outbox")).toContain("Publishing");
    expect(describeDomain("custom-domain")).toBe("custom-domain");
    expect(describeDomains(["theme", "upload"])).toEqual([describeDomain("theme"), describeDomain("upload")]);
  });
});

import { describe, expect, it } from "vitest";
import { connectionAnnouncement, describeIdentity } from "./identity-presentation.js";

describe("identity presentation", () => {
  it("uses distinct visible and accessible labels for each identity kind", () => {
    const signedOut = describeIdentity({ ephemeral: false });
    const ephemeral = describeIdentity({ pubkey: "a".repeat(64), ephemeral: true });
    const extension = describeIdentity({ pubkey: "1".repeat(64), ephemeral: false, displayName: "Alice" });
    expect(signedOut.kind).toBe("signed-out");
    expect(signedOut.triggerLabel).toBe("Not connected");
    expect(ephemeral.kind).toBe("ephemeral");
    expect(ephemeral.triggerLabel).toBe("ephemeral");
    expect(ephemeral.detail).toMatch(/session/i);
    expect(ephemeral.detail).toMatch(/reload/i);
    expect(extension.kind).toBe("extension");
    expect(extension.triggerLabel).toBe("Alice");
    expect(extension.accessibleName).toContain("Extension signer");
    expect(new Set([signedOut.accessibleName, ephemeral.accessibleName, extension.accessibleName]).size).toBe(3);
  });

  it("falls back to a shortened pubkey for an unnamed extension identity", () => {
    const presentation = describeIdentity({ pubkey: "1".repeat(64), ephemeral: false });
    expect(presentation.triggerLabel).toBe("11111111…");
    expect(presentation.avatarFallback).toBe("11");
  });

  it("announces which connection method was used", () => {
    expect(connectionAnnouncement("nip07")).toContain("extension signer");
    expect(connectionAnnouncement("ephemeral")).toContain("ephemeral");
  });
});

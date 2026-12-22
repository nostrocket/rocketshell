import { describe, expect, it } from "vitest";
import { createRelayPolicy } from "../src/index.js";

describe("strict default relay policy", () => {
  it("rejects insecure schemes, private hosts, credentials, fragments, and malformed URLs by default", () => {
    const policy = createRelayPolicy();
    expect(() => policy.normalize("ws://localhost:8080", "explicit")).toThrow("scheme");
    expect(() => policy.normalize("ws://relay.example", "read")).toThrow("scheme");
    expect(() => policy.normalize("wss://127.0.0.1/", "explicit")).toThrow("host blocked");
    expect(() => policy.normalize("wss://10.0.0.2/", "read")).toThrow("host blocked");
    expect(() => policy.normalize("wss://[::1]/", "explicit")).toThrow("host blocked");
    expect(() => policy.normalize("wss://169.254.169.254/", "explicit")).toThrow("host blocked");
    expect(() => policy.normalize("wss://user:pass@relay.example", "read")).toThrow("credentials");
    expect(() => policy.normalize("wss://relay.example/#frag", "read")).toThrow("fragment");
    expect(() => policy.normalize("not a url", "read")).toThrow("Malformed relay URL");
  });

  it("normalizes ports, queries, and trailing slashes and deduplicates selection", () => {
    const policy = createRelayPolicy();
    expect(policy.normalize("wss://relay.example:443/a/b/?token=secret", "read")).toBe("wss://relay.example/a/b");
    expect(policy.select(["WSS://Relay.Example:443/", "wss://relay.example"], "read")).toEqual(["wss://relay.example/"]);
    expect(policy.select(["wss://one.example", "wss://two.example"], "read")).toHaveLength(2);
  });

  it("enforces the maximum relay count", () => {
    const policy = createRelayPolicy({ maximumRelays: 2 });
    expect(policy.maximumRelays).toBe(2);
    expect(policy.select(["wss://one.example", "wss://two.example"], "read")).toEqual(["wss://one.example/", "wss://two.example/"]);
    expect(() => policy.select(["wss://one.example", "wss://two.example", "wss://three.example"], "read")).toThrow("Relay limit exceeded: 2");
    const defaults = createRelayPolicy();
    expect(() => defaults.select(Array.from({ length: 11 }, (_, index) => `wss://relay-${index}.example`), "read")).toThrow("Relay limit exceeded: 10");
  });

  it("requires explicit opt-in for local development and private hosts", () => {
    const local = createRelayPolicy({ allowInsecureLocalhost: true });
    expect(local.normalize("ws://localhost:8080", "read")).toBe("ws://localhost:8080/");
    expect(local.normalize("ws://127.0.0.1:8080", "read")).toBe("ws://127.0.0.1:8080/");
    expect(() => local.normalize("ws://remote.example", "read")).toThrow("scheme");
    const privateHosts = createRelayPolicy({ allowPrivateHosts: true });
    expect(privateHosts.normalize("wss://10.0.0.2/", "read")).toBe("wss://10.0.0.2/");
    expect(() => privateHosts.normalize("ws://10.0.0.2/", "read")).toThrow("scheme");
    const insecure = createRelayPolicy({ allowInsecure: true });
    expect(insecure.normalize("ws://10.0.0.2:7777", "read")).toBe("ws://10.0.0.2:7777/");
    expect(insecure.normalize("ws://relay.example:80", "read")).toBe("ws://relay.example/");
  });

  it("supports normalized allow and deny lists", () => {
    const policy = createRelayPolicy({
      allow: ["WSS://Allowed.Example:443/"],
      deny: ["wss://denied.example/"]
    });
    expect(policy.normalize("wss://allowed.example", "read")).toBe("wss://allowed.example/");
    expect(() => policy.normalize("wss://other.example", "read")).toThrow("absent from allow list");
    expect(() => policy.normalize("wss://denied.example", "read")).toThrow("denied by policy");
    const denyOnly = createRelayPolicy({ deny: ["wss://denied.example/"] });
    expect(() => denyOnly.normalize("wss://denied.example", "read")).toThrow("denied by policy");
    expect(denyOnly.normalize("wss://allowed.example", "read")).toBe("wss://allowed.example/");
    expect(() => createRelayPolicy({ deny: ["ws://denied.example/"] })).toThrow("scheme");
  });
});

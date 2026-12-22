import { describe, expect, it } from "vitest";
import { assertPublicUrlHost, isBlockedHostname } from "../src/index.js";

describe("shared network host policy", () => {
  it("blocks loopback, private, link-local, metadata, and reserved hostnames and literals", () => {
    const blocked = [
      "",
      "localhost",
      "LOCALHOST.",
      "api.localhost",
      "printer.local",
      "metadata.google.internal",
      "metadata.goog",
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "100.127.255.254",
      "127.0.0.1",
      "127.1.2.3",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.0.2.1",
      "192.168.1.1",
      "198.18.0.1",
      "198.19.0.1",
      "203.0.113.1",
      "224.0.0.1",
      "255.255.255.255",
      "[::]",
      "[::1]",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fec0::1",
      "ff02::1",
      "[2001:db8::1]",
      "[::ffff:127.0.0.1]",
      "[::ffff:10.0.0.1]",
      "[64:ff9b::127.0.0.1]"
    ];
    for (const hostname of blocked) {
      expect(isBlockedHostname(hostname), hostname).toBe(true);
    }
  });

  it("allows public hostnames and public IPv4/IPv6 literals", () => {
    const allowed = [
      "example.com",
      "relay.example.net",
      "8.8.8.8",
      "1.1.1.1",
      "100.63.255.255",
      "100.128.0.0",
      "172.15.255.255",
      "172.32.0.1",
      "192.167.255.255",
      "198.20.0.1",
      "203.1.114.1",
      "223.255.255.255",
      "[2001:4860:4860::8888]",
      "[::ffff:8.8.8.8]"
    ];
    for (const hostname of allowed) {
      expect(isBlockedHostname(hostname), hostname).toBe(false);
    }
  });

  it("asserts public URL hosts and reports a policy error for blocked destinations", () => {
    expect(() => assertPublicUrlHost(new URL("https://example.com/path"))).not.toThrow();
    expect(() => assertPublicUrlHost(new URL("https://[::1]/"))).toThrow("Private or loopback host blocked by policy");
    expect(() => assertPublicUrlHost(new URL("http://127.0.0.1:8080/"), "host denied")).toThrow("host denied");
  });
});

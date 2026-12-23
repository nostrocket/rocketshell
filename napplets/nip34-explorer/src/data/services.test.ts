import { afterEach, describe, expect, it } from "vitest";
import { detectCapabilities, type RuntimeCapabilities } from "./capabilities";
import {
  ConfigController,
  FALLBACK_THEME_TOKENS,
  StorageController,
  applyThemeToDocument,
  createIdentityController,
  createIntentController,
  createThemeController,
  deriveThemeTokens,
  loadAvatarObjectUrl,
  openExternalLink,
  parseRepoOpenPayload,
  type DocumentLike
} from "./optional-services";
import { ExplorerSession } from "./session";
import { encodeNaddr, pk } from "../test/helpers";

type Logs = { warns: string[]; errors: string[] };
function makeLogger(): { logger: { warn: (m: string, c?: Record<string, unknown>) => void; error: (m: string, c?: Record<string, unknown>) => void }; logs: Logs } {
  const logs: Logs = { warns: [], errors: [] };
  return {
    logs,
    logger: {
      warn: (message) => { logs.warns.push(message); },
      error: (message) => { logs.errors.push(message); }
    }
  };
}

function install(napplet: unknown): RuntimeCapabilities {
  (globalThis as Record<string, unknown>).window = { napplet };
  return detectCapabilities((globalThis as Record<string, unknown>).window);
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

describe("capabilities and fallbacks", () => {
  it("detects only declared optional domains and reports missing ones", () => {
    const caps = install({ outbox: {}, identity: {}, storage: {} });
    expect(caps.shell).toBe(true);
    expect(caps.outbox).toBe(true);
    expect(caps.identity).toBe(true);
    expect(caps.storage).toBe(true);
    expect(caps.theme).toBe(false);
    expect(caps.link).toBe(false);
    expect(caps.config).toBe(false);
    expect(caps.intent).toBe(false);
    expect(caps.resource).toBe(false);
    expect(caps.missingOptional).toEqual(["resource", "theme", "link", "config", "intent"]);
    expect(caps.availableDomains).toEqual(["outbox", "identity", "storage"]);
    const missing = detectCapabilities({});
    expect(missing.shell).toBe(false);
    expect(missing.outbox).toBe(false);
  });

  it("degrades gracefully when every optional domain is unavailable", async () => {
    const caps = install({ outbox: {} });
    const { logger, logs } = makeLogger();
    const storage = new StorageController(caps, logger);
    expect(storage.degraded).toBe(true);
    await storage.setApp("k", "v");
    expect(await storage.getApp("k")).toBe("v");
    expect(storage.degraded).toBe(true);
    const config = new ConfigController(caps, logger);
    await config.init(() => undefined);
    expect(config.source).toBe("defaults");
    expect(config.warnings).toEqual([]);
    config.openSettings();
    expect(logs.warns.some((message) => message.includes("config domain unavailable"))).toBe(true);
    const identity = createIdentityController(caps, () => undefined, logger);
    expect(identity.available).toBe(false);
    expect(identity.pubkey).toBe("");
    await identity.ready;
    const intents = createIntentController(caps, () => undefined, () => undefined, logger);
    expect(intents.available).toBe(false);
    intents.teardown();
    const linkOutcome = await openExternalLink("https://example.com", "Example", caps, logger);
    expect(linkOutcome).toMatchObject({ ok: false, fallback: "selectable" });
    expect(await loadAvatarObjectUrl("https://example.com/a.png", { caps, logger })).toBeUndefined();
  });
});

describe("theme controller", () => {
  function makeDoc(): { doc: DocumentLike; sinks: Array<{ props: Map<string, string>; backgroundColor?: string; color?: string }> } {
    const sinks = [0, 1, 2].map(() => ({
      props: new Map<string, string>(),
      backgroundColor: "",
      color: "",
      setProperty(this: { props: Map<string, string> }, name: string, value: string) { this.props.set(name, value); }
    }));
    const doc: DocumentLike = {
      documentElement: { style: sinks[0]! },
      body: { style: sinks[1]! },
      getElementById: (id) => (id === "app" ? { style: sinks[2]! } : null)
    };
    return { doc, sinks };
  }

  it("derives tokens from hex themes and rejects malformed payloads", () => {
    const valid = deriveThemeTokens({ colors: { background: "#000000", text: "#ffffff", primary: "#123456" } });
    expect(valid.valid).toBe(true);
    expect(valid.tokens.background).toBe("#000000");
    expect(valid.tokens.surface).toContain("#ffffff");
    expect(deriveThemeTokens({ colors: { background: "black", text: "#fff", primary: "#fff" } }).valid).toBe(false);
    expect(deriveThemeTokens(null).tokens).toEqual(FALLBACK_THEME_TOKENS);
    const { doc, sinks } = makeDoc();
    applyThemeToDocument(doc, FALLBACK_THEME_TOKENS);
    expect(sinks[0]?.props.get("--background")).toBe(FALLBACK_THEME_TOKENS.background);
    expect(sinks[2]?.backgroundColor).toBe(FALLBACK_THEME_TOKENS.background);
  });

  it("follows shell theme updates and keeps fallback on failure", async () => {
    const { docs: _unused } = { docs: [] };
    const { doc, sinks } = makeDoc();
    let themeCb: ((theme: unknown) => void) | undefined;
    let closed = false;
    install({
      outbox: {},
      theme: {
        get: async () => ({ colors: { background: "#101010", text: "#f0f0f0", primary: "#3366ff" } }),
        onChanged: (cb: (theme: unknown) => void) => { themeCb = cb; return { close: () => { closed = true; } }; }
      }
    });
    const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
    const { logger, logs } = makeLogger();
    const controller = createThemeController(doc, caps, logger);
    expect(sinks[0]?.props.get("--background")).toBe(FALLBACK_THEME_TOKENS.background);
    await controller.ready;
    expect(controller.source).toBe("shell");
    expect(controller.tokens.background).toBe("#101010");
    expect(sinks[0]?.props.get("--background")).toBe("#101010");
    themeCb?.({ colors: { background: "#202020", text: "#ffffff", primary: "#00ff00" } });
    expect(controller.tokens.background).toBe("#202020");
    expect(controller.applyTheme({ colors: { background: "not-a-color" } })).toBe(false);
    expect(controller.tokens.background).toBe("#202020");
    expect(logs.warns.some((message) => message.includes("theme update rejected"))).toBe(true);
    controller.teardown();
    expect(closed).toBe(true);
    controller.teardown();
  });

  it("falls back when themeGet rejects and logs when theme domain is missing", async () => {
    const { doc, sinks } = makeDoc();
    install({
      outbox: {},
      theme: {
        get: async () => { throw new Error("theme unavailable"); },
        onChanged: () => ({ close: () => undefined })
      }
    });
    const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
    const { logger, logs } = makeLogger();
    const controller = createThemeController(doc, caps, logger);
    await controller.ready;
    expect(controller.source).toBe("fallback");
    expect(sinks[0]?.props.get("--background")).toBe(FALLBACK_THEME_TOKENS.background);
    expect(logs.warns.some((message) => message.includes("initial theme read failed"))).toBe(true);
    controller.teardown();
    const capsNoTheme = install({ outbox: {} });
    const second = createThemeController(undefined, capsNoTheme, logger);
    expect(second.source).toBe("fallback");
    expect(logs.warns.some((message) => message.includes("theme domain unavailable"))).toBe(true);
    second.teardown();
  });
});

describe("storage controller", () => {
  it("uses app and instance scopes and falls back to memory on errors", async () => {
    const calls: string[] = [];
    let failWrites = false;
    install({
      outbox: {},
      storage: {
        getItem: async (key: string) => { calls.push("app.get:" + key); return key === "existing" ? "value" : null; },
        setItem: async (key: string, value: string) => { calls.push("app.set:" + key + "=" + value); if (failWrites) throw new Error("disk full"); },
        removeItem: async (key: string) => { calls.push("app.remove:" + key); },
        instance: {
          getItem: async (key: string) => { calls.push("inst.get:" + key); return "inst-value"; },
          setItem: async (key: string, value: string) => { calls.push("inst.set:" + key + "=" + value); },
          removeItem: async (key: string) => { calls.push("inst.remove:" + key); }
        }
      }
    });
    const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
    const { logger, logs } = makeLogger();
    const storage = new StorageController(caps, logger);
    expect(await storage.getApp("existing")).toBe("value");
    expect(await storage.getInstance("tab")).toBe("inst-value");
    await storage.setApp("pins", "[1]");
    await storage.setInstance("tab", "issues");
    await storage.removeApp("pins");
    await storage.removeInstance("tab");
    expect(calls).toEqual([
      "app.get:existing",
      "inst.get:tab",
      "app.set:pins=[1]",
      "inst.set:tab=issues",
      "app.remove:pins",
      "inst.remove:tab"
    ]);
    failWrites = true;
    await storage.setApp("k", "v");
    expect(storage.degraded).toBe(true);
    expect(await storage.getApp("k")).toBe("v");
    expect(logs.warns.some((message) => message.includes("storage write failed"))).toBe(true);
  });

  it("uses memory when storage domain is absent", async () => {
    const caps = install({ outbox: {} });
    const { logger } = makeLogger();
    const storage = new StorageController(caps, logger);
    await storage.setInstance("selected", "x");
    expect(await storage.getInstance("selected")).toBe("x");
    await storage.removeInstance("selected");
    expect(await storage.getInstance("selected")).toBeNull();
  });
});

describe("config controller", () => {
  it("registers schema, reads normalized values, subscribes, and tears down", async () => {
    const calls: string[] = [];
    let subCb: ((values: unknown) => void) | undefined;
    let schemaCb: ((err: { code: string; error: string }) => void) | undefined;
    let offCalled = false;
    let subClosed = false;
    install({
      outbox: {},
      config: {
        registerSchema: async (schema: Record<string, unknown>, version: number) => { calls.push("register:" + String(version)); expect(schema.title).toBe("NIP-34 Explorer"); },
        get: async () => ({ defaultView: "issues", maxItems: 500, showLegacyReplies: false }),
        subscribe: (cb: (values: unknown) => void) => { subCb = cb; return { close: () => { subClosed = true; } }; },
        openSettings: () => { calls.push("openSettings"); },
        onSchemaError: (cb: (err: { code: string; error: string }) => void) => { schemaCb = cb; return () => { offCalled = true; }; }
      }
    });
    const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
    const { logger, logs } = makeLogger();
    const changes: unknown[] = [];
    const controller = new ConfigController(caps, logger);
    await controller.init((config) => changes.push(config));
    expect(calls).toContain("register:1");
    expect(controller.source).toBe("shell");
    expect(controller.config).toEqual({ defaultView: "issues", maxItems: 200, showLegacyReplies: false });
    expect(controller.warnings.some((warning) => warning.includes("clamped"))).toBe(true);
    expect(logs.warns.some((message) => message.includes("config value normalized"))).toBe(true);
    subCb?.({ defaultView: "bogus", maxItems: 50, showLegacyReplies: true });
    expect(changes).toHaveLength(1);
    expect(controller.config).toEqual({ defaultView: "overview", maxItems: 50, showLegacyReplies: true });
    controller.openSettings();
    expect(calls).toContain("openSettings");
    schemaCb?.({ code: "bad", error: "broken" });
    expect(logs.warns.some((message) => message.includes("config schema error"))).toBe(true);
    controller.teardown();
    expect(subClosed).toBe(true);
    expect(offCalled).toBe(true);
    controller.teardown();
  });
});

describe("identity controller", () => {
  it("reads and subscribes to identity changes", async () => {
    const userA = pk("userA");
    const userB = pk("userB");
    let changeCb: ((pubkey: string) => void) | undefined;
    let closed = false;
    install({
      outbox: {},
      identity: {
        getPublicKey: async () => userA.toUpperCase(),
        onChanged: (cb: (pubkey: string) => void) => { changeCb = cb; return { close: () => { closed = true; } }; }
      }
    });
    const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
    const { logger, logs } = makeLogger();
    const seen: string[] = [];
    const controller = createIdentityController(caps, (pubkey) => seen.push(pubkey), logger);
    await controller.ready;
    expect(controller.pubkey).toBe(userA);
    expect(seen).toEqual([userA]);
    changeCb?.(userB);
    expect(controller.pubkey).toBe(userB);
    changeCb?.("not-hex");
    expect(controller.pubkey).toBe("");
    expect(seen).toEqual([userA, userB, ""]);
    controller.teardown();
    expect(closed).toBe(true);
    expect(logs.warns).toEqual([]);
  });

  it("handles identity read failure", async () => {
    install({
      outbox: {},
      identity: {
        getPublicKey: async () => { throw new Error("locked"); },
        onChanged: () => ({ close: () => undefined })
      }
    });
    const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
    const { logger, logs } = makeLogger();
    const seen: string[] = [];
    const controller = createIdentityController(caps, (pubkey) => seen.push(pubkey), logger);
    await controller.ready;
    expect(controller.pubkey).toBe("");
    expect(seen).toEqual([""]);
    expect(logs.warns.some((message) => message.includes("identity public key read failed"))).toBe(true);
    controller.teardown();
  });

  it("reads normalized follows and stops after teardown", async () => {
    const userA = pk("userA");
    const followed = pk("followed");
    let calls = 0;
    install({
      outbox: {},
      identity: {
        getPublicKey: async () => userA,
        onChanged: () => ({ close: () => undefined }),
        getFollows: async () => {
          calls += 1;
          return [followed.toUpperCase(), "not-hex", followed, 42];
        }
      }
    });
    const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
    const { logger, logs } = makeLogger();
    const controller = createIdentityController(caps, () => undefined, logger);
    await controller.ready;
    expect(await controller.getFollows()).toEqual({ follows: [followed] });
    expect(calls).toBe(1);
    controller.teardown();
    expect(await controller.getFollows()).toEqual({ follows: [] });
    expect(calls).toBe(1);
    expect(logs.warns).toEqual([]);
  });

  it("logs follow read failures without breaking the controller", async () => {
    const userA = pk("userA");
    install({
      outbox: {},
      identity: {
        getPublicKey: async () => userA,
        onChanged: () => ({ close: () => undefined }),
        getFollows: async () => { throw new Error("follows unavailable"); }
      }
    });
    const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
    const { logger, logs } = makeLogger();
    const controller = createIdentityController(caps, () => undefined, logger);
    await controller.ready;
    expect(await controller.getFollows()).toEqual({ follows: [], error: "follows unavailable" });
    expect(logs.warns.some((message) => message.includes("identity follows read failed"))).toBe(true);
    controller.teardown();
  });
});

describe("intent controller", () => {
  it("parses repo/open payloads and validates deliveries", async () => {
    const coordinate = `30617:${pk("alice")}:repo`;
    const naddr = encodeNaddr({ kind: 30617, pubkey: pk("alice"), identifier: "repo" });
    expect(parseRepoOpenPayload({ coordinate })).toEqual({ ok: true, coordinate, source: "coordinate" });
    expect(parseRepoOpenPayload({ naddr })).toEqual({ ok: true, coordinate, source: "naddr" });
    expect(parseRepoOpenPayload({ coordinate: "bad" }).ok).toBe(false);
    expect(parseRepoOpenPayload({ naddr: "npub1bad" }).ok).toBe(false);
    expect(parseRepoOpenPayload(null).ok).toBe(false);
    expect(parseRepoOpenPayload([]).ok).toBe(false);

    let deliveryCb: ((delivery: unknown) => void) | undefined;
    let closed = false;
    install({
      outbox: {},
      intent: {
        onDelivery: (cb: (delivery: unknown) => void) => { deliveryCb = cb; return { close: () => { closed = true; } }; }
      }
    });
    const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
    const { logger, logs } = makeLogger();
    const opened: Array<{ coordinate: string; sender: string }> = [];
    const errors: string[] = [];
    const controller = createIntentController(
      caps,
      (coord, sender) => opened.push({ coordinate: coord, sender }),
      (message) => errors.push(message),
      logger
    );
    deliveryCb?.({ convention: "napplet:repo/open", payload: { coordinate }, sender: pk("bob") });
    deliveryCb?.({ convention: "napplet:repo/open", payload: { naddr }, sender: pk("bob") });
    deliveryCb?.({ convention: "napplet:repo/open", payload: { coordinate: "nope" }, sender: "x" });
    deliveryCb?.({ convention: "napplet:other", payload: {} });
    expect(opened).toEqual([
      { coordinate, sender: pk("bob") },
      { coordinate, sender: pk("bob") }
    ]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Cannot open repository from intent");
    expect(logs.warns.some((message) => message.includes("unsupported convention"))).toBe(true);
    controller.teardown();
    expect(closed).toBe(true);
    deliveryCb?.({ convention: "napplet:repo/open", payload: { coordinate }, sender: pk("bob") });
    expect(opened).toHaveLength(2);
  });

  it("handles missing intent domain and subscription failure", () => {
    const caps = install({ outbox: {} });
    const { logger, logs } = makeLogger();
    const controller = createIntentController(caps, () => undefined, () => undefined, logger);
    expect(controller.available).toBe(false);
    expect(logs.warns.some((message) => message.includes("intent domain unavailable"))).toBe(true);
    const caps2 = install({ outbox: {}, intent: { onDelivery: () => { throw new Error("no intent"); } } });
    const controller2 = createIntentController(caps2, () => undefined, () => undefined, logger);
    expect(logs.warns.some((message) => message.includes("intent delivery subscription failed"))).toBe(true);
    controller2.teardown();
  });
});

describe("external links and avatars", () => {
  it("validates URLs and handles link.open outcomes", async () => {
    const calls: Array<{ url: string; label?: string }> = [];
    let mode: "opened" | "denied" | "throw" = "opened";
    install({
      outbox: {},
      link: {
        open: async (url: string, options: { label?: string }) => {
          calls.push({ url, label: options?.label });
          if (mode === "throw") throw new Error("blocked by shell");
          return { status: mode };
        }
      }
    });
    const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
    const { logger, logs } = makeLogger();
    expect(await openExternalLink("javascript:alert(1)", "Bad", caps, logger)).toMatchObject({ ok: false, fallback: "selectable" });
    expect(calls).toHaveLength(0);
    expect(logs.warns.some((message) => message.includes("blocked external link"))).toBe(true);
    expect(await openExternalLink("https://example.com/path", "Example", caps, logger)).toEqual({ ok: true, fallback: "none" });
    expect(calls[0]).toEqual({ url: "https://example.com/path", label: "Example" });
    mode = "denied";
    expect(await openExternalLink("https://example.com", "Example", caps, logger)).toMatchObject({ ok: false, fallback: "none" });
    mode = "throw";
    expect(await openExternalLink("https://example.com", "Example", caps, logger)).toMatchObject({ ok: false, fallback: "selectable" });
  });

  it("loads bounded image avatars through the resource domain with fallbacks", async () => {
    const calls: string[] = [];
    let blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    let shouldThrow = false;
    install({
      outbox: {},
      resource: {
        bytes: async (url: string) => {
          calls.push(url);
          if (shouldThrow) throw new Error("fetch failed");
          return blob;
        }
      }
    });
    const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
    const { logger, logs } = makeLogger();
    const createObjectUrl = () => "blob:mock-avatar";
    expect(await loadAvatarObjectUrl("https://example.com/a.png", { caps, logger, createObjectUrl })).toBe("blob:mock-avatar");
    expect(calls).toEqual(["https://example.com/a.png"]);
    blob = new Blob([new Uint8Array(1536 * 1024 + 1)], { type: "image/png" });
    expect(await loadAvatarObjectUrl("https://example.com/big.png", { caps, logger, createObjectUrl })).toBeUndefined();
    blob = new Blob(["<svg></svg>"], { type: "image/svg+xml" });
    expect(await loadAvatarObjectUrl("https://example.com/x.svg", { caps, logger, createObjectUrl })).toBeUndefined();
    blob = new Blob(["hello"], { type: "text/plain" });
    expect(await loadAvatarObjectUrl("https://example.com/x.txt", { caps, logger, createObjectUrl })).toBeUndefined();
    blob = new Blob([new Uint8Array([1])], { type: "image/jpeg" });
    shouldThrow = true;
    expect(await loadAvatarObjectUrl("https://example.com/err.jpg", { caps, logger, createObjectUrl })).toBeUndefined();
    expect(logs.warns.some((message) => message.includes("avatar fetch failed"))).toBe(true);
    const callsBefore = calls.length;
    expect(await loadAvatarObjectUrl("ftp://example.com/a.png", { caps, logger, createObjectUrl })).toBeUndefined();
    expect(calls.length).toBe(callsBefore);
  });
});

describe("ExplorerSession", () => {
  it("tears down tracked resources idempotently", () => {
    const { logger, logs } = makeLogger();
    const revoked: string[] = [];
    const session = new ExplorerSession({ logger, revokeObjectUrl: (url) => revoked.push(url) });
    let closed = 0;
    let killed = 0;
    let cleaned = 0;
    let removed = 0;
    const target = {
      addEventListener: () => undefined,
      removeEventListener: () => { removed += 1; }
    };
    session.trackSubscription({ close: () => { closed += 1; } });
    session.trackTimer(setTimeout(() => undefined, 10_000));
    session.trackObjectUrl("blob:one");
    session.trackTween({ kill: () => { killed += 1; } });
    session.addListener(target, "click", () => undefined);
    session.addCleanup(() => { cleaned += 1; });
    const generation = session.nextGeneration();
    expect(session.isCurrent(generation)).toBe(true);
    expect(session.isTornDown).toBe(false);
    session.teardown();
    expect(session.isTornDown).toBe(true);
    expect(session.isCurrent(generation)).toBe(false);
    expect(closed).toBe(1);
    expect(killed).toBe(1);
    expect(cleaned).toBe(1);
    expect(removed).toBe(1);
    expect(revoked).toEqual(["blob:one"]);
    session.teardown();
    expect(closed).toBe(1);
    expect(cleaned).toBe(1);
    const lateClosed: string[] = [];
    session.trackSubscription({ close: () => lateClosed.push("closed") });
    expect(lateClosed).toEqual(["closed"]);
    session.trackTween({ kill: () => lateClosed.push("killed") });
    expect(lateClosed).toEqual(["closed", "killed"]);
    session.trackObjectUrl("blob:late");
    expect(revoked).toEqual(["blob:one", "blob:late"]);
    expect(logs.warns).toEqual([]);
  });

  it("runs timers only while alive and logs cleanup errors", async () => {
    const { logger, logs } = makeLogger();
    const session = new ExplorerSession({ logger, revokeObjectUrl: () => undefined });
    let ran = 0;
    session.setTimeout(() => { ran += 1; }, 0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ran).toBe(1);
    session.addCleanup(() => { throw new Error("cleanup boom"); });
    session.trackSubscription({ close: () => { throw new Error("close boom"); } });
    session.teardown();
    expect(logs.warns.some((message) => message.includes("cleanup failed during teardown"))).toBe(true);
    expect(logs.warns.some((message) => message.includes("failed to close subscription"))).toBe(true);
    let afterRan = false;
    session.setTimeout(() => { afterRan = true; }, 0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(afterRan).toBe(false);
  });
});

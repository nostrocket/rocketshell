import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import type { LinkIdentity, LinkPromptChoice, LinkPromptContext, ResourcePolicy, UploadConsentChoice, UploadConsentContext } from "@platform/host-services";
import type { LinkPolicy } from "@platform/host-services";

export interface TraceHeader {
  readonly config?: Record<string, unknown>;
  readonly host?: Record<string, unknown>;
  readonly restore?: unknown;
}

export interface FormalTrace {
  readonly name: string;
  readonly header: TraceHeader;
  readonly inputs: readonly Record<string, unknown>[];
  readonly outputs: readonly { readonly step: number; readonly outputs: readonly Record<string, unknown>[] }[];
}

const TRACE_ROOT = new URL("../../../tests/formal/traces/", import.meta.url);

export function loadFormalTrace(name: string): FormalTrace {
  const read = (suffix: string): string =>
    readFileSync(fileURLToPath(new URL(name + suffix, TRACE_ROOT)), "utf8");
  const inputLines = read(".in.ndjson").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
  const outputLines = read(".out.ndjson").trim().split("\n").map((line) => JSON.parse(line) as { step: number; outputs: Record<string, unknown>[] });
  const [header, ...inputs] = inputLines;
  if (!header) throw new Error("Trace has no header: " + name);
  return { name, header: header as TraceHeader, inputs, outputs: outputLines };
}

export function traceCreateManifest(trace: FormalTrace): {
  readonly dTag: string;
  readonly artifactHash: string;
  readonly publisher: string;
  readonly eventId: string;
} {
  const create = trace.inputs.find((input) => input.t === "create");
  const manifest = create?.manifest as { readonly pubkey?: string; readonly id?: string; readonly tags?: readonly (readonly string[])[] } | undefined;
  if (!manifest?.tags) throw new Error("Trace has no create manifest: " + trace.name);
  const tag = (name: string): string | undefined => manifest.tags?.find((entry) => entry[0] === name)?.[1];
  const dTag = tag("d");
  const artifactHash = tag("x");
  if (!dTag || !artifactHash) throw new Error("Trace manifest lacks d/x: " + trace.name);
  return { dTag, artifactHash, publisher: manifest.pubkey ?? "", eventId: manifest.id ?? "" };
}

/** The exposed domain list expected by the pinned formal shell model. */
export const FORMAL_EXPOSED_DOMAINS = [
  "shell", "intent", "inc", "theme", "identity", "relay", "storage", "keys", "media", "notify",
  "resource", "config", "upload", "value", "outbox", "cvm", "link", "pow", "display"
] as const;

export interface FormalHarnessOptions {
  readonly identity?: { readonly dTag: string; readonly artifactHash: string };
  readonly discoveryRelays?: readonly string[];
  readonly readRelays?: readonly string[];
  readonly writeRelays?: readonly string[];
  readonly connectAccount?: boolean;
  readonly storageQuota?: number;
  readonly resourcePolicy?: Partial<ResourcePolicy>;
  readonly linkIdentity?: LinkIdentity | ((windowId: string) => LinkIdentity | undefined | Promise<LinkIdentity | undefined>);
  readonly linkPrompt?: (context: LinkPromptContext) => LinkPromptChoice | Promise<LinkPromptChoice>;
  readonly openExternal?: (url: URL) => boolean;
  readonly uploadServers?: readonly string[];
  readonly uploadConsent?: (context: UploadConsentContext) => UploadConsentChoice | Promise<UploadConsentChoice>;
  readonly outboxConsent?: boolean | ((context: unknown) => boolean | Promise<boolean>);
  readonly uploadForeign?: typeof fetch;
}

export interface FormalHarnessControls {
  linkPromptChoice: LinkPromptChoice;
  uploadConsentChoice: UploadConsentChoice;
  outboxConsentAllowed: boolean;
  readonly openedExternal: string[];
  readonly linkPrompts: LinkPromptContext[];
  readonly uploadConsents: UploadConsentContext[];
  readonly outboxConsents: unknown[];
}

export interface FormalHarness {
  readonly engine: typeof import("@platform/nostr-engine");
  readonly decisionHelper: typeof import("../src/napplet-message-filter.js");
  readonly adapters: typeof import("@platform/kehto-adapters");
  readonly hostServices: typeof import("@platform/host-services");
  readonly shellModule: typeof import("@kehto/shell");
  readonly shell: import("@kehto/shell").ShellBridge;
  readonly runtime: import("@kehto/shell").ShellBridge["runtime"];
  readonly originRegistry: typeof import("@kehto/shell").originRegistry;
  readonly adapter: ReturnType<typeof import("@platform/kehto-adapters").createPlatformShellAdapter>;
  readonly controls: FormalHarnessControls;
  readonly windowId: string;
  readonly source: Record<string, unknown>;
  readonly messages: unknown[];
  readonly revocations: import("@kehto/shell").NappletRevocation[];
  readonly boundPorts: MessagePort[];
  bindPort(): Promise<MessagePort>;
  helloWithPort(port: MessagePort): void;
  send(message: unknown): void;
  clearMessages(): void;
  waitForMessage<T = Record<string, unknown>>(predicate: (message: Record<string, unknown>) => boolean, timeoutMs?: number): Promise<T>;
  waitForRevocation(predicate?: (revocation: import("@kehto/shell").NappletRevocation) => boolean, timeoutMs?: number): Promise<import("@kehto/shell").NappletRevocation>;
  setUser(pubkey: string): void;
  sessionEntry(): import("@kehto/shell").SessionEntry | undefined;
  setStorageQuota(bytes: number): void;
  close(): void;
}

export const WINDOW_ID = "window-1";

function defaultIdentity(): { dTag: string; artifactHash: string } {
  return { dTag: "my-napplet", artifactHash: "a".repeat(64) };
}

/**
 * Build a live shell bridge + host/runtime path for trace replay. Only external
 * boundaries (network transports, prompts, account identity) are replaced; the
 * NIP-5D port transport, runtime dispatch, ACL, and registered services are
 * the real platform implementations.
 */
export async function createFormalHarness(options: FormalHarnessOptions = {}): Promise<FormalHarness> {
  vi.resetModules();
  const engine = await import("@platform/nostr-engine");
  const adapters = await import("@platform/kehto-adapters");
  const hostServices = await import("@platform/host-services");
  const shellModule = await import("@kehto/shell");
  const decisionHelper = await import("../src/napplet-message-filter.js");
  const { createShellBridge, originRegistry } = shellModule;
  const identity = options.identity ?? defaultIdentity();

  if (options.connectAccount !== false) await engine.accounts.connectEphemeral();

  const readRelays = options.readRelays ?? ["wss://relay.example.com"];
  const writeRelays = options.writeRelays ?? ["wss://relay.example.com"];
  const discoveryRelays = options.discoveryRelays ?? [];
  const controls: FormalHarnessControls = {
    linkPromptChoice: "deny",
    uploadConsentChoice: "deny",
    outboxConsentAllowed: true,
    openedExternal: [],
    linkPrompts: [],
    uploadConsents: [],
    outboxConsents: []
  };
  const messages: unknown[] = [];
  const revocations: Array<import("@kehto/shell").NappletRevocation> = [];
  const waiters = new Set<() => void>();
  const revocationWaiters = new Set<() => void>();
  let boundPort: MessagePort | undefined;
  const source: Record<string, unknown> = {};

  originRegistry.register(source as unknown as Window, WINDOW_ID, {
    dTag: identity.dTag,
    aggregateHash: identity.artifactHash
  });
  originRegistry.setEnvironment(source as unknown as Window, {
    capabilities: { domains: [...FORMAL_EXPOSED_DOMAINS] },
    services: ["outbox", "config", "resource", "intent", "link", "upload"]
  });

  const adapter = adapters.createPlatformShellAdapter({
    discoveryRelays,
    readRelays,
    writeRelays,
    createWindow: () => null,
    intentAvailable: () => true,
    linkAvailable: () => true,
    advertisedServices: ["outbox", "config", "resource", "intent", "link"],
    filterNappletMessage: (windowId, message) => decisionHelper.decideNappletMessage(windowId, message, {
      admissionDecision: "dispatch",
      postToNapplet: (targetWindowId, outbound) => originRegistry.postToNapplet(targetWindowId, outbound)
    }),
    onNappletRevoked: (revocation) => {
      revocations.push(revocation);
      for (const wake of revocationWaiters) wake();
    }
  });
  // Platform's shell-owned outbound wire projection.
  const originalPost = originRegistry.postToNapplet.bind(originRegistry);
  originRegistry.postToNapplet = (windowId, message) => originalPost(windowId, adapters.normalizeOutboundNappletMessage(message));

  const shell = createShellBridge(adapter);
  const runtime = shell.runtime;

  const core = adapters.registerCoreServices(shell, {
    discoveryRelays,
    directReadRelays: readRelays,
    directWriteRelays: writeRelays,
    requestOutboxPublishConsent: async (context) => {
      controls.outboxConsents.push(context);
      if (typeof options.outboxConsent === "function") return options.outboxConsent(context);
      if (typeof options.outboxConsent === "boolean") return options.outboxConsent;
      return controls.outboxConsentAllowed;
    }
  });

  const hostCore = hostServices.registerCoreHostServices(runtime, {
    openSettings() {},
    resolveConfigScope: (windowId) => windowId === WINDOW_ID
      ? `${engine.accounts.publicKey || "signed-out"}:${identity.dTag}:${identity.artifactHash}`
      : windowId
  });

  hostServices.registerResourceService(runtime, {
    allowHttpLocalhost: false,
    getBlossomServers: () => options.uploadServers ?? ["https://blossom.example.com"],
    ...options.resourcePolicy
  });

  const linkIdentity = options.linkIdentity;
  const fallbackLinkIdentity: LinkIdentity = {
    title: identity.dTag, catalogId: identity.dTag, artifactHash: identity.artifactHash
  };
  const getLinkIdentity: NonNullable<LinkPolicy["getIdentity"]> = typeof linkIdentity === "function"
    ? (windowId) => linkIdentity(windowId)
    : () => linkIdentity ?? fallbackLinkIdentity;
  const linkPolicy: LinkPolicy = {
    allowHttpLocalhost: false,
    openExternal: (url) => {
      if (options.openExternal) return options.openExternal(url);
      controls.openedExternal.push(url.href);
      return true;
    },
    prompt: async (context) => {
      controls.linkPrompts.push(context);
      return options.linkPrompt ? options.linkPrompt(context) : controls.linkPromptChoice;
    },
    getIdentity: getLinkIdentity
  };
  hostServices.registerLinkService(runtime, linkPolicy);

  const uploadServers = options.uploadServers ?? ["https://blossom.example.com"];
  hostServices.registerUploadService(runtime, {
    blossomServers: [...uploadServers],
    signEvent: (template) => engine.accounts.sign(template),
    getSigningPubkey: () => engine.accounts.publicKey || undefined,
    ...(options.uploadForeign ? { fetch: options.uploadForeign } : {}),
    maxBytes: 64 * 1024 * 1024,
    scopeKey: (windowId) => windowId === WINDOW_ID ? identity.dTag + ":" + identity.artifactHash : windowId,
    getIdentity: () => ({ title: identity.dTag, catalogId: identity.dTag, artifactHash: identity.artifactHash }),
    requestConsent: async (context) => {
      controls.uploadConsents.push(context);
      return options.uploadConsent ? options.uploadConsent(context) : controls.uploadConsentChoice;
    }
  });

  const harness: FormalHarness = {
    engine, adapters, hostServices, shellModule, decisionHelper, shell, runtime, originRegistry, adapter, controls,
    windowId: WINDOW_ID, source, messages, revocations, boundPorts: [],
    async bindPort() {
      const channel = new MessageChannel();
      const nappletPort = channel.port1;
      const shellPort = channel.port2;
      boundPort = nappletPort;
      harness.boundPorts.push(nappletPort);
      nappletPort.onmessage = (event: MessageEvent) => {
        messages.push(event.data);
        for (const wake of waiters) wake();
      };
      nappletPort.start?.();
      shell.handleMessage({ source, origin: "null", data: { type: "napplet.hello" }, ports: [shellPort] } as unknown as MessageEvent);
      if (!runtime.sessionRegistry.getEntryByWindowId(WINDOW_ID)) throw new Error("Hello did not bind a session");
      if (options.storageQuota !== undefined) harness.setStorageQuota(options.storageQuota);
      return nappletPort;
    },
    helloWithPort(port: MessagePort) {
      shell.handleMessage({ source, origin: "null", data: { type: "napplet.hello" }, ports: [port] } as unknown as MessageEvent);
    },
    send(message: unknown) {
      if (!boundPort) throw new Error("Port is not bound");
      boundPort.postMessage(message);
    },
    clearMessages() { messages.length = 0; },
    waitForMessage<T = Record<string, unknown>>(predicate: (message: Record<string, unknown>) => boolean, timeoutMs = 3_000): Promise<T> {
      return new Promise((resolve, reject) => {
        const check = (): boolean => {
          const found = messages.find((message) => typeof message === "object" && message !== null && predicate(message as Record<string, unknown>));
          if (!found) return false;
          cleanup();
          resolve(found as T);
          return true;
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error(`Timed out waiting for message; received: ${JSON.stringify(messages)}`));
        }, timeoutMs);
        const wake = (): void => { check(); };
        const cleanup = (): void => { clearTimeout(timer); waiters.delete(wake); };
        waiters.add(wake);
        check();
      });
    },
    waitForRevocation(predicate = () => true, timeoutMs = 3_000) {
      return new Promise((resolve, reject) => {
        const check = (): boolean => {
          const found = revocations.find(predicate);
          if (!found) return false;
          cleanup();
          resolve(found);
          return true;
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error("Timed out waiting for revocation"));
        }, timeoutMs);
        const wake = (): void => { check(); };
        const cleanup = (): void => { clearTimeout(timer); revocationWaiters.delete(wake); };
        revocationWaiters.add(wake);
        check();
      });
    },
    setUser(pubkey: string) {
      shell.publishIdentityChanged(pubkey);
    },
    sessionEntry() {
      return runtime.sessionRegistry.getEntryByWindowId(WINDOW_ID);
    },
    setStorageQuota(bytes: number) {
      runtime.aclState.setStateQuota("", identity.dTag, identity.artifactHash, bytes);
    },
    close() {
      for (const port of harness.boundPorts) {
        try { port.close(); } catch { /* already closed */ }
      }
      try { originRegistry.unregister(WINDOW_ID); } catch { /* already unregistered */ }
      core.close();
      hostCore.close();
      shell.destroy();
      adapter.close();
      engine.shutdownNostrServices();
    }
  };
  return harness;
}

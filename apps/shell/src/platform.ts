import { createShellBridge, originRegistry, type ShellBridge } from "@kehto/shell";
import { createHostAuditTrail, createIntentPreferenceStore, createLinkDecisionStore, createOutboxPublishAllowanceStore, createShellSettingsStore, createStorageConfigStore, createUploadAllowanceStore, registerCoreHostServices, registerIntentService, registerLinkService, registerResourceService, registerUploadService, seedShellRelays, type ShellSettings, type ShellSettingsStore } from "@platform/host-services";
import { createManifestResolver, createPermissionPrincipal, createPlatformPermissionAdapter, createPlatformShellAdapter, createRelayConfiguration, normalizeOutboundNappletMessage, registerCoreServices, toKehtoOriginIdentity, type PlatformRelayConfiguration } from "@platform/kehto-adapters";
import { IndexedDbPackageStore, NappletWindowManager, installRemotePackage, type CreateWindowOptions, type PackageStore, type WindowBridge, type WindowIdentity } from "@platform/napplet-gateway";
import { computeCatalogId, verifyManifestEvent } from "@platform/napplet-manifest";
import {
  MAILBOX_LIST_KIND, accounts, blossomServers$, createAccountListEditor, eventStore, fallbackBlossomServers$,
  fallbackLookupRelays$, fallbackRelays$, publisher, relayListPublishTargets, relayPolicy,
  shutdownNostrServices, startNostrPersistence, telemetry, type AccountListEditor
} from "@platform/nostr-engine";
import type { Subscription } from "rxjs";
import { REQUIRED_DOMAINS, type PlatformMetricRecord } from "@project/platform-nap-contract";
import { installFixture } from "./fixture.js";
import { openNappletSettingsModal } from "./napplet-settings-modal.js";
import { openLinkPrompt } from "./link-prompt.js";
import { openUploadConsent } from "./upload-consent.js";
import { openOutboxConsent } from "./outbox-consent.js";
import { decideNappletMessage } from "./napplet-message-filter.js";
import { createReadyRegistry } from "./ready-registry.js";
import { coordinateServiceWorkerUpdates, recordWorkerProtocolFailure } from "./service-worker-update.js";
import { PlatformMetadataStore } from "./platform-metadata.js";
import { resolveNappletDomains } from "./domain-environment.js";
import { dockLauncherFromManifest, type DockLauncher } from "./dock-launchers.js";
import { installBuiltInNapplets } from "./built-in-napplets.js";
import { createNappletConsoleStore, type NappletConsoleStore } from "./napplet-console-store.js";
import { settleServiceWorkerStartup } from "./service-worker-startup.js";
import type { OpenProgressEvent, OpenStage } from "./verification-steps.js";
import { addRemovedAppId, clearRemovedAppIds, installedAppFromRecord, readRemovedAppIds, type InstalledAppInfo } from "./installed-apps.js";

declare const __SHELL_BUILD_ID__: string;

/** wss://hypergolic.lol is the NOSTROCKET relay (strfry); it serves Nostrocket protocol kinds plus selected standard kinds. */
const HYPERGOLIC_RELAY = "wss://hypergolic.lol";
const DEFAULT_DISCOVERY_RELAYS = ["wss://purplepag.es", "wss://relay.damus.io", "wss://nos.lol", HYPERGOLIC_RELAY] as const;
const DEFAULT_NETWORK_RELAYS = ["wss://relay.damus.io", "wss://nos.lol", "wss://bucket.coracle.social", HYPERGOLIC_RELAY] as const;
/** Relays added after settings may already have been persisted; applied once to old saved lists. */
const SEEDED_DEFAULT_RELAYS = [HYPERGOLIC_RELAY] as const;
const DEFAULT_BLOSSOM_SERVERS = ["https://blossom.primal.net"] as const;
const MAX_MEDIA_BYTES = 64 * 1024 * 1024;

const interposedRegistries = new WeakSet<object>();

/** Shell-owned outbound wire projection for dependency gaps (RL-04, ST-03). */
function installOutboundInterposition(): void {
  if (interposedRegistries.has(originRegistry)) return;
  interposedRegistries.add(originRegistry);
  const originalPost = originRegistry.postToNapplet.bind(originRegistry);
  originRegistry.postToNapplet = (windowId, message) => originalPost(windowId, normalizeOutboundNappletMessage(message));
}

/** Seed values for a first run; from then on the settings panel owns these lists. */
export const DEFAULT_SHELL_SETTINGS: ShellSettings = {
  theme: "system",
  backupRelays: [...DEFAULT_NETWORK_RELAYS],
  lookupRelays: [...DEFAULT_DISCOVERY_RELAYS],
  backupBlossomServers: [...DEFAULT_BLOSSOM_SERVERS],
  allowInsecureHttp: false
};

class BrowserWindowBridge implements WindowBridge {
  readonly #ready = createReadyRegistry();
  readonly #admissions = new Map<string, "pending" | "ready" | "failed">();
  readonly #domains = new Map<string, readonly string[]>();
  constructor(
    private readonly shell: ShellBridge,
    private readonly packageStore: PackageStore,
    private readonly wiredDomains: ReadonlySet<string>,
    private readonly wiredServices: ReadonlySet<string>,
    private readonly consoleStore: NappletConsoleStore,
    private readonly onRevoked: (windowId: string) => void
  ) {}
  async register(identity: WindowIdentity): Promise<void> {
    const installation = await this.packageStore.getActive(identity.catalogId);
    const manifest = installation?.manifest;
    const permissionPrincipal = createPermissionPrincipal({
      kind: identity.kind,
      catalogId: identity.catalogId,
      artifactHash: identity.artifactHash,
      provenanceType: installation?.provenance.type === "remote" ? "remote" : "local",
      ...(manifest?.pubkey !== undefined ? { pubkey: manifest.pubkey } : {}),
      ...(manifest?.eventId !== undefined ? { eventId: manifest.eventId } : {}),
      ...(identity.dTag !== undefined ? { dTag: identity.dTag } : {})
    });
    // Explicit Kehto boundary mapping: its origin registry names the opaque
    // catalog identifier "dTag" and the verified artifact hash "aggregateHash".
    const boundary = toKehtoOriginIdentity({ catalogId: identity.catalogId, artifactHash: identity.artifactHash });
    originRegistry.register(identity.source, identity.windowId, {
      dTag: boundary.dTag,
      aggregateHash: boundary.aggregateHash,
      permissionPrincipal
    });
    const resolved = resolveNappletDomains(identity, this.wiredDomains);
    if (resolved.missingRequiredDomains.length > 0) {
      throw new Error(`Missing required Napplet domains: ${resolved.missingRequiredDomains.join(", ")}`);
    }
    originRegistry.setEnvironment(identity.source, {
      capabilities: { domains: resolved.exposedDomains },
      services: resolved.exposedDomains.filter((domain) => this.wiredServices.has(domain))
    });
    this.#domains.set(identity.windowId, resolved.exposedDomains);
    this.#ready.register(identity.windowId);
  }
  /** Establish the runtime permission session before any deferred envelope is dispatched. */
  admit(windowId: string): void {
    if (this.#admissions.has(windowId)) return;
    const permissions = this.shell.runtime.permissions;
    if (!permissions) {
      this.#admissions.set(windowId, "ready");
      return;
    }
    const domains = this.#domains.get(windowId) ?? [];
    this.#admissions.set(windowId, "pending");
    void permissions.admit(windowId, { available: domains, required: domains, optional: [] }).then((admission) => {
      if (this.#admissions.get(windowId) !== "pending") return;
      if (admission.status !== "admitted") {
        this.#admissions.set(windowId, "failed");
        console.warn("[shell] Napplet permission admission failed", { windowId, status: admission.status });
        return;
      }
      this.#admissions.set(windowId, "ready");
      this.shell.releaseDeferred(windowId);
    }).catch((error: unknown) => {
      if (this.#admissions.get(windowId) !== "pending") return;
      this.#admissions.set(windowId, "failed");
      console.warn("[shell] Napplet permission admission failed", { windowId, error });
    });
  }
  messageDecision(windowId: string): "dispatch" | "defer" | "drop" {
    const status = this.#admissions.get(windowId);
    if (status === "ready") return "dispatch";
    if (status === "failed") return "drop";
    return "defer";
  }
  waitUntilReady(identity: WindowIdentity): Promise<void> {
    return this.#ready.wait(identity.windowId);
  }
  observeFrame(iframe: HTMLIFrameElement, windowId: string): () => void {
    return this.shell.observeFrame(iframe, windowId);
  }
  receiveNappletMessage(windowId: string, message: { readonly type?: string }): void {
    // NAP-SHELL readiness arrives on the bound NIP-5D port, not window message.
    if (message?.type === "shell.ready") this.#ready.resolve(windowId);
  }
  handleRevoked(windowId: string): void {
    this.#ready.remove(windowId);
    this.#admissions.delete(windowId);
    this.#domains.delete(windowId);
    this.consoleStore.remove(windowId);
    this.onRevoked(windowId);
  }
  unregister(windowId: string): void {
    this.#ready.remove(windowId);
    this.#admissions.delete(windowId);
    this.#domains.delete(windowId);
    this.consoleStore.remove(windowId);
    try { this.shell.revokeNapplet(windowId, "host"); } catch { /* already revoked */ }
    this.shell.runtime.destroyWindow(windowId);
    this.shell.runtime.sessionRegistry.unregister(windowId);
    originRegistry.unregister(windowId);
  }
}

export interface ShellNotification {
  readonly tone: "info" | "success" | "error";
  readonly message: string;
}

export interface BrowserPlatformOptions {
  readonly onNotification?: (notification: ShellNotification) => void;
}

export interface OpenInstallOptions {
  readonly onProgress?: (event: OpenProgressEvent) => void;
}

export interface BrowserPlatform {
  readonly windows: NappletWindowManager;
  readonly nappletConsole: NappletConsoleStore;
  connectExtension(): Promise<string>;
  connectEphemeral(): Promise<string>;
  isEphemeralIdentity(): boolean;
  signOut(): void;
  dockLaunchers(): Promise<readonly DockLauncher[]>;
  installedApps(): Promise<readonly InstalledAppInfo[]>;
  installAndOpen(coordinate: string, options?: OpenInstallOptions): Promise<{ readonly catalogId: string; readonly title: string; readonly windowId: string }>;
  openInstalled(catalogId: string, options?: CreateWindowOptions): Promise<{ readonly catalogId: string; readonly title: string; readonly windowId: string }>;
  /** Removes an active installation and closes its windows; built-ins can be restored later. */
  removeInstalled(catalogId: string): Promise<void>;
  /** Reinstalls built-in apps that were removed through the preferences UI. */
  restoreBuiltInApps(): Promise<void>;
  /** Subscribes to install/remove changes for launcher and palette refreshes. */
  onInstallationsChanged(listener: () => void): () => void;
  destroyWindow(windowId: string): void;
  authenticatedWindowIds(): readonly string[];
  telemetrySnapshot(): readonly PlatformMetricRecord[];
  /** Locally persisted shell preferences: theme plus the backup relay and media-server lists. */
  readonly settings: ShellSettingsStore;
  /** Live relay tiers the platform reads, writes and discovers through. */
  readonly relays: PlatformRelayConfiguration;
  /** Reads and publishes the account's own NIP-65 and BUD-03 lists. */
  readonly accountLists: AccountListEditor;
  /** Broadcasts the resolved theme to open napplets over the NAP bridge. */
  publishTheme(theme: { readonly background: string; readonly text: string; readonly primary: string }): void;
  /** Delivers a restored intent to a napplet over its NIP-5D port. */
  deliverIntent(windowId: string, launch: { readonly sender: string; readonly convention: string; readonly payload?: unknown }): boolean;
  close(): Promise<void>;
}

export async function createBrowserPlatform(container: HTMLElement, options: BrowserPlatformOptions = {}): Promise<BrowserPlatform> {
  installOutboundInterposition();
  const settings = createShellSettingsStore(localStorage, DEFAULT_SHELL_SETTINGS);
  seedShellRelays(localStorage, settings, SEEDED_DEFAULT_RELAYS);
  // Settle the service worker before touching IndexedDB. An older active worker
  // may still hold the previous package schema and would block an upgrade until
  // the updated worker takes over and the page reloads.
  if (!("serviceWorker" in navigator)) throw new Error("Service workers unavailable");
  const expectedWorkerBuildId = import.meta.env.DEV
    ? await fetch(`${import.meta.env.BASE_URL}shell-build-id.json`, { cache: "no-store" }).then(async (response) => {
      if (!response.ok) throw new Error(`Service worker identity unavailable: ${response.status}`);
      const value: unknown = await response.json();
      if (!value || typeof value !== "object" || !("buildId" in value) || typeof value.buildId !== "string") throw new Error("Service worker identity is invalid");
      return value.buildId;
    })
    : __SHELL_BUILD_ID__;
  const workerUrl = `${import.meta.env.BASE_URL}service-worker.js?build=${encodeURIComponent(expectedWorkerBuildId)}`;
  const registration = await navigator.serviceWorker.register(workerUrl, {
    scope: import.meta.env.BASE_URL,
    type: "module",
    updateViaCache: "none"
  });
  const onWorkerMessage = (event: MessageEvent): void => { recordWorkerProtocolFailure(event.data, telemetry); };
  navigator.serviceWorker.addEventListener("message", onWorkerMessage);
  if (await settleServiceWorkerStartup(registration, navigator.serviceWorker, expectedWorkerBuildId) === "reload") {
    location.reload();
    return new Promise<BrowserPlatform>(() => {});
  }
  const metadataStore = await PlatformMetadataStore.open();
  const packageStore = await IndexedDbPackageStore.open();
  const persistence = await startNostrPersistence();
  const initial = settings.get();
  const relayConfiguration = createRelayConfiguration(relayPolicy, {
    discovery: [...initial.lookupRelays], super: [...initial.backupRelays], outbox: [...initial.backupRelays]
  });
  // Live references into the configuration: consumers below re-read them as the settings panel edits.
  const discoveryRelays = relayConfiguration.values("discovery");
  const readRelays = relayConfiguration.values("super");
  const writeRelays = relayConfiguration.values("outbox");
  let windows: NappletWindowManager | undefined;
  let windowBridge: BrowserWindowBridge | undefined;
  let pushInitialState: (windowId: string) => void = () => {};
  const audit = createHostAuditTrail({ telemetry: telemetry });
  const adapter = createPlatformShellAdapter({
    discoveryRelays, readRelays, writeRelays, relayConfiguration,
    createWindow: () => null,
    intentAvailable: () => windows !== undefined,
    linkAvailable: () => true,
    advertisedServices: ["outbox", "config", "resource", "intent", "link"],
    onAclCheck: (event) => audit.recordAcl(event),
    onUnroutedMessage: (info) => audit.recordUnrouted(info),
    permissions: createPlatformPermissionAdapter(),
    filterNappletMessage: (windowId, message) => decideNappletMessage(windowId, message, {
      admissionDecision: windowBridge?.messageDecision(windowId) ?? "defer",
      postToNapplet: (targetWindowId, outbound) => originRegistry.postToNapplet(targetWindowId, outbound)
    }),
    onNappletMessage: (windowId, message) => {
      windowBridge?.admit(windowId);
      windowBridge?.receiveNappletMessage(windowId, message);
      pushInitialState(windowId);
    },
    onNappletRevoked: (revocation) => windowBridge?.handleRevoked(revocation.windowId)
  });
  const shell = createShellBridge(adapter);
  const broadcastToDomain = (domain: string, envelope: unknown): void => {
    for (const windowId of windows?.listWindowIds() ?? []) {
      const managed = windows?.findByWindowId(windowId);
      if (!managed?.identity.exposedDomains.includes(domain)) continue;
      originRegistry.postToNapplet(windowId, envelope);
    }
  };
  const broadcastToWindow = (windowId: string, domain: string, envelope: unknown): void => {
    const managed = windows?.findByWindowId(windowId);
    if (!managed?.identity.exposedDomains.includes(domain)) return;
    originRegistry.postToNapplet(windowId, envelope);
  };
  const resolveRequester = async (windowId: string) => {
    const identity = windows?.findByWindowId(windowId)?.identity;
    if (!identity) return undefined;
    const record = await packageStore.getActive(identity.catalogId).catch(() => undefined);
    const author = record && "pubkey" in record.manifest && typeof record.manifest.pubkey === "string"
      ? record.manifest.pubkey : undefined;
    return {
      ...(record?.manifest.title ? { title: record.manifest.title } : identity.dTag ? { title: identity.dTag } : {}),
      catalogId: identity.catalogId,
      artifactHash: identity.artifactHash,
      ...(author ? { author } : {})
    };
  };
  const outboxAllowances = createOutboxPublishAllowanceStore(localStorage);
  const outboxScopeKey = (windowId: string): string => {
    const identity = windows?.findByWindowId(windowId)?.identity;
    return identity ? identity.catalogId + ":" + identity.artifactHash : windowId;
  };
  const coreServices = registerCoreServices({
    runtime: shell.runtime,
    publishIdentityChanged: (pubkey) => broadcastToDomain("identity", { type: "identity.changed", pubkey })
  }, {
    discoveryRelays, directReadRelays: readRelays, directWriteRelays: writeRelays, relayConfiguration,
    requestOutboxPublishConsent: async (context) => {
      const scope = outboxScopeKey(context.windowId);
      if (outboxAllowances.has(scope)) return true;
      const requester = await resolveRequester(context.windowId);
      const choice = await openOutboxConsent({
        ...context,
        ...(requester === undefined ? {} : { requester })
      }, window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      if (choice === "allow-napplet") outboxAllowances.allow(scope);
      return choice !== "deny";
    }
  });
  const settingsOpenTimes = new Map<string, number>();
  let closeNappletSettings: (() => void) | undefined;
  const hostServices = registerCoreHostServices(shell.runtime, {
    openSettings: (windowId, section, context) => {
      const identity = windows?.findByWindowId(windowId)?.identity;
      if (!identity) return;
      // Honor openSettings only for the focused napplet and rate-limit repeats.
      if (windows?.focusedWindowId !== windowId) return;
      const now = Date.now();
      if (now - (settingsOpenTimes.get(windowId) ?? 0) < 1_000) return;
      settingsOpenTimes.set(windowId, now);
      void packageStore.getActive(identity.catalogId).then((record) => {
        closeNappletSettings?.();
        closeNappletSettings = openNappletSettingsModal({
          title: record?.manifest.title ?? identity.dTag ?? identity.catalogId,
          schema: context.schema as unknown as Record<string, unknown>,
          values: context.values,
          ...(section === undefined ? {} : { section }),
          commit: context.commit,
          reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        });
      }).catch(() => { /* window closed before settings opened */ });
    },
    publishTheme: (theme) => broadcastToDomain("theme", { type: "theme.changed", theme }),
    configStore: createStorageConfigStore(localStorage),
    resolveConfigScope: (windowId) => {
      const identity = windows?.findByWindowId(windowId)?.identity;
      if (!identity) return undefined;
      return `${accounts.publicKey || "signed-out"}:${identity.catalogId}:${identity.artifactHash}`;
    }
  });
  let currentBlossomServers: readonly string[] = [...initial.backupBlossomServers];
  const resourcePolicy = {
    get allowHttpLocalhost() { return settings.get().allowInsecureHttp; },
    getBlossomServers: () => currentBlossomServers,
    resolveNostrEvent: async (reference: { readonly eventId?: string; readonly pubkey?: string }) => {
      if (reference.eventId) return eventStore.getEvent(reference.eventId);
      if (reference.pubkey) return eventStore.getReplaceable(0, reference.pubkey);
      return undefined;
    },
    telemetry
  };
  registerResourceService(shell.runtime, resourcePolicy);
  const linkDecisions = createLinkDecisionStore(localStorage);
  const openExternalUrl = (url: URL): boolean => {
    try {
      const anchor = document.createElement("a");
      anchor.href = url.href;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.style.display = "none";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      return true;
    } catch {
      return false;
    }
  };
  registerLinkService(shell.runtime, {
    get allowHttpLocalhost() { return settings.get().allowInsecureHttp; },
    openExternal: openExternalUrl,
    decisionStore: linkDecisions,
    scopeKey: (windowId) => {
      const identity = windows?.findByWindowId(windowId)?.identity;
      return identity ? identity.catalogId + ":" + identity.artifactHash : windowId;
    },
    getIdentity: (windowId) => resolveRequester(windowId),
    prompt: (context) => openLinkPrompt(context, window.matchMedia("(prefers-reduced-motion: reduce)").matches)
  });
  const wiredDomains = new Set<string>(REQUIRED_DOMAINS);
  const wiredServices = new Set(["outbox", "config", "resource", "intent", "link"]);
  // Always wired: the server list is now editable, so gating the domain on startup state would leave
  // napplets opened before the first edit permanently without upload access.
  const uploadAllowances = createUploadAllowanceStore(localStorage);
  const uploads = registerUploadService(shell.runtime, {
    blossomServers: [...initial.backupBlossomServers],
    signEvent: (template) => accounts.sign(template),
    getSigningPubkey: () => accounts.publicKey || undefined,
    maxBytes: MAX_MEDIA_BYTES,
    allowanceStore: uploadAllowances,
    scopeKey: (windowId) => {
      const identity = windows?.findByWindowId(windowId)?.identity;
      return identity ? identity.catalogId + ":" + identity.artifactHash : windowId;
    },
    getIdentity: (windowId) => resolveRequester(windowId),
    requestConsent: (context) => openUploadConsent(context, window.matchMedia("(prefers-reduced-motion: reduce)").matches),
    onUploadResult: (result) => {
      if (result.status === "cancelled") return;
      try {
        if (result.ok) {
          options.onNotification?.({ tone: "success", message: "File uploaded to media server." });
        } else {
          options.onNotification?.({ tone: "error", message: "Upload failed: " + (result.error ?? result.status) + "." });
        }
      } catch { /* notifications must not affect uploads */ }
    }
  });
  wiredDomains.add("upload"); wiredServices.add("upload");
  const nappletConsole = createNappletConsoleStore();
  windowBridge = new BrowserWindowBridge(shell, packageStore, wiredDomains, wiredServices, nappletConsole, (windowId) => windows?.handleRevoked(windowId));
  windows = new NappletWindowManager(packageStore, windowBridge, container, import.meta.env.BASE_URL, telemetry);
  const initialPushed = new Set<string>();
  pushInitialState = (windowId: string): void => {
    if (initialPushed.has(windowId)) return;
    initialPushed.add(windowId);
    broadcastToWindow(windowId, "identity", { type: "identity.changed", pubkey: accounts.publicKey });
    broadcastToWindow(windowId, "theme", { type: "theme.changed", theme: hostServices.theme.getCurrentTheme() });
  };
  shell.registerConsentHandler((request) => {
    const identity = windows?.findByWindowId(request.windowId)?.identity;
    const operation = request.type === "undeclared-service"
      ? `undeclared-service:${request.serviceName ?? "unknown"}`
      : request.type === "firewall-policy"
        ? "firewall-policy"
        : `sign-kind:${request.event?.kind ?? "unknown"}`;
    const allowed = window.confirm(`Allow ${identity?.dTag ?? identity?.catalogId ?? "Napplet"} to perform ${operation}?`);
    audit.recordConsent({
      ...(identity ? { catalogId: identity.catalogId, artifactHash: identity.artifactHash } : {}), operation, allowed
    });
    request.resolve(allowed);
  });
  const applySettings = (next: ShellSettings): void => {
    // These are only the fallbacks. What the account itself publishes wins; see `relay-sources`.
    fallbackRelays$.next([...next.backupRelays]);
    fallbackLookupRelays$.next([...next.lookupRelays]);
    fallbackBlossomServers$.next([...next.backupBlossomServers]);
    // The napplet-facing `relayConfig` domain still reads these tiers. A list the policy rejects
    // (bad scheme, over the relay budget) must not take down the shell; the panel validates before
    // saving, so this is the belt for a hand-edited localStorage value.
    try { relayConfiguration.replace("discovery", next.lookupRelays); } catch { /* keep the last good tier */ }
    try { relayConfiguration.replace("super", next.backupRelays); } catch { /* keep the last good tier */ }
    try { relayConfiguration.replace("outbox", next.backupRelays); } catch { /* keep the last good tier */ }
  };
  applySettings(initial);
  const unsubscribeSettings = settings.subscribe(applySettings);
  // Follows the account's own BUD-03 list, falling back to the settings value while it is unknown.
  const serverSubscription: Subscription = blossomServers$.subscribe((servers) => {
    currentBlossomServers = servers;
    try { uploads.update(servers); } catch { /* keep the last good server list */ }
  });

  const accountLists = createAccountListEditor({ accounts, relayPolicy }, {
    publisher,
    // `refresh` forces a network read: editing a stale cached list would republish it and drop
    // whatever the user changed from another client.
    lookup: (kind, pubkey) => coreServices.identity.lookupReplaceable(kind, pubkey, { refresh: true }),
    publishRelays: (kind, event, previous) => kind === MAILBOX_LIST_KIND
      ? relayListPublishTargets(event, previous, [...writeRelays, ...discoveryRelays])
      : [...writeRelays]
  });

  const intentPreferences = createIntentPreferenceStore(localStorage);
  const activeAccount = (): string => accounts.publicKey || "signed-out";
  let intentResolver: ReturnType<typeof registerIntentService>;
  intentResolver = registerIntentService(shell.runtime, packageStore, windows, {
    telemetry: telemetry,
    getDefaultHandler: (archetype) => intentPreferences.get(activeAccount(), archetype),
    chooseHandler: (archetype, candidates, sender) => {
      const choices = candidates.map((candidate, index) => `${index + 1}. ${candidate.title ?? candidate.id}`).join("\n");
      const answer = window.prompt(`${sender} wants to open ${archetype}. Choose handler:\n${choices}`);
      if (answer === null) return undefined;
      const selected = candidates[Number.parseInt(answer, 10) - 1];
      if (!selected) return undefined;
      intentPreferences.set(activeAccount(), archetype, selected.id);
      intentResolver.notifyChanged(archetype);
      return selected.id;
    },
    authorizeExplicitHandler: async (sender, handler) => {
      const senderTitle = (await packageStore.getActive(sender))?.manifest.title ?? sender;
      const handlerTitle = (await packageStore.getActive(handler))?.manifest.title ?? handler;
      const allowed = window.confirm(`${senderTitle} wants to open ${handlerTitle} explicitly. Allow?`);
      audit.recordConsent({ catalogId: sender, artifactHash: "", operation: `intent-explicit:${handler}`, allowed });
      return allowed;
    },
    deliverIntent: (windowId, delivery) => originRegistry.postToNapplet(windowId, { type: "intent.deliver", delivery })
  });
  const resolveManifest = createManifestResolver(discoveryRelays);
  const onMessage = (event: MessageEvent): void => {
    shell.handleMessage(event);
  };
  window.addEventListener("message", onMessage);
  const fixtureResourceUrl = new URL(`${import.meta.env.BASE_URL}fixture-resource.txt`, location.href).href;
  const fixtureCatalogId = import.meta.env.VITE_INSTALL_FIXTURE === "true"
    ? await installFixture(packageStore, fixtureResourceUrl, [...wiredDomains])
    : undefined;
  const registryName = import.meta.env.DEV ? "napplets.dev.json" : "napplets.json";
  let builtInCatalogIds = await installBuiltInNapplets(
    packageStore,
    import.meta.env.BASE_URL,
    registryName,
    {
      wiredDomains: [...wiredDomains],
      missingRequiredDomainPolicy: "reject",
      onWarning: (warning) => console.warn(warning)
    }
  );
  for (const removedId of readRemovedAppIds(localStorage)) {
    if (!builtInCatalogIds.includes(removedId)) continue;
    await packageStore.deactivate(removedId).catch(() => { /* already inactive */ });
  }
  for (const installation of await packageStore.listActive()) {
    for (const archetype of installation.manifest.archetypes) intentResolver.notifyChanged(archetype);
  }
  let fixturePending = fixtureCatalogId !== undefined;
  const updates = coordinateServiceWorkerUpdates(registration, navigator.serviceWorker, {
    activeWindowCount: () => (windows?.listWindowIds().length ?? 0) + (fixturePending ? 1 : 0),
    closeWindows: () => windows?.close(),
    confirmActivation: () => !fixturePending && window.confirm("Platform update ready. Close active Napplet windows and reload now?"),
    reload: () => location.reload()
  });
  const startupFixtures = [fixtureCatalogId].filter((catalogId): catalogId is string => catalogId !== undefined);
  if (startupFixtures.length > 0) {
    void Promise.all(startupFixtures.map((catalogId) => windows.create(catalogId))).finally(() => { fixturePending = false; updates.check(); });
  }
  let closed = false;
  const installationListeners = new Set<() => void>();
  const notifyInstallationsChanged = (): void => {
    for (const listener of [...installationListeners]) {
      try { listener(); } catch (error) { console.error("Installation change listener failed", error); }
    }
  };
  return {
    windows,
    nappletConsole,
    connectExtension: () => accounts.connectExtension(),
    connectEphemeral: () => accounts.connectEphemeral(),
    isEphemeralIdentity: () => accounts.ephemeral,
    signOut: () => accounts.signOut(),
    async dockLaunchers() {
      return (await packageStore.listActive())
        .map((record) => ({
          ...dockLauncherFromManifest(record, discoveryRelays, import.meta.env.BASE_URL),
          builtIn: builtInCatalogIds.includes(record.catalogId)
        }));
    },
    async installedApps() {
      return (await packageStore.listActive()).map((record) =>
        installedAppFromRecord(record, builtInCatalogIds.includes(record.catalogId)));
    },
    async installAndOpen(coordinate, openOptions) {
      const emit = (progress: OpenProgressEvent): void => {
        try { openOptions?.onProgress?.(progress); } catch (error) { console.error("Open progress observer failed", error); }
      };
      const errorText = (error: unknown): string => error instanceof Error ? error.message : "Unknown error";
      const relayCount = discoveryRelays.length;
      const relayWord = relayCount === 1 ? "relay" : "relays";
      emit({ stage: "resolve-manifest", state: "active", detail: `Checking ${relayCount} discovery ${relayWord}` });
      let lookupDetail: string | undefined;
      let event;
      try {
        event = await resolveManifest(coordinate, {
          onProgress: (progress: { readonly relays: readonly string[]; readonly timedOut: boolean; readonly cached: boolean }) => {
            const count = progress.relays.length;
            const checked = `${count} discovery ${count === 1 ? "relay" : "relays"}`;
            lookupDetail = progress.timedOut
              ? `Timed out checking ${checked}`
              : progress.cached
                ? `Using cached manifest after checking ${checked}`
                : `Checked ${checked}`;
            emit({ stage: "resolve-manifest", state: "active", detail: lookupDetail });
          }
        });
      } catch (error) {
        emit({ stage: "resolve-manifest", state: "error", detail: errorText(error) });
        throw error;
      }
      emit({ stage: "resolve-manifest", state: "done", ...(lookupDetail !== undefined ? { detail: lookupDetail } : {}) });

      emit({ stage: "verify-manifest", state: "active", detail: "Checking signed manifest event" });
      let verified;
      try {
        verified = verifyManifestEvent(event);
      } catch (error) {
        emit({ stage: "verify-manifest", state: "error", detail: errorText(error) });
        throw error;
      }
      emit({ stage: "verify-manifest", state: "done", detail: "Signature and manifest fields verified" });
      let catalogId: string;
      try {
        catalogId = await computeCatalogId(verified);
      } catch (error) {
        emit({ stage: "verify-manifest", state: "error", detail: errorText(error) });
        throw error;
      }
      let active;
      try {
        active = await packageStore.getActive(catalogId);
      } catch (error) {
        emit({ stage: "fetch-artifact", state: "error", detail: errorText(error) });
        throw error;
      }
      const sameRecord = active !== undefined
        && active.artifactHash === verified.manifest.artifactHash
        && active.provenance.type === "remote"
        && active.provenance.event.id === event.id;
      const openWindow = async (targetCatalogId: string, title: string): Promise<{ readonly catalogId: string; readonly title: string; readonly windowId: string }> => {
        emit({ stage: "open", state: "active", detail: "Creating verified Napplet window" });
        try {
          const managed = await windows.create(targetCatalogId);
          emit({ stage: "open", state: "done", detail: title });
          return { catalogId: targetCatalogId, title, windowId: managed.identity.windowId };
        } catch (error) {
          emit({ stage: "open", state: "error", detail: errorText(error) });
          throw error;
        }
      };
      if (sameRecord && active) {
        emit({ stage: "fetch-artifact", state: "skipped", detail: "Using verified installed package" });
        emit({ stage: "verify-artifact-hash", state: "skipped", detail: "Artifact already verified for this installation" });
        const title = active.manifest.title ?? (active.manifest.kind === 35129 ? active.manifest.dTag : catalogId);
        return await openWindow(catalogId, title);
      }

      emit({ stage: "fetch-artifact", state: "active", detail: "Trying artifact servers" });
      let attempts = 0;
      let failures = 0;
      let verifyingHash = false;
      let verifiedHash = false;
      const attemptDetail = (server: string, reason: string): string =>
        `${failures} of ${attempts} artifact server attempts failed (last: ${reason} from ${server})`;
      let installation;
      try {
        installation = await installRemotePackage(packageStore, event, {
          allowHttpLocalhost: settings.get().allowInsecureHttp,
          fallbackServers: currentBlossomServers,
          wiredDomains: [...wiredDomains],
          missingRequiredDomainPolicy: "reject",
          onWarning: (warning) => console.warn(warning),
          replaceExisting: active !== undefined && active.artifactHash === verified.manifest.artifactHash,
          onArtifactProgress: (progress) => {
            if (progress.type === "attempt") {
              attempts += 1;
              failures += 1;
              const reason = progress.reason === "http-error"
                ? `HTTP ${progress.httpStatus ?? "error"}`
                : progress.reason === "hash-mismatch"
                  ? "hash mismatch"
                  : progress.reason === "oversized"
                    ? "response too large"
                    : "network error";
              emit({
                stage: verifyingHash ? "verify-artifact-hash" : "fetch-artifact",
                state: "active",
                detail: attemptDetail(progress.server, reason)
              });
            } else if (progress.type === "downloaded") {
              emit({ stage: "fetch-artifact", state: "done", detail: `Downloaded from ${progress.server} (${attempts} failed attempt${attempts === 1 ? "" : "s"})` });
              verifyingHash = true;
              emit({ stage: "verify-artifact-hash", state: "active", detail: `Checking SHA-256 of artifact from ${progress.server}` });
            } else {
              verifiedHash = true;
              emit({ stage: "verify-artifact-hash", state: "done", detail: `SHA-256 matches manifest (${progress.server})` });
            }
          }
        });
      } catch (error) {
        if (verifyingHash) emit({ stage: "verify-artifact-hash", state: "error", detail: errorText(error) });
        else emit({ stage: "fetch-artifact", state: "error", detail: errorText(error) });
        throw error;
      }
      if (!verifiedHash) emit({ stage: "verify-artifact-hash", state: "done", detail: "Artifact hash verified" });
      for (const archetype of installation.manifest.archetypes) intentResolver.notifyChanged(archetype);
      const title = installation.manifest.title ?? (installation.manifest.kind === 35129 ? installation.manifest.dTag : installation.catalogId);
      const opened = await openWindow(installation.catalogId, title);
      notifyInstallationsChanged();
      return opened;
    },
    async removeInstalled(catalogId) {
      const active = await packageStore.getActive(catalogId);
      if (!active) throw new Error("No active verified installation");
      for (const windowId of [...windows.listWindowIds()]) {
        if (windows.findByWindowId(windowId)?.identity.catalogId === catalogId) windows.destroy(windowId);
      }
      addRemovedAppId(localStorage, catalogId);
      await packageStore.deactivate(catalogId);
      notifyInstallationsChanged();
    },
    async restoreBuiltInApps() {
      clearRemovedAppIds(localStorage);
      builtInCatalogIds = await installBuiltInNapplets(
        packageStore,
        import.meta.env.BASE_URL,
        registryName,
        {
          wiredDomains: [...wiredDomains],
          missingRequiredDomainPolicy: "reject",
          onWarning: (warning) => console.warn(warning)
        }
      );
      for (const installation of await packageStore.listActive()) {
        for (const archetype of installation.manifest.archetypes) intentResolver.notifyChanged(archetype);
      }
      notifyInstallationsChanged();
    },
    onInstallationsChanged(listener) {
      installationListeners.add(listener);
      return () => installationListeners.delete(listener);
    },
    async openInstalled(catalogId, options) {
      const installation = await packageStore.getActive(catalogId);
      if (!installation) throw new Error("No active verified installation");
      const managed = await windows.create(catalogId, true, options);
      const title = installation.manifest.title ?? (installation.manifest.kind === 35129 ? installation.manifest.dTag : catalogId);
      return { catalogId, title, windowId: managed.identity.windowId };
    },
    destroyWindow: (windowId) => windows?.destroy(windowId),
    authenticatedWindowIds: () => shell.runtime.sessionRegistry.getAllEntries().map((entry) => entry.windowId),
    telemetrySnapshot: () => telemetry.snapshot(),
    settings,
    relays: relayConfiguration,
    accountLists,
    publishTheme: (colors) => hostServices.theme.publishTheme({ colors }),
    deliverIntent(windowId, launch) {
      const match = /^napplet:([^/?#\s]+)\/([^/?#\s]+)$/.exec(launch.convention);
      if (!match) return false;
      return originRegistry.postToNapplet(windowId, {
        type: "intent.deliver",
        delivery: {
          sender: launch.sender,
          archetype: match[1],
          action: match[2],
          convention: launch.convention,
          ...(launch.payload === undefined ? {} : { payload: launch.payload })
        }
      });
    },
    async close() {
      if (closed) return; closed = true;
      unsubscribeSettings(); serverSubscription.unsubscribe();
      updates.close(); windows?.close(); window.removeEventListener("message", onMessage); navigator.serviceWorker.removeEventListener("message", onWorkerMessage); coreServices.close(); shell.destroy(); adapter.close(); hostServices.close(); audit.clear();
      try { await persistence.close(); }
      finally { shutdownNostrServices(); packageStore.close(); metadataStore.close(); }
      void registration;
    }
  };
}

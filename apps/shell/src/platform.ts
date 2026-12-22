import { createShellBridge, originRegistry, type ShellBridge } from "@kehto/shell";
import { createHostAuditTrail, createIntentPreferenceStore, createShellSettingsStore, createStorageConfigStore, registerCoreHostServices, registerIntentService, registerLinkService, registerResourceService, registerUploadService, seedShellRelays, type ShellSettings, type ShellSettingsStore } from "@platform/host-services";
import { createManifestResolver, createPlatformShellAdapter, createRelayConfiguration, registerCoreServices, toKehtoOriginIdentity, type PlatformRelayConfiguration } from "@platform/kehto-adapters";
import { IndexedDbPackageStore, NappletWindowManager, installRemotePackage, type CreateWindowOptions, type WindowBridge, type WindowIdentity } from "@platform/napplet-gateway";
import { computeCatalogId, verifyManifestEvent } from "@platform/napplet-manifest";
import {
  MAILBOX_LIST_KIND, accounts, blossomServers$, createAccountListEditor, fallbackBlossomServers$,
  fallbackLookupRelays$, fallbackRelays$, publisher, relayListPublishTargets, relayPolicy,
  shutdownNostrServices, startNostrPersistence, telemetry, type AccountListEditor
} from "@platform/nostr-engine";
import type { Subscription } from "rxjs";
import { PLATFORM_REQUIRED_DOMAINS, type PlatformMetricRecord } from "@project/platform-nap-contract";
import { installFixture } from "./fixture.js";
import { createReadyRegistry } from "./ready-registry.js";
import { coordinateServiceWorkerUpdates, recordWorkerProtocolFailure } from "./service-worker-update.js";
import { PlatformMetadataStore } from "./platform-metadata.js";
import { resolveNappletDomains } from "./domain-environment.js";
import { dockLauncherFromManifest, type DockLauncher } from "./dock-launchers.js";
import { installBuiltInNapplets } from "./built-in-napplets.js";
import { createNappletConsoleStore, parseNappletConsoleMessage, type NappletConsoleStore } from "./napplet-console-store.js";
import { settleServiceWorkerStartup } from "./service-worker-startup.js";

declare const __SHELL_BUILD_ID__: string;

/** wss://hypergolic.lol is the NOSTROCKET relay (strfry); it serves Nostrocket protocol kinds plus selected standard kinds. */
const HYPERGOLIC_RELAY = "wss://hypergolic.lol";
const DEFAULT_DISCOVERY_RELAYS = ["wss://purplepag.es", "wss://relay.damus.io", "wss://nos.lol", HYPERGOLIC_RELAY] as const;
const DEFAULT_NETWORK_RELAYS = ["wss://relay.damus.io", "wss://nos.lol", "wss://bucket.coracle.social", HYPERGOLIC_RELAY] as const;
/** Relays added after settings may already have been persisted; applied once to old saved lists. */
const SEEDED_DEFAULT_RELAYS = [HYPERGOLIC_RELAY] as const;
const DEFAULT_BLOSSOM_SERVERS = ["https://blossom.primal.net"] as const;
const MAX_MEDIA_BYTES = 64 * 1024 * 1024;

/** Seed values for a first run; from then on the settings panel owns these lists. */
export const DEFAULT_SHELL_SETTINGS: ShellSettings = {
  theme: "system",
  backupRelays: [...DEFAULT_NETWORK_RELAYS],
  lookupRelays: [...DEFAULT_DISCOVERY_RELAYS],
  backupBlossomServers: [...DEFAULT_BLOSSOM_SERVERS]
};

class BrowserWindowBridge implements WindowBridge {
  readonly #ready = createReadyRegistry();
  constructor(private readonly shell: ShellBridge, private readonly wiredDomains: ReadonlySet<string>, private readonly wiredServices: ReadonlySet<string>, private readonly consoleStore: NappletConsoleStore) {}
  register(identity: WindowIdentity): void {
    // Explicit Kehto 0.20 boundary mapping: its origin registry names the opaque
    // catalog identifier "dTag" and the verified artifact hash "aggregateHash".
    const boundary = toKehtoOriginIdentity({ catalogId: identity.catalogId, artifactHash: identity.artifactHash });
    originRegistry.register(identity.source, identity.windowId, { dTag: boundary.dTag, aggregateHash: boundary.aggregateHash });
    const resolved = resolveNappletDomains(identity, this.wiredDomains);
    if (resolved.missingRequiredDomains.length > 0) {
      throw new Error(`Missing required Napplet domains: ${resolved.missingRequiredDomains.join(", ")}`);
    }
    originRegistry.setEnvironment(identity.source, {
      capabilities: { domains: resolved.exposedDomains },
      services: resolved.exposedDomains.filter((domain) => this.wiredServices.has(domain))
    });
    this.#ready.register(identity.windowId);
  }
  waitUntilReady(identity: WindowIdentity): Promise<void> {
    return this.#ready.wait(identity.windowId);
  }
  accept(event: MessageEvent): void {
    if (!event.data || typeof event.data !== "object" || event.data.type !== "shell.ready") return;
    const windowId = event.source ? originRegistry.getWindowId(event.source as Window) : undefined;
    if (!windowId) return;
    this.#ready.resolve(windowId);
  }
  unregister(windowId: string): void {
    this.#ready.remove(windowId);
    this.consoleStore.remove(windowId);
    this.shell.runtime.destroyWindow(windowId);
    this.shell.runtime.sessionRegistry.unregister(windowId);
    originRegistry.unregister(windowId);
  }
}

export interface BrowserPlatform {
  readonly windows: NappletWindowManager;
  readonly nappletConsole: NappletConsoleStore;
  connectExtension(): Promise<string>;
  connectEphemeral(): Promise<string>;
  isEphemeralIdentity(): boolean;
  signOut(): void;
  dockLaunchers(): Promise<readonly DockLauncher[]>;
  installAndOpen(coordinate: string): Promise<{ readonly catalogId: string; readonly title: string; readonly windowId: string }>;
  openInstalled(catalogId: string, options?: CreateWindowOptions): Promise<{ readonly catalogId: string; readonly title: string; readonly windowId: string }>;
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
  close(): Promise<void>;
}

export async function createBrowserPlatform(container: HTMLElement): Promise<BrowserPlatform> {
  const allowLocalPlaintext = import.meta.env.DEV || location.hostname === "localhost" || location.hostname === "127.0.0.1" || location.hostname === "[::1]";
  const settings = createShellSettingsStore(localStorage, DEFAULT_SHELL_SETTINGS);
  seedShellRelays(localStorage, settings, SEEDED_DEFAULT_RELAYS);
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
  const audit = createHostAuditTrail({ telemetry: telemetry });
  const adapter = createPlatformShellAdapter({
    discoveryRelays, readRelays, writeRelays, relayConfiguration,
    createWindow: () => null,
    intentAvailable: () => windows !== undefined,
    linkAvailable: () => true,
    advertisedServices: ["outbox", "config", "resource", "intent", "link"],
    onAclCheck: (event) => audit.recordAcl(event),
    onUnroutedMessage: (info) => audit.recordUnrouted(info)
  });
  const shell = createShellBridge(adapter);
  const coreServices = registerCoreServices(shell, {
    discoveryRelays, directReadRelays: readRelays, directWriteRelays: writeRelays, relayConfiguration
  });
  const hostServices = registerCoreHostServices(shell.runtime, {
    openSettings: (_windowId, section, context) => {
      const input = window.prompt(`Edit Napplet settings${section ? ` (${section})` : ""} as JSON`, JSON.stringify(context.values, null, 2));
      if (input === null) return;
      try {
        const parsed: unknown = JSON.parse(input);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Settings must be a JSON object");
        context.commit(parsed as Parameters<typeof context.commit>[0]);
      } catch (error) {
        window.alert(error instanceof Error ? error.message : "Invalid settings");
      }
    },
    publishTheme: (theme) => shell.publishTheme(theme),
    configStore: createStorageConfigStore(localStorage),
    resolveConfigScope: (windowId) => {
      const identity = windows?.findByWindowId(windowId)?.identity;
      if (!identity) return undefined;
      return `${accounts.publicKey || "signed-out"}:${identity.catalogId}:${identity.artifactHash}`;
    }
  });
  registerResourceService(shell.runtime, {
    allowHttpLocalhost: allowLocalPlaintext,
    maximumBytes: MAX_MEDIA_BYTES,
    telemetry: telemetry
  });
  registerLinkService(shell.runtime, {
    allowHttpLocalhost: allowLocalPlaintext,
    confirm: (_windowId, url) => window.confirm(`Open ${url.href} in a new tab?`),
    openExternal: (url) => window.open(url.href, "_blank", "noopener,noreferrer") !== null
  });
  const wiredDomains = new Set<string>(PLATFORM_REQUIRED_DOMAINS);
  const wiredServices = new Set(["outbox", "config", "resource", "intent", "link"]);
  // Always wired: the server list is now editable, so gating the domain on startup state would leave
  // napplets opened before the first edit permanently without upload access.
  const uploads = registerUploadService(shell.runtime, {
    blossomServers: [...initial.backupBlossomServers],
    signEvent: (template) => accounts.sign(template),
    maxBytes: MAX_MEDIA_BYTES
  });
  wiredDomains.add("upload"); wiredServices.add("upload");
  const nappletConsole = createNappletConsoleStore();
  const windowBridge = new BrowserWindowBridge(shell, wiredDomains, wiredServices, nappletConsole);
  windows = new NappletWindowManager(packageStore, windowBridge, container, import.meta.env.BASE_URL, telemetry);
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
  const intentResolver = registerIntentService(shell.runtime, packageStore, windows, {
    telemetry: telemetry,
    getDefaultHandler: (archetype) => intentPreferences.get(activeAccount(), archetype),
    chooseHandler: (archetype, candidates, sender) => {
      const choices = candidates.map((candidate, index) => `${index + 1}. ${candidate.title ?? candidate.id}`).join("\n");
      const answer = window.prompt(`${sender} wants to open ${archetype}. Choose handler:\n${choices}`);
      if (answer === null) return undefined;
      const selected = candidates[Number.parseInt(answer, 10) - 1];
      if (!selected) return undefined;
      intentPreferences.set(activeAccount(), archetype, selected.id);
      return selected.id;
    },
    // Intent opens are ordinary shell navigation. Catalog resolution still validates
    // explicit targets; this shell does not add per-invocation consent.
    authorizeExplicitHandler: () => true
  });
  const resolveManifest = createManifestResolver(discoveryRelays);
  const onMessage = (event: MessageEvent): void => {
    const consoleMessage = parseNappletConsoleMessage(event.data);
    const sourceWindowId = event.source ? originRegistry.getWindowId(event.source as Window) : undefined;
    if (consoleMessage && sourceWindowId) nappletConsole.append(sourceWindowId, consoleMessage);
    shell.handleMessage(event);
    windowBridge.accept(event);
    if (event.data?.type === "shell.ready" && event.source && originRegistry.getWindowId(event.source as Window)) {
      shell.publishIdentityChanged(accounts.publicKey);
      hostServices.theme.publishTheme(hostServices.theme.getCurrentTheme());
    }
  };
  window.addEventListener("message", onMessage);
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
  const fixtureResourceUrl = new URL(`${import.meta.env.BASE_URL}fixture-resource.txt`, location.href).href;
  const fixtureCatalogId = import.meta.env.VITE_INSTALL_FIXTURE === "true"
    ? await installFixture(packageStore, fixtureResourceUrl, [...wiredDomains])
    : undefined;
  const builtInCatalogIds = await installBuiltInNapplets(
    packageStore,
    import.meta.env.BASE_URL,
    import.meta.env.DEV ? "napplets.dev.json" : "napplets.json",
    {
      wiredDomains: [...wiredDomains],
      missingRequiredDomainPolicy: "reject",
      onWarning: (warning) => console.warn(warning)
    }
  );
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
    async installAndOpen(coordinate) {
      const event = await resolveManifest(coordinate);
      const verified = verifyManifestEvent(event);
      const catalogId = await computeCatalogId(verified);
      const active = await packageStore.getActive(catalogId);
      const sameRecord = active !== undefined
        && active.artifactHash === verified.manifest.artifactHash
        && active.provenance.type === "remote"
        && active.provenance.event.id === event.id;
      if (sameRecord) {
        const managed = await windows.create(catalogId);
        const title = active.manifest.title ?? (active.manifest.kind === 35129 ? active.manifest.dTag : catalogId);
        return { catalogId, title, windowId: managed.identity.windowId };
      }
      const installation = await installRemotePackage(packageStore, event, {
        allowHttpLocalhost: allowLocalPlaintext,
        wiredDomains: [...wiredDomains],
        missingRequiredDomainPolicy: "reject",
        onWarning: (warning) => console.warn(warning),
        replaceExisting: active !== undefined && active.artifactHash === verified.manifest.artifactHash
      });
      for (const archetype of installation.manifest.archetypes) intentResolver.notifyChanged(archetype);
      const managed = await windows.create(installation.catalogId);
      const title = installation.manifest.title ?? (installation.manifest.kind === 35129 ? installation.manifest.dTag : installation.catalogId);
      return { catalogId: installation.catalogId, title, windowId: managed.identity.windowId };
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

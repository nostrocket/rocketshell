import { SubscriptionRegistry } from "@project/platform-nap-contract";
import { NOOP_TELEMETRY, type PlatformTelemetry } from "@project/platform-nap-contract";
import { NAPPLET_KIND_NAMED, verifyArtifactBytes, type ManifestKind } from "@platform/napplet-manifest";
import { denyNappletReferrer, prepareNappletSrcdoc } from "@kehto/shell";
import { injectNappletClientShim } from "./napplet-client-shim.js";
import type { PackageStore } from "./types.js";
import { virtualNappletUrl } from "./virtual-url.js";

export interface WindowIdentity {
  readonly windowId: string;
  readonly nonce: string;
  readonly catalogId: string;
  readonly artifactHash: string;
  readonly kind: ManifestKind;
  /** Display-only d tag for named manifests; omitted for root and snapshot manifests. */
  readonly dTag?: string;
  readonly requiredDomains: readonly string[];
  readonly optionalDomains: readonly string[];
  readonly exposedDomains: readonly string[];
  readonly source: Window;
}

export interface WindowBridge {
  register(identity: WindowIdentity): void | Promise<void>;
  waitUntilReady(identity: WindowIdentity): Promise<void>;
  unregister(windowId: string): void;
  /** NIP-5D frame observation; returns a stop watcher callback. */
  observeFrame?(iframe: HTMLIFrameElement, windowId: string): () => void;
}

export interface ManagedNappletWindow {
  readonly identity: WindowIdentity;
  readonly element: HTMLElement;
  readonly iframe: HTMLIFrameElement;
  readonly resources: SubscriptionRegistry;
  readonly ready: Promise<void>;
  launch?: WindowLaunchDescriptor;
  replacesWindowId?: string;
}

export type WindowLaunchDescriptor =
  | { readonly type: "direct"; readonly coordinate: string }
  | { readonly type: "installed"; readonly catalogId: string }
  | { readonly type: "intent"; readonly sender: string; readonly convention: string; readonly payload?: unknown };

export interface CreateWindowOptions {
  readonly deferLayout?: boolean;
  /** Reuse a persisted window id so NAP-STORAGE instance namespaces survive reload. */
  readonly windowId?: string;
}

export interface DestroyWindowOptions {
  /** Skip the close presentation and remove the element synchronously (used during teardown). */
  readonly immediate?: boolean;
}

/**
 * Optional presentation hooks owned by the host shell. The gateway never imports animation
 * code; the shell supplies this adapter so motion stays a shell concern.
 */
export interface WindowMotion {
  /** Called once when a newly created window is first revealed to the user. */
  open?(window: ManagedNappletWindow): void;
  /**
   * Called when a live window is destroyed. Logical teardown has already completed.
   * Returning a promise defers element removal until the close presentation settles.
   */
  closing?(window: ManagedNappletWindow): void | Promise<void>;
  /** Cancels any in-flight close presentation before the manager removes the element itself. */
  cancel?(window: ManagedNappletWindow): void;
}

export class NappletWindowManager {
  readonly #windows = new Map<string, ManagedNappletWindow>();
  readonly #creating = new Map<string, Promise<ManagedNappletWindow>>();
  readonly #changeListeners = new Set<() => void>();
  readonly #revealed = new Set<string>();
  readonly #closing = new Map<string, { readonly managed: ManagedNappletWindow; readonly remove: () => void }>();
  #focusedWindowId: string | undefined;
  #motion: WindowMotion | undefined;
  #closed = false;

  constructor(private readonly store: PackageStore, private readonly bridge: WindowBridge, private readonly container: HTMLElement, private readonly applicationBase: string, private readonly telemetry: PlatformTelemetry = NOOP_TELEMETRY, private readonly readyTimeoutMs = 10_000) {}

  findByCatalogId(catalogId: string, artifactHash?: string): ManagedNappletWindow | undefined {
    return [...this.#windows.values()].find((window) =>
      window.identity.catalogId === catalogId
      && (artifactHash === undefined || window.identity.artifactHash === artifactHash));
  }

  findByWindowId(windowId: string): ManagedNappletWindow | undefined {
    return this.#windows.get(windowId);
  }

  listWindowIds(): readonly string[] {
    return Object.freeze([...this.#windows.keys()]);
  }

  /** Moves an open window to a position in the managed ordering without changing visibility or geometry. */
  reorder(windowId: string, index: number): void {
    const managed = this.#windows.get(windowId);
    if (!managed) return;
    const entries = [...this.#windows.entries()].filter(([id]) => id !== windowId);
    const clamped = Math.max(0, Math.min(entries.length, index));
    entries.splice(clamped, 0, [windowId, managed]);
    this.#windows.clear();
    for (const [id, window] of entries) this.#windows.set(id, window);
    this.#notifyWindowsChanged();
  }

  get focusedWindowId(): string | undefined { return this.#focusedWindowId; }

  setWindowMotion(motion: WindowMotion | undefined): void {
    this.#motion = motion;
  }

  setLaunchDescriptor(windowId: string, launch: WindowLaunchDescriptor): void {
    const managed = this.#windows.get(windowId);
    if (!managed) return;
    managed.launch = launch;
    this.#notifyWindowsChanged();
  }

  onWindowsChanged(listener: () => void): () => void {
    this.#changeListeners.add(listener);
    return () => this.#changeListeners.delete(listener);
  }

  show(windowId: string): void {
    const target = this.#windows.get(windowId);
    if (!target) return;
    const wasHidden = target.element.hidden;
    target.element.hidden = false;
    delete target.element.dataset.layoutPending;
    if (wasHidden) this.#announceOpen(target);
    this.#notifyWindowsChanged();
  }

  /**
   * Focuses the window iframe. Firefox ignores focus() on sandboxed srcdoc frames while
   * keyboard or click events dispatch, and can reject it before the frame has a document,
   * so retry on load and over a few short ticks until the iframe owns focus.
   */
  #focusIframe(target: ManagedNappletWindow): void {
    const windowId = target.identity.windowId;
    const doc = globalThis.document as Document | undefined;
    if (!doc || !("activeElement" in doc)) {
      target.iframe.focus();
      return;
    }
    const focus = (): boolean => {
      if (this.#windows.get(windowId) !== target) return true;
      target.iframe.focus();
      return doc.activeElement === target.iframe;
    };
    if (focus()) return;
    if (typeof target.iframe.addEventListener === "function") {
      target.iframe.addEventListener("load", () => {
        if (this.#windows.get(windowId) === target) focus();
      }, { once: true });
    }
    let attempt = 0;
    const retry = (): void => {
      attempt += 1;
      if (attempt > 5 || this.#windows.get(windowId) !== target) return;
      if (focus()) return;
      setTimeout(retry, Math.min(16 * attempt, 100));
    };
    setTimeout(retry, 0);
  }

  /** Focuses a window without changing any window's visibility or geometry. */
  activate(windowId: string): void {
    const target = this.#windows.get(windowId);
    if (!target) return;
    this.#focusedWindowId = windowId;
    this.#focusIframe(target);
    this.#notifyWindowsChanged();
  }

  focus(windowId: string, callerWindowId?: string): void {
    const target = this.#windows.get(windowId);
    if (!target) return;
    this.#focusedWindowId = windowId;
    if (callerWindowId && callerWindowId !== windowId) {
      const caller = this.#windows.get(callerWindowId);
      if (caller) {
        target.element.style.gridColumn = caller.element.style.gridColumn;
        target.element.style.gridRow = caller.element.style.gridRow;
        target.replacesWindowId = callerWindowId;
        target.element.dataset.replacesWindowId = callerWindowId;
        caller.element.hidden = true;
        target.element.hidden = false;
        delete target.element.dataset.layoutPending;
      }
    } else if (!callerWindowId) {
      for (const [candidateId, candidate] of this.#windows) candidate.element.hidden = candidateId !== windowId;
    }
    this.#focusIframe(target);
    this.#notifyWindowsChanged();
  }

  #notifyWindowsChanged(): void {
    for (const listener of this.#changeListeners) listener();
  }

  async create(catalogId: string, reusePending = true, options: CreateWindowOptions = {}): Promise<ManagedNappletWindow> {
    if (this.#closed) throw new Error("Window manager closed");
    const pending = reusePending ? this.#creating.get(catalogId) : undefined;
    if (pending) return pending;
    const creating = this.#create(catalogId, options);
    if (reusePending) this.#creating.set(catalogId, creating);
    try { return await creating; }
    finally { if (reusePending && this.#creating.get(catalogId) === creating) this.#creating.delete(catalogId); }
  }

  async #create(catalogId: string, options: CreateWindowOptions): Promise<ManagedNappletWindow> {
    const installation = await this.store.getActive(catalogId);
    if (!installation) throw new Error("No active verified installation");
    if (installation.catalogId !== catalogId) throw new Error("Active installation catalog identity mismatch");
    const manifest = installation.manifest;
    const displayLabel = manifest.title ?? (manifest.kind === NAPPLET_KIND_NAMED ? manifest.dTag : installation.catalogId);
    const element = document.createElement("article");
    element.className = "napplet-window";
    element.hidden = true;
    element.dataset.startupPending = "true";
    element.dataset.layoutPending = "true";
    const toolbar = document.createElement("header");
    toolbar.className = "napplet-window-toolbar";
    const title = document.createElement("span");
    title.className = "napplet-window-title";
    title.textContent = displayLabel;
    const closeButton = document.createElement("button");
    closeButton.className = "napplet-window-close";
    closeButton.type = "button";
    closeButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"></path></svg>';
    closeButton.setAttribute("aria-label", `Close ${title.textContent}`);
    const fullscreenButton = document.createElement("button");
    fullscreenButton.className = "napplet-window-fullscreen";
    fullscreenButton.type = "button";
    fullscreenButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5"></path></svg>';
    fullscreenButton.setAttribute("aria-label", `Fullscreen ${title.textContent}`);
    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts");
    denyNappletReferrer(iframe);
    // Preserve the named manifest's display-only d tag on the iframe title; root and
    // snapshot manifests have no d tag and fall back to their display label.
    iframe.title = manifest.kind === NAPPLET_KIND_NAMED ? manifest.dTag : displayLabel;
    const windowId = options.windowId ?? crypto.randomUUID(); const nonce = crypto.randomUUID();
    element.dataset.windowId = windowId;
    closeButton.dataset.windowId = windowId;
    closeButton.addEventListener("click", () => this.destroy(windowId));
    toolbar.append(title, fullscreenButton, closeButton);
    element.append(toolbar, iframe);
    this.container.append(element);
    const source = iframe.contentWindow;
    if (!source) { element.remove(); throw new Error("Iframe browsing context unavailable"); }
    const exposedDomains = installation.exposedDomains.includes("shell")
      ? installation.exposedDomains
      : ["shell", ...installation.exposedDomains];
    const identity: WindowIdentity = {
      windowId,
      nonce,
      catalogId: installation.catalogId,
      artifactHash: installation.artifactHash,
      kind: manifest.kind,
      ...(manifest.kind === NAPPLET_KIND_NAMED ? { dTag: manifest.dTag } : {}),
      requiredDomains: manifest.requiredDomains,
      optionalDomains: manifest.optionalDomains,
      exposedDomains,
      source,
    };
    try {
      await this.bridge.register(identity);
      // Fetch occurs under the controlled shell client. Opaque iframe navigations bypass
      // service-worker routing in Chromium, so the verified response becomes srcdoc.
      const virtualUrl = virtualNappletUrl(this.applicationBase, identity.catalogId, identity.artifactHash);
      let fetchedBytes: Uint8Array | undefined;
      try {
        const response = await fetch(virtualUrl, { cache: "no-store", credentials: "same-origin" });
        if (response.ok) fetchedBytes = new Uint8Array(await response.arrayBuffer());
      } catch {
        fetchedBytes = undefined;
      }
      const bytes = fetchedBytes ?? installation.artifact.bytes;
      // Service-worker/gateway responses are untrusted until re-hashed against the manifest.
      await verifyArtifactBytes(manifest, bytes);
      const verifiedHtml = new TextDecoder().decode(bytes);
      const srcdoc = injectNappletClientShim(prepareNappletSrcdoc(verifiedHtml, { domains: exposedDomains }));
      iframe.dataset.virtualUrl = virtualUrl;
      // NIP-5D: observe a second load/child frame and enforce the host embedding policy.
      const stopObserving = this.bridge.observeFrame?.(iframe, windowId);
      // Navigation occurs only after authenticated identity registration.
      iframe.onload = () => {
        iframe.onload = null;
        delete element.dataset.startupPending;
        if (!options.deferLayout) {
          element.hidden = false;
          delete element.dataset.layoutPending;
          const opened = this.#windows.get(windowId);
          if (opened) this.#announceOpen(opened);
        }
      };
      iframe.srcdoc = srcdoc;
      const bridgeReady = this.bridge.waitUntilReady(identity);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const ready = Promise.race([
        bridgeReady,
        new Promise<void>((_resolve, reject) => {
          timeout = setTimeout(() => reject(new Error("Napplet readiness timed out")), this.readyTimeoutMs);
        })
      ]).finally(() => { if (timeout !== undefined) clearTimeout(timeout); });
      const managed: ManagedNappletWindow = { identity, element, iframe, resources: new SubscriptionRegistry(), ready };
      this.#windows.set(windowId, managed);
      // Keep the observer release with the managed window for teardown.
      if (stopObserving) (managed as ManagedNappletWindow & { stopFrameObservation?: () => void }).stopFrameObservation = stopObserving;
      this.#notifyWindowsChanged();
      this.telemetry.record("window.active", 1, { catalogId: identity.catalogId });
      await ready;
      return managed;
    } catch (error) {
      iframe.onload = null;
      if (this.#windows.delete(windowId)) {
        this.#notifyWindowsChanged();
        this.telemetry.record("window.active", -1, { catalogId: installation.catalogId });
      }
      this.#revealed.delete(windowId);
      this.bridge.unregister(windowId); element.remove(); throw error;
    }
  }

  /** Clean up a window whose NIP-5D binding was revoked by the shell transport. */
  handleRevoked(windowId: string): void {
    const managed = this.#windows.get(windowId);
    if (!managed) return;
    (managed as ManagedNappletWindow & { stopFrameObservation?: () => void }).stopFrameObservation?.();
    this.#windows.delete(windowId);
    this.#revealed.delete(windowId);
    managed.resources.close();
    if (this.#focusedWindowId === windowId) this.#focusedWindowId = undefined;
    this.#notifyWindowsChanged();
    this.telemetry.record("window.active", -1, { catalogId: managed.identity.catalogId });
    managed.element.remove();
  }

  destroy(windowId: string, options: DestroyWindowOptions = {}): void {
    const managed = this.#windows.get(windowId);
    if (!managed) return;
    (managed as ManagedNappletWindow & { stopFrameObservation?: () => void }).stopFrameObservation?.();
    this.#windows.delete(windowId);
    this.#revealed.delete(windowId);
    const replacedWindowId = managed.replacesWindowId;
    const replaced = replacedWindowId ? this.#windows.get(replacedWindowId) : undefined;
    if (replaced) {
      replaced.element.style.gridColumn = managed.element.style.gridColumn;
      replaced.element.style.gridRow = managed.element.style.gridRow;
      replaced.element.dataset.replacesWindowId = windowId;
      replaced.element.hidden = false;
      delete replaced.element.dataset.layoutPending;
    }
    managed.resources.close(); this.bridge.unregister(windowId);
    if (this.#focusedWindowId === windowId) {
      this.#focusedWindowId = replaced?.identity.windowId;
      if (!replaced) for (const candidate of this.#windows.values()) candidate.element.hidden = false;
    }
    this.#notifyWindowsChanged();
    this.telemetry.record("window.active", -1, { catalogId: managed.identity.catalogId });
    this.telemetry.record("subscription.cleanup", 1, { operation: "window-destroy" });
    this.#scheduleRemoval(windowId, managed, options.immediate === true);
  }

  #announceOpen(managed: ManagedNappletWindow): void {
    const { windowId } = managed.identity;
    if (this.#revealed.has(windowId)) return;
    this.#revealed.add(windowId);
    try {
      this.#motion?.open?.(managed);
    } catch (error) {
      console.error("Window open motion failed", error);
    }
  }

  #scheduleRemoval(windowId: string, managed: ManagedNappletWindow, immediate: boolean): void {
    let removed = false;
    const remove = (): void => {
      if (removed) return;
      removed = true;
      this.#closing.delete(windowId);
      managed.element.remove();
    };
    if (immediate) {
      remove();
      return;
    }
    let pending: void | Promise<void>;
    try {
      pending = this.#motion?.closing?.(managed);
    } catch (error) {
      console.error("Window close motion failed", error);
      remove();
      return;
    }
    if (pending && typeof pending.then === "function") {
      this.#closing.set(windowId, { managed, remove });
      void pending.then(remove, remove);
      return;
    }
    remove();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of [...this.#closing.values()]) {
      try {
        this.#motion?.cancel?.(pending.managed);
      } catch (error) {
        console.error("Window close motion cancellation failed", error);
      }
      pending.remove();
    }
    for (const windowId of [...this.#windows.keys()]) this.destroy(windowId, { immediate: true });
    this.#changeListeners.clear();
  }
}

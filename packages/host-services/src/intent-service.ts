import type { Runtime, ServiceHandler, ServiceRuntimeContext } from "@kehto/runtime";
import { isCatalogIdentifier } from "@platform/napplet-manifest";
import type { InstallationRecord, NappletWindowManager, PackageStore } from "@platform/napplet-gateway";
import { NOOP_TELEMETRY, type PlatformTelemetry } from "@project/platform-nap-contract";

export interface IntentHostOptions {
  readonly getDefaultHandler?: (archetype: string) => string | undefined;
  readonly chooseHandler?: (archetype: string, candidates: readonly { readonly id: string; readonly title?: string }[], sender: string) => string | undefined | Promise<string | undefined>;
  readonly authorizeExplicitHandler?: (sender: string, handler: string) => boolean | Promise<boolean>;
  readonly telemetry?: PlatformTelemetry;
}

export interface IntentContractView {
  readonly convention: string;
  readonly params: readonly string[];
}

export interface IntentCandidateView {
  readonly id: string;
  readonly title?: string;
  readonly actions: readonly string[];
  readonly conventions: readonly string[];
  readonly contracts: readonly IntentContractView[];
  readonly isDefault?: boolean;
}

export interface IntentAvailabilityView {
  readonly archetype: string;
  readonly available: boolean;
  readonly candidates: readonly IntentCandidateView[];
  readonly hasDefault: boolean;
}

export interface IntentHandlerHint {
  readonly address: string;
  readonly relays?: readonly string[];
}

export interface IntentBehaviorInput {
  readonly focus?: boolean;
  readonly reuse?: boolean;
  /** Legacy SDK compatibility hint; NAP-INTENT only defines focus and reuse. */
  readonly newWindow?: boolean;
}

export interface IntentRequestInput {
  readonly archetype: string;
  readonly action?: string;
  readonly convention?: string;
  readonly payload?: unknown;
  readonly handler?: string;
  readonly handlerHint?: IntentHandlerHint;
  readonly behavior?: IntentBehaviorInput;
}

export interface IntentResultView {
  readonly ok: boolean;
  readonly archetype: string;
  readonly action: string;
  readonly handled: boolean;
  readonly handler?: string;
  readonly windowId?: string;
  readonly convention?: string;
  readonly error?: string;
}

export interface IntentCatalogResolver {
  invoke(request: IntentRequestInput, context: { readonly sender: string }): Promise<IntentResultView>;
  available(archetype: string): Promise<IntentAvailabilityView>;
  handlers(): Promise<IntentAvailabilityView[]>;
  onChanged(listener: (availability: IntentAvailabilityView) => void): () => void;
  notifyChanged(archetype: string): void;
}

interface CatalogRole {
  readonly id: string;
  readonly title?: string;
  readonly address?: string;
  readonly contracts: readonly IntentContractView[];
}

const CONVENTION_PATTERN = /^napplet:([^/?#\s]+)\/([^/?#\s]+)$/;
const HANDLER_HINT_ADDRESS = /^35129:[a-f0-9]{64}:[\s\S]+$/;

function actionFromConvention(convention: string): string | undefined {
  return CONVENTION_PATTERN.exec(convention)?.[2];
}

function buildCatalog(installations: readonly InstallationRecord[]): Map<string, CatalogRole[]> {
  const catalog = new Map<string, CatalogRole[]>();
  for (const installation of installations) {
    const manifest = installation.manifest;
    const roles = new Set(manifest.archetypes);
    const byArchetype = new Map<string, IntentContractView[]>();
    for (const intent of manifest.intents) {
      if (!roles.has(intent.archetype)) continue;
      const contracts = byArchetype.get(intent.archetype) ?? [];
      const duplicate = contracts.some((contract) =>
        contract.convention === intent.convention
        && contract.params.length === intent.params.length
        && contract.params.every((param, index) => param === intent.params[index]));
      if (!duplicate) contracts.push({ convention: intent.convention, params: [...intent.params] });
      byArchetype.set(intent.archetype, contracts);
    }
    let address: string | undefined;
    if (installation.provenance.type === "remote" && manifest.kind === 35129 && manifest.pubkey !== undefined) {
      address = "35129:" + manifest.pubkey + ":" + manifest.dTag;
    }
    for (const [archetype, contracts] of byArchetype) {
      if (contracts.length === 0) continue;
      const entries = catalog.get(archetype) ?? [];
      entries.push({
        id: installation.catalogId,
        ...(manifest.title !== undefined ? { title: manifest.title } : {}),
        ...(address !== undefined ? { address } : {}),
        contracts,
      });
      catalog.set(archetype, entries);
    }
  }
  return catalog;
}

function candidateFor(role: CatalogRole, defaultHandler: string | undefined): IntentCandidateView {
  const actions: string[] = [];
  const conventions: string[] = [];
  for (const contract of role.contracts) {
    const action = actionFromConvention(contract.convention);
    if (action !== undefined && !actions.includes(action)) actions.push(action);
    if (!conventions.includes(contract.convention)) conventions.push(contract.convention);
  }
  return {
    id: role.id,
    ...(role.title !== undefined ? { title: role.title } : {}),
    actions,
    conventions,
    contracts: role.contracts.map((contract) => ({ convention: contract.convention, params: [...contract.params] })),
    ...(defaultHandler !== undefined && defaultHandler === role.id ? { isDefault: true } : {}),
  };
}

function availabilityFromCatalog(catalog: Map<string, CatalogRole[]>, archetype: string, defaultHandler: string | undefined): IntentAvailabilityView {
  const roles = (catalog.get(archetype) ?? []).filter((role) => role.contracts.length > 0);
  const candidates = roles.map((role) => candidateFor(role, defaultHandler));
  return {
    archetype,
    available: candidates.length > 0,
    candidates,
    hasDefault: defaultHandler !== undefined && candidates.some((candidate) => candidate.id === defaultHandler),
  };
}

type ValidationResult =
  | { readonly request: IntentRequestInput }
  | { readonly error: string; readonly archetype: string; readonly action: string };

function validateIntentRequest(value: unknown): ValidationResult {
  const raw = value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  if (!raw) return { error: "invalid request", archetype: "", action: "open" };
  const archetype = typeof raw.archetype === "string" ? raw.archetype : "";
  const action = raw.action === undefined ? "open" : typeof raw.action === "string" ? raw.action : "";
  const reject = (error: string): ValidationResult => ({ error, archetype, action: action || "open" });
  if (archetype.length === 0 || action.length === 0) return reject("invalid request");
  const allowedKeys = ["archetype", "action", "convention", "payload", "handler", "handlerHint", "behavior"];
  if (Object.keys(raw).some((key) => !allowedKeys.includes(key))) return reject("invoke rejected");
  if (raw.convention !== undefined && (typeof raw.convention !== "string" || !CONVENTION_PATTERN.test(raw.convention))) return reject("invalid convention");
  if (raw.handler !== undefined && (typeof raw.handler !== "string" || raw.handler.length === 0)) return reject("invoke rejected");
  let handlerHint: IntentHandlerHint | undefined;
  if (raw.handlerHint !== undefined) {
    if (raw.handlerHint === null || typeof raw.handlerHint !== "object" || Array.isArray(raw.handlerHint)) return reject("invoke rejected");
    const hint = raw.handlerHint as Record<string, unknown>;
    if (Object.keys(hint).some((key) => key !== "address" && key !== "relays")) return reject("invoke rejected");
    if (typeof hint.address !== "string" || !HANDLER_HINT_ADDRESS.test(hint.address)) return reject("invoke rejected");
    if (hint.relays !== undefined && (!Array.isArray(hint.relays) || hint.relays.some((relay) => typeof relay !== "string"))) return reject("invoke rejected");
    handlerHint = { address: hint.address, ...(hint.relays !== undefined ? { relays: [...(hint.relays as string[])] } : {}) };
  }
  let behavior: IntentBehaviorInput | undefined;
  if (raw.behavior !== undefined) {
    if (raw.behavior === null || typeof raw.behavior !== "object" || Array.isArray(raw.behavior)) return reject("invoke rejected");
    const record = raw.behavior as Record<string, unknown>;
    if (Object.keys(record).some((key) => key !== "focus" && key !== "reuse" && key !== "newWindow")) return reject("invoke rejected");
    if ((record.focus !== undefined && typeof record.focus !== "boolean")
      || (record.reuse !== undefined && typeof record.reuse !== "boolean")
      || (record.newWindow !== undefined && typeof record.newWindow !== "boolean")) return reject("invoke rejected");
    behavior = {
      ...(record.focus !== undefined ? { focus: record.focus } : {}),
      ...(record.reuse !== undefined ? { reuse: record.reuse } : {}),
      ...(record.newWindow !== undefined ? { newWindow: record.newWindow } : {}),
    };
  }
  return {
    request: {
      archetype,
      action,
      ...(typeof raw.convention === "string" ? { convention: raw.convention } : {}),
      ...(Object.prototype.hasOwnProperty.call(raw, "payload") ? { payload: raw.payload } : {}),
      ...(typeof raw.handler === "string" ? { handler: raw.handler } : {}),
      ...(handlerHint !== undefined ? { handlerHint } : {}),
      ...(behavior !== undefined ? { behavior } : {}),
    },
  };
}

export function registerIntentService(runtime: Runtime, store: PackageStore, windows: NappletWindowManager, options: IntentHostOptions = {}): IntentCatalogResolver {
  const telemetry = options.telemetry ?? NOOP_TELEMETRY;
  const listeners = new Set<(availability: IntentAvailabilityView) => void>();
  let runtimeContext: ServiceRuntimeContext | undefined;

  const defaultHandlerFor = (archetype: string): string | undefined => {
    const value = options.getDefaultHandler?.(archetype);
    return value !== undefined && isCatalogIdentifier(value) ? value : undefined;
  };

  const availableFrom = (catalog: Map<string, CatalogRole[]>, archetype: string): IntentAvailabilityView =>
    availabilityFromCatalog(catalog, archetype, defaultHandlerFor(archetype));

  const choose = async (archetype: string, candidates: readonly CatalogRole[], sender: string, explicitChoose: boolean): Promise<CatalogRole | { readonly error: string }> => {
    if (!options.chooseHandler) return { error: explicitChoose ? "user cancelled" : "invoke rejected" };
    const picked = await options.chooseHandler(
      archetype,
      candidates.map((candidate) => ({ id: candidate.id, ...(candidate.title !== undefined ? { title: candidate.title } : {}) })),
      sender,
    );
    if (picked === undefined) return { error: "user cancelled" };
    const selected = candidates.find((candidate) => candidate.id === picked);
    return selected ?? { error: "invoke rejected" };
  };

  const invoke = async (request: IntentRequestInput, context: { readonly sender: string }): Promise<IntentResultView> => {
    const archetype = request.archetype;
    const action = request.action ?? "open";
    const reject = (error: string): IntentResultView => ({ ok: false, archetype, action, handled: false, error });
    if (typeof archetype !== "string" || archetype.length === 0 || typeof action !== "string" || action.length === 0) return reject("invalid request");
    const expectedConvention = "napplet:" + archetype + "/" + action;
    if (!CONVENTION_PATTERN.test(expectedConvention)) return reject("invalid convention");
    if (request.convention !== expectedConvention) return reject("invalid convention");
    if (!isCatalogIdentifier(context.sender)) return reject("invoke rejected");
    const installations = await store.listActive();
    if (!installations.some((installation) => installation.catalogId === context.sender)) return reject("invoke rejected");
    const catalog = buildCatalog(installations);
    const roles = (catalog.get(archetype) ?? []).filter((role) => role.contracts.length > 0);
    if (roles.length === 0) return reject("no handler");
    const exact = roles.filter((role) => role.contracts.some((contract) => contract.convention === expectedConvention));
    if (exact.length === 0) return reject("unsupported convention");

    const preference = request.handler;
    let selected: CatalogRole | undefined;
    if (typeof preference === "string" && preference !== "default" && preference !== "choose") {
      const candidate = exact.find((role) => role.id === preference);
      if (!candidate || !options.authorizeExplicitHandler) return reject("invoke rejected");
      let authorized = false;
      try { authorized = await options.authorizeExplicitHandler(context.sender, preference); } catch { authorized = false; }
      if (!authorized) return reject("invoke rejected");
      selected = candidate;
    } else if (preference === "choose") {
      const chosen = await choose(archetype, exact, context.sender, true);
      if ("error" in chosen) return reject(chosen.error);
      selected = chosen;
    } else {
      const defaultHandler = defaultHandlerFor(archetype);
      if (defaultHandler !== undefined) selected = exact.find((role) => role.id === defaultHandler);
      if (selected === undefined && request.handlerHint !== undefined) {
        selected = exact.find((role) => role.address === request.handlerHint?.address);
      }
      if (selected === undefined) {
        if (exact.length === 1) selected = exact[0];
        else {
          const chosen = await choose(archetype, exact, context.sender, false);
          if ("error" in chosen) return reject(chosen.error);
          selected = chosen;
        }
      }
    }
    if (!selected) return reject("invoke rejected");
    const behavior = request.behavior === undefined ? undefined : Object.freeze({
      ...(request.behavior.focus !== undefined ? { focus: request.behavior.focus } : {}),
      ...(request.behavior.reuse !== undefined ? { reuse: request.behavior.reuse } : {}),
      ...(request.behavior.newWindow !== undefined ? { newWindow: request.behavior.newWindow } : {}),
    });
    const params = {
      handler: selected.id,
      sender: context.sender,
      archetype,
      action,
      convention: expectedConvention,
      ...(request.payload !== undefined ? { payload: request.payload } : {}),
      ...(behavior !== undefined ? { behavior } : {}),
    };
    const startedAt = Date.now();
    let target: { readonly windowId: string };
    try {
      const reuse = params.behavior?.newWindow !== true && params.behavior?.reuse !== false;
      const caller = windows.findByCatalogId(params.sender);
      const activeTarget = await store.getActive(params.handler);
      if (!activeTarget) throw new Error("Intent handler is no longer installed");
      const existingTarget = reuse ? windows.findByCatalogId(params.handler, activeTarget.artifactHash) : undefined;
      const replaceCaller = params.behavior?.focus !== false && caller !== undefined && caller.identity.catalogId !== params.handler;
      const managed = existingTarget ?? await windows.create(params.handler, reuse, { deferLayout: replaceCaller });
      // Self-dispatch cannot await its own startup without deadlocking. Other
      // senders wait until target listeners are ready before delivery.
      if (managed.identity.catalogId !== params.sender) await managed.ready;
      if (!existingTarget || managed.launch?.type === "intent") {
        windows.setLaunchDescriptor(managed.identity.windowId, {
          type: "intent", sender: params.sender, convention: params.convention,
          ...(params.payload === undefined ? {} : { payload: params.payload }),
        });
      }
      // Current NAP-INTENT delivery carries the runtime-derived sender catalog
      // identifier. Existing napplets receive it over the live INC carrier.
      managed.identity.source.postMessage({
        type: "inc.event", topic: params.convention, sender: params.sender,
        ...(params.payload === undefined ? {} : { payload: params.payload }),
      }, "*");
      if (params.behavior?.focus === false) windows.show(managed.identity.windowId);
      else windows.focus(managed.identity.windowId, caller?.identity.windowId);
      telemetry.record("intent.completed", Date.now() - startedAt, { handler: params.handler });
      target = { windowId: managed.identity.windowId };
    } catch {
      return reject("invoke failed");
    }
    return {
      ok: true, archetype, action, handled: true,
      handler: selected.id, windowId: target.windowId, convention: expectedConvention,
    };
  };

  const notifyChanged = (archetype: string): void => {
    if (listeners.size === 0 && !runtimeContext) return;
    void store.listActive()
      .then((installations) => availabilityFromCatalog(buildCatalog(installations), archetype, defaultHandlerFor(archetype)))
      .then((availability) => {
        for (const listener of listeners) listener(availability);
        const current = runtimeContext;
        if (!current) return;
        for (const windowId of current.listWindowIds()) {
          current.sendToEligibleNapplet(windowId, { type: "intent.changed", availability } as never);
        }
      }).catch(() => undefined);
  };

  const resolver: IntentCatalogResolver = {
    invoke,
    available: async (archetype) => availableFrom(buildCatalog(await store.listActive()), archetype),
    handlers: async () => {
      const catalog = buildCatalog(await store.listActive());
      return [...catalog.keys()].map((archetype) => availableFrom(catalog, archetype));
    },
    onChanged(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    notifyChanged,
  };

  const sendRejected = (send: (message: Record<string, unknown>) => void, id: string, error: string, archetype: string, action: string): void => {
    send({ type: "intent.invoke.result", id, result: { ok: false, archetype, action, handled: false, error } });
  };

  const handler: ServiceHandler = {
    descriptor: { name: "intent", version: "1.0.0", description: "NAP-INTENT archetype intent dispatch — invoke/available/handlers" },
    onRegistered(context) {
      runtimeContext = context;
    },
    onUnregistered() {
      runtimeContext = undefined;
    },
    handleMessage(windowId, message, send) {
      const reply = send as unknown as (message: Record<string, unknown>) => void;
      const envelope = message as unknown as Record<string, unknown>;
      const id = typeof envelope.id === "string" ? envelope.id : "";
      if (message.type === "intent.invoke") {
        const validation = validateIntentRequest(envelope.request);
        if ("error" in validation) {
          sendRejected(reply, id, validation.error, validation.archetype, validation.action);
          return;
        }
        const sender = runtimeContext?.resolveDTag(windowId);
        if (!sender) {
          sendRejected(reply, id, "invoke rejected", validation.request.archetype, validation.request.action ?? "open");
          return;
        }
        void resolver.invoke(validation.request, { sender }).then(
          (result) => reply({ type: "intent.invoke.result", id, result }),
          () => sendRejected(reply, id, "invoke rejected", validation.request.archetype, validation.request.action ?? "open"),
        ).catch(() => undefined);
        return;
      }
      if (message.type === "intent.available") {
        const archetype = envelope.archetype;
        if (typeof archetype !== "string" || archetype.length === 0) {
          reply({ type: "intent.available.result", id, error: "invalid archetype" });
          return;
        }
        void resolver.available(archetype).then(
          (availability) => reply({ type: "intent.available.result", id, availability }),
          (error: unknown) => reply({ type: "intent.available.result", id, error: error instanceof Error ? error.message : "intent request failed" }),
        ).catch(() => undefined);
        return;
      }
      if (message.type === "intent.handlers") {
        void resolver.handlers().then(
          (handlers) => reply({ type: "intent.handlers.result", id, handlers }),
          (error: unknown) => reply({ type: "intent.handlers.result", id, error: error instanceof Error ? error.message : "intent request failed" }),
        ).catch(() => undefined);
      }
    },
  };
  runtime.registerService("intent", handler);
  return resolver;
}

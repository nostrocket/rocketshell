import { config, identity, intent, link, resource, storage, themeGet, themeOnChanged } from "@napplet/sdk";
import type { IntentDelivery } from "@napplet/sdk";
import { decodeNaddr, normalizePubkey, parseRepoCoordinate, validateLinkUrl } from "../domain/format";
import { CONFIG_SCHEMA, DEFAULT_CONFIG, normalizeConfig, type ExplorerConfig } from "../domain/selectors";
import type { RuntimeCapabilities } from "./capabilities";
import type { QueryLogger } from "./query-runner";

export interface ThemeTokens {
  background: string;
  text: string;
  primary: string;
  surface: string;
  line: string;
  muted: string;
}

export const FALLBACK_THEME_TOKENS: ThemeTokens = {
  background: "#0f1115",
  text: "#e8eaf0",
  primary: "#6ea8ff",
  surface: "color-mix(in srgb, #e8eaf0 6%, #0f1115)",
  line: "color-mix(in srgb, #e8eaf0 18%, #0f1115)",
  muted: "color-mix(in srgb, #e8eaf0 64%, #0f1115)"
};

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function deriveThemeTokens(theme: unknown): { tokens: ThemeTokens; valid: boolean; reason?: string } {
  if (!theme || typeof theme !== "object") return { tokens: FALLBACK_THEME_TOKENS, valid: false, reason: "Theme payload is not an object" };
  const colors = (theme as { colors?: unknown }).colors;
  if (!colors || typeof colors !== "object") return { tokens: FALLBACK_THEME_TOKENS, valid: false, reason: "Theme colors are missing" };
  const { background, text, primary } = colors as { background?: unknown; text?: unknown; primary?: unknown };
  if (typeof background !== "string" || typeof text !== "string" || typeof primary !== "string" || ![background, text, primary].every((color) => HEX_COLOR.test(color))) {
    return { tokens: FALLBACK_THEME_TOKENS, valid: false, reason: "Theme colors must be hex strings" };
  }
  return {
    valid: true,
    tokens: {
      background,
      text,
      primary,
      surface: `color-mix(in srgb, ${text} 6%, ${background})`,
      line: `color-mix(in srgb, ${text} 18%, ${background})`,
      muted: `color-mix(in srgb, ${text} 64%, ${background})`
    }
  };
}

export interface StyleSink {
  setProperty(name: string, value: string): void;
  backgroundColor?: string;
  color?: string;
}

export interface DocumentLike {
  documentElement: { style: StyleSink };
  body?: { style: StyleSink } | null;
  getElementById?(id: string): { style: StyleSink } | null;
}

export function applyThemeToDocument(doc: DocumentLike, tokens: ThemeTokens): void {
  const targets: StyleSink[] = [doc.documentElement.style];
  if (doc.body?.style) targets.push(doc.body.style);
  const app = doc.getElementById?.("app");
  if (app?.style) targets.push(app.style);
  for (const target of targets) {
    target.setProperty("--background", tokens.background);
    target.setProperty("--text", tokens.text);
    target.setProperty("--primary", tokens.primary);
    target.setProperty("--surface", tokens.surface);
    target.setProperty("--line", tokens.line);
    target.setProperty("--muted", tokens.muted);
    target.backgroundColor = tokens.background;
    target.color = tokens.text;
  }
}

export interface ThemeController {
  tokens: ThemeTokens;
  source: "fallback" | "shell";
  applyTheme(theme: unknown): boolean;
  ready: Promise<void>;
  teardown(): void;
}

export function createThemeController(doc: DocumentLike | undefined, caps: RuntimeCapabilities, logger: QueryLogger): ThemeController {
  let tokens = { ...FALLBACK_THEME_TOKENS };
  let source: "fallback" | "shell" = "fallback";
  let tornDown = false;
  let subscription: { close(): void } | undefined;
  const applyTokens = (next: ThemeTokens): void => {
    tokens = next;
    if (doc) applyThemeToDocument(doc, next);
  };
  applyTokens(tokens);

  const controller: ThemeController = {
    get tokens() { return tokens; },
    get source() { return source; },
    applyTheme(theme: unknown): boolean {
      const derived = deriveThemeTokens(theme);
      if (!derived.valid) {
        logger.warn("[nip34-explorer] theme update rejected; keeping fallback palette", { reason: derived.reason });
        return false;
      }
      source = "shell";
      applyTokens(derived.tokens);
      return true;
    },
    ready: Promise.resolve(),
    teardown(): void {
      if (tornDown) return;
      tornDown = true;
      try { subscription?.close(); } catch (error) { logger.warn("[nip34-explorer] theme subscription close failed", { error }); }
      subscription = undefined;
    }
  };

  if (caps.theme) {
    const ready = (async () => {
      try {
        const initial = await themeGet();
        if (!tornDown) controller.applyTheme(initial);
      } catch (error) {
        source = "fallback";
        logger.warn("[nip34-explorer] initial theme read failed; using fallback palette", { error });
      }
      try {
        subscription = themeOnChanged((next) => {
          if (!tornDown) controller.applyTheme(next);
        });
      } catch (error) {
        logger.warn("[nip34-explorer] theme change subscription failed; using fallback palette", { error });
      }
    })();
    (controller as { ready: Promise<void> }).ready = ready;
  } else {
    logger.warn("[nip34-explorer] shell theme domain unavailable; using fallback palette", {});
  }
  return controller;
}

export class StorageController {
  private readonly memory = new Map<string, string>();
  private failed = false;
  private readonly caps: RuntimeCapabilities;
  private readonly logger: QueryLogger;

  constructor(caps: RuntimeCapabilities, logger: QueryLogger) {
    this.caps = caps;
    this.logger = logger;
  }

  get degraded(): boolean {
    return !this.caps.storage || this.failed;
  }

  private memoryKey(scope: "app" | "instance", key: string): string {
    return `${scope}:${key}`;
  }

  async getInstance(key: string): Promise<string | null> {
    return this.read("instance", key);
  }

  async setInstance(key: string, value: string): Promise<void> {
    await this.write("instance", key, value);
  }

  async removeInstance(key: string): Promise<void> {
    await this.remove("instance", key);
  }

  async getApp(key: string): Promise<string | null> {
    return this.read("app", key);
  }

  async setApp(key: string, value: string): Promise<void> {
    await this.write("app", key, value);
  }

  async removeApp(key: string): Promise<void> {
    await this.remove("app", key);
  }

  private async read(scope: "app" | "instance", key: string): Promise<string | null> {
    const memKey = this.memoryKey(scope, key);
    if (!this.caps.storage) return this.memory.get(memKey) ?? null;
    try {
      const value = scope === "instance" ? await storage.instance.getItem(key) : await storage.getItem(key);
      if (value !== null && value !== undefined) return String(value);
      return this.memory.get(memKey) ?? null;
    } catch (error) {
      this.failed = true;
      this.logger.warn("[nip34-explorer] storage read failed; using in-memory fallback", { scope, key, error });
      return this.memory.get(memKey) ?? null;
    }
  }

  private async write(scope: "app" | "instance", key: string, value: string): Promise<void> {
    const memKey = this.memoryKey(scope, key);
    this.memory.set(memKey, value);
    if (!this.caps.storage) return;
    try {
      if (scope === "instance") await storage.instance.setItem(key, value);
      else await storage.setItem(key, value);
    } catch (error) {
      this.failed = true;
      this.logger.warn("[nip34-explorer] storage write failed; keeping value in memory", { scope, key, error });
    }
  }

  private async remove(scope: "app" | "instance", key: string): Promise<void> {
    const memKey = this.memoryKey(scope, key);
    this.memory.delete(memKey);
    if (!this.caps.storage) return;
    try {
      if (scope === "instance") await storage.instance.removeItem(key);
      else await storage.removeItem(key);
    } catch (error) {
      this.failed = true;
      this.logger.warn("[nip34-explorer] storage remove failed; using in-memory fallback", { scope, key, error });
    }
  }
}

export class ConfigController {
  private currentConfig: ExplorerConfig = { ...DEFAULT_CONFIG };
  private currentSource: "defaults" | "shell" = "defaults";
  private currentWarnings: string[] = [];
  private subscription: { close(): void } | undefined;
  private offSchemaError: (() => void) | undefined;
  private tornDown = false;
  private readonly caps: RuntimeCapabilities;
  private readonly logger: QueryLogger;

  constructor(caps: RuntimeCapabilities, logger: QueryLogger) {
    this.caps = caps;
    this.logger = logger;
  }

  get config(): ExplorerConfig {
    return this.currentConfig;
  }

  get source(): "defaults" | "shell" {
    return this.currentSource;
  }

  get warnings(): string[] {
    return [...this.currentWarnings];
  }

  async init(onChange: (config: ExplorerConfig) => void): Promise<void> {
    if (!this.caps.config) {
      this.logger.warn("[nip34-explorer] shell config domain unavailable; using built-in defaults", {});
      return;
    }
    try {
      await config.registerSchema(CONFIG_SCHEMA as unknown as Record<string, unknown>, 1);
    } catch (error) {
      this.logger.warn("[nip34-explorer] config schema registration failed; continuing with defaults", { error });
    }
    try {
      const values = await config.get();
      if (!this.tornDown) this.applyValues(values);
    } catch (error) {
      this.logger.warn("[nip34-explorer] config read failed; using built-in defaults", { error });
    }
    try {
      this.subscription = config.subscribe((values) => {
        if (this.tornDown) return;
        this.applyValues(values);
        onChange(this.currentConfig);
      });
    } catch (error) {
      this.logger.warn("[nip34-explorer] config subscription failed; using built-in defaults", { error });
    }
    try {
      this.offSchemaError = config.onSchemaError((err) => {
        this.logger.warn("[nip34-explorer] config schema error reported by shell", { code: err.code, error: err.error });
      });
    } catch (error) {
      this.logger.warn("[nip34-explorer] config schema error listener unavailable", { error });
    }
  }

  private applyValues(values: unknown): void {
    const normalized = normalizeConfig(values);
    this.currentConfig = normalized.config;
    this.currentSource = "shell";
    this.currentWarnings = normalized.warnings;
    for (const warning of normalized.warnings) this.logger.warn("[nip34-explorer] config value normalized", { warning });
  }

  openSettings(): void {
    if (!this.caps.config) return;
    try {
      config.openSettings();
    } catch (error) {
      this.logger.warn("[nip34-explorer] opening shell config settings failed", { error });
    }
  }

  teardown(): void {
    if (this.tornDown) return;
    this.tornDown = true;
    try { this.subscription?.close(); } catch (error) { this.logger.warn("[nip34-explorer] config subscription close failed", { error }); }
    this.subscription = undefined;
    try { this.offSchemaError?.(); } catch (error) { this.logger.warn("[nip34-explorer] config schema listener cleanup failed", { error }); }
    this.offSchemaError = undefined;
  }
}

export interface FollowsReadResult {
  follows: string[];
  error?: string;
}

export interface IdentityController {
  available: boolean;
  pubkey: string;
  ready: Promise<void>;
  getFollows(): Promise<FollowsReadResult>;
  teardown(): void;
}

export function createIdentityController(caps: RuntimeCapabilities, onChange: (pubkey: string) => void, logger: QueryLogger): IdentityController {
  let tornDown = false;
  let subscription: { close(): void } | undefined;
  const controller: IdentityController = {
    available: caps.identity,
    pubkey: "",
    ready: Promise.resolve(),
    async getFollows(): Promise<FollowsReadResult> {
      if (tornDown || !caps.identity || !controller.pubkey) return { follows: [] };
      try {
        const raw = await identity.getFollows();
        if (tornDown) return { follows: [] };
        const follows: string[] = [];
        const seen = new Set<string>();
        if (Array.isArray(raw)) {
          for (const value of raw) {
            const pubkey = normalizePubkey(value);
            if (pubkey && !seen.has(pubkey)) {
              seen.add(pubkey);
              follows.push(pubkey);
            }
          }
        }
        return { follows };
      } catch (error) {
        logger.warn("[nip34-explorer] identity follows read failed; continuing without follow ranking", { error });
        return { follows: [], error: error instanceof Error ? error.message : String(error) };
      }
    },
    teardown(): void {
      if (tornDown) return;
      tornDown = true;
      try { subscription?.close(); } catch (error) { logger.warn("[nip34-explorer] identity subscription close failed", { error }); }
      subscription = undefined;
    }
  };
  if (!caps.identity) {
    logger.warn("[nip34-explorer] shell identity domain unavailable; signed-out state is active", {});
    return controller;
  }
  const ready = (async () => {
    try {
      const pubkey = await identity.getPublicKey();
      controller.pubkey = typeof pubkey === "string" && /^[0-9a-f]{64}$/i.test(pubkey) ? pubkey.toLowerCase() : "";
      if (!tornDown) onChange(controller.pubkey);
    } catch (error) {
      controller.pubkey = "";
      logger.warn("[nip34-explorer] identity public key read failed; continuing signed out", { error });
      if (!tornDown) onChange("");
    }
    try {
      subscription = identity.onChanged((pubkey) => {
        if (tornDown) return;
        controller.pubkey = typeof pubkey === "string" && /^[0-9a-f]{64}$/i.test(pubkey) ? pubkey.toLowerCase() : "";
        onChange(controller.pubkey);
      });
    } catch (error) {
      logger.warn("[nip34-explorer] identity change subscription failed; continuing signed out", { error });
    }
  })();
  (controller as { ready: Promise<void> }).ready = ready;
  return controller;
}

export interface RepoOpenParseResult {
  ok: boolean;
  coordinate?: string;
  source?: "naddr" | "coordinate";
  error?: string;
}

export function parseRepoOpenPayload(payload: unknown): RepoOpenParseResult {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "Intent payload must be an object with naddr or coordinate." };
  }
  const record = payload as Record<string, unknown>;
  if (typeof record.naddr === "string" && record.naddr.trim()) {
    const decoded = decodeNaddr(record.naddr.trim());
    if (!decoded.ok) return { ok: false, error: `Invalid naddr payload: ${decoded.error}` };
    return { ok: true, coordinate: decoded.coordinate, source: "naddr" };
  }
  if (typeof record.coordinate === "string" && record.coordinate.trim()) {
    const parsed = parseRepoCoordinate(record.coordinate.trim());
    if (!parsed) return { ok: false, error: "Invalid coordinate payload; expected 30617:<pubkey>:<identifier>." };
    return { ok: true, coordinate: parsed.raw, source: "coordinate" };
  }
  return { ok: false, error: "Intent payload is missing naddr or coordinate." };
}

export interface IntentController {
  available: boolean;
  teardown(): void;
}

export function createIntentController(
  caps: RuntimeCapabilities,
  onOpen: (coordinate: string, sender: string) => void,
  onError: (message: string) => void,
  logger: QueryLogger
): IntentController {
  let tornDown = false;
  let subscription: { close(): void } | undefined;
  const controller: IntentController = {
    available: caps.intent,
    teardown(): void {
      if (tornDown) return;
      tornDown = true;
      try { subscription?.close(); } catch (error) { logger.warn("[nip34-explorer] intent subscription close failed", { error }); }
      subscription = undefined;
    }
  };
  if (!caps.intent) {
    logger.warn("[nip34-explorer] shell intent domain unavailable; incoming deliveries disabled", {});
    return controller;
  }
  const handleDelivery = (delivery: IntentDelivery): void => {
    if (tornDown) return;
    if (!delivery || delivery.convention !== "napplet:repo/open") {
      logger.warn("[nip34-explorer] ignoring repository delivery for unsupported convention", { convention: delivery?.convention });
      return;
    }
    const parsed = parseRepoOpenPayload(delivery.payload);
    if (!parsed.ok || !parsed.coordinate) {
      logger.warn("[nip34-explorer] repo/open delivery rejected", { sender: delivery.sender, error: parsed.error });
      onError(`Cannot open repository from intent: ${parsed.error ?? "invalid payload"}`);
      return;
    }
    const sender = typeof delivery.sender === "string" ? delivery.sender : "";
    onOpen(parsed.coordinate, sender);
  };
  try {
    subscription = intent.onDelivery(handleDelivery);
  } catch (error) {
    logger.warn("[nip34-explorer] intent delivery subscription failed; boot continues", { error });
  }
  return controller;
}

export interface LinkOpenOutcome {
  ok: boolean;
  fallback: "none" | "selectable";
  error?: string;
}

export async function openExternalLink(url: string, label: string, caps: RuntimeCapabilities, logger: QueryLogger): Promise<LinkOpenOutcome> {
  const valid = validateLinkUrl(url);
  if (!valid) {
    logger.warn("[nip34-explorer] blocked external link with disallowed URL", { url });
    return { ok: false, fallback: "selectable", error: "Blocked URL scheme; only http(s) links can be opened." };
  }
  if (!caps.link) {
    return { ok: false, fallback: "selectable", error: "Shell link domain unavailable; select or copy the URL manually." };
  }
  try {
    const result = await link.open(valid, { label });
    if (result && result.status === "denied") return { ok: false, fallback: "none", error: "The shell denied opening this link." };
    return { ok: true, fallback: "none" };
  } catch (error) {
    logger.warn("[nip34-explorer] link open failed", { url: valid, error });
    return { ok: false, fallback: "selectable", error: `Link open failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

const MAX_AVATAR_BYTES = 1536 * 1024;

export interface AvatarLoaderOptions {
  caps: RuntimeCapabilities;
  logger: QueryLogger;
  createObjectUrl?: (blob: Blob) => string;
}

export async function loadAvatarObjectUrl(url: string, options: AvatarLoaderOptions): Promise<string | undefined> {
  const valid = validateLinkUrl(url);
  if (!valid) {
    if (url) options.logger.warn("[nip34-explorer] avatar URL rejected because it is not http(s)", { url });
    return undefined;
  }
  if (!options.caps.resource) return undefined;
  try {
    const blob = await resource.bytes(valid);
    if (blob.size > MAX_AVATAR_BYTES) {
      options.logger.warn("[nip34-explorer] avatar rejected because it exceeds size cap", { url: valid, size: blob.size });
      return undefined;
    }
    if (!blob.type.startsWith("image/") || blob.type === "image/svg+xml") {
      options.logger.warn("[nip34-explorer] avatar rejected because MIME type is not allowed", { url: valid, type: blob.type });
      return undefined;
    }
    const create = options.createObjectUrl ?? ((value: Blob) => URL.createObjectURL(value));
    return create(blob);
  } catch (error) {
    options.logger.warn("[nip34-explorer] avatar fetch failed; using initials", { url: valid, error });
    return undefined;
  }
}

export type { ExplorerConfig };

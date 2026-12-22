import type { Runtime, ServiceHandler } from "@kehto/runtime";
import type { LinkOpenErrorCode, LinkOpenMessage, LinkOpenOptions, LinkOpenResultMessage } from "@napplet/nap/link/types";

export interface LinkIdentity {
  readonly title?: string;
  readonly catalogId?: string;
  readonly artifactHash?: string;
  /** Publisher pubkey when the manifest is a signed event. */
  readonly author?: string;
}

export interface LinkPromptContext {
  readonly windowId: string;
  readonly url: URL;
  readonly hostname: string;
  /** Unicode display form when the hostname uses punycode labels. */
  readonly displayHostname: string;
  readonly isIdn: boolean;
  /** Untrusted napplet-supplied prompt hint; never proof of destination. */
  readonly label?: string;
  readonly identity?: LinkIdentity;
}

export type LinkPromptChoice = "allow" | "deny" | "allow-host" | "deny-host" | "cancel";

export interface LinkDecisionStore {
  get(scope: string, hostname: string): "allow" | "deny" | undefined;
  set(scope: string, hostname: string, decision: "allow" | "deny", persist: "host" | "all"): void;
}

export interface LinkPolicy {
  readonly openExternal: (url: URL) => boolean;
  readonly confirm?: (windowId: string, url: URL, context?: LinkPromptContext) => boolean | Promise<boolean>;
  readonly prompt?: (context: LinkPromptContext) => LinkPromptChoice | Promise<LinkPromptChoice>;
  readonly getIdentity?: (windowId: string) => LinkIdentity | undefined | Promise<LinkIdentity | undefined>;
  readonly scopeKey?: (windowId: string) => string;
  readonly decisionStore?: LinkDecisionStore;
  readonly rateLimitPerMinute?: number;
  readonly allowHttpLocalhost?: boolean;
}

const isLocalhost = (hostname: string): boolean => {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "::1" || host.startsWith("127.");
};

const PUNYCODE_BASE = 36;
const PUNYCODE_TMIN = 1;
const PUNYCODE_TMAX = 26;
const PUNYCODE_SKEW = 38;
const PUNYCODE_DAMP = 700;
const PUNYCODE_INITIAL_BIAS = 72;
const PUNYCODE_INITIAL_N = 128;

const adapt = (deltaInput: number, numPoints: number, firstTime: boolean): number => {
  let delta = firstTime ? Math.floor(deltaInput / PUNYCODE_DAMP) : deltaInput >> 1;
  delta += Math.floor(delta / numPoints);
  let k = 0;
  while (delta > ((PUNYCODE_BASE - PUNYCODE_TMIN) * PUNYCODE_TMAX) >> 1) {
    delta = Math.floor(delta / (PUNYCODE_BASE - PUNYCODE_TMIN));
    k += PUNYCODE_BASE;
  }
  return k + Math.floor(((PUNYCODE_BASE - PUNYCODE_TMIN + 1) * delta) / (delta + PUNYCODE_SKEW));
};

const decodePunycodeLabel = (label: string): string | null => {
  if (!label.toLowerCase().startsWith("xn--")) return label;
  const input = label.slice(4);
  if (!input) return null;
  const output: number[] = [];
  const delimiter = input.lastIndexOf("-");
  let index = 0;
  if (delimiter >= 0) {
    for (let i = 0; i < delimiter; i += 1) output.push(input.charCodeAt(i));
    index = delimiter + 1;
  }
  let n = PUNYCODE_INITIAL_N;
  let i = 0;
  let bias = PUNYCODE_INITIAL_BIAS;
  while (index < input.length) {
    const oldI = i;
    let w = 1;
    for (let k = PUNYCODE_BASE; ; k += PUNYCODE_BASE) {
      if (index >= input.length) return null;
      const char = input[index++]!;
      const code = char >= "0" && char <= "9" ? char.charCodeAt(0) - 22
        : char >= "a" && char <= "z" ? char.charCodeAt(0) - 97
        : char >= "A" && char <= "Z" ? char.charCodeAt(0) - 65
        : 36;
      if (code >= PUNYCODE_BASE) return null;
      if (code > Math.floor((0x7fffffff - i) / w)) return null;
      i += code * w;
      const t = k <= bias ? PUNYCODE_TMIN : k >= bias + PUNYCODE_TMAX ? PUNYCODE_TMAX : k - bias;
      if (code < t) break;
      const baseMinusT = PUNYCODE_BASE - t;
      if (w > Math.floor(0x7fffffff / baseMinusT)) return null;
      w *= baseMinusT;
    }
    const outLength = output.length + 1;
    bias = adapt(i - oldI, outLength, oldI === 0);
    if (Math.floor(i / outLength) > 0x7fffffff - n) return null;
    n += Math.floor(i / outLength);
    i %= outLength;
    if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return null;
    output.splice(i, 0, n);
    i += 1;
  }
  try { return String.fromCodePoint(...output); }
  catch { return null; }
};

/** Decode punycode labels for display while preserving the original hostname separately. */
export function decodeIdnHostname(hostname: string): { display: string; isIdn: boolean } {
  const labels = hostname.split(".");
  let isIdn = false;
  const decoded = labels.map((label) => {
    if (!label.toLowerCase().startsWith("xn--")) return label;
    isIdn = true;
    return decodePunycodeLabel(label) ?? label;
  });
  return { display: decoded.join("."), isIdn };
}

export function createLinkDecisionStore(storage: Pick<Storage, "getItem" | "setItem">, key = "platform:link-policy:v1"): LinkDecisionStore {
  type ScopeRecord = { all?: "allow" | "deny"; hosts?: Record<string, "allow" | "deny"> };
  const load = (): Record<string, ScopeRecord> => {
    try {
      const parsed: unknown = JSON.parse(storage.getItem(key) ?? "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      return parsed as Record<string, ScopeRecord>;
    } catch { return {}; }
  };
  const save = (value: Record<string, ScopeRecord>): void => {
    try { storage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  };
  return {
    get(scope, hostname) {
      const record = load()[scope];
      if (!record) return undefined;
      return record.hosts?.[hostname] ?? record.all;
    },
    set(scope, hostname, decision, persist) {
      const state = load();
      const record = state[scope] ?? {};
      if (persist === "all") record.all = decision;
      else record.hosts = { ...(record.hosts ?? {}), [hostname]: decision };
      state[scope] = record;
      save(state);
    }
  };
}

const denied = (id: string, error: LinkOpenErrorCode): LinkOpenResultMessage => ({
  type: "link.open.result",
  id,
  status: "denied",
  error
});

function createPolicyLinkService(policy: LinkPolicy): ServiceHandler {
  const rate = new Map<string, number[]>();
  const limitPerMinute = policy.rateLimitPerMinute ?? 20;

  const hitRateLimit = (windowId: string): boolean => {
    const now = Date.now();
    const timestamps = (rate.get(windowId) ?? []).filter((stamp) => now - stamp < 60_000);
    if (timestamps.length >= limitPerMinute) {
      rate.set(windowId, timestamps);
      return true;
    }
    timestamps.push(now);
    rate.set(windowId, timestamps);
    return false;
  };

  const openAndRespond = (url: URL, id: string, send: (message: LinkOpenResultMessage) => void): void => {
    try {
      if (policy.openExternal(url)) {
        send({ type: "link.open.result", id, status: "opened" });
      } else {
        send(denied(id, "browser-failure"));
      }
    } catch {
      send(denied(id, "browser-failure"));
    }
  };

  return {
    descriptor: {
      name: "link",
      version: "1.0.0",
      description: "Policy-mediated user-visible navigation"
    },
    onWindowDestroyed(windowId) { rate.delete(windowId); },
    handleMessage(windowId, message, send) {
      const request = message as unknown as Partial<LinkOpenMessage>;
      const id = typeof request.id === "string" ? request.id : "";
      if (request.type !== "link.open" || typeof request.url !== "string") {
        send(denied(id, "invalid-url"));
        return;
      }

      let url: URL;
      try {
        url = new URL(request.url);
      } catch {
        send(denied(id, "invalid-url"));
        return;
      }

      if (url.protocol !== "https:" && url.protocol !== "http:") {
        send(denied(id, "unsupported-scheme"));
        return;
      }
      if (url.protocol === "http:" && !(policy.allowHttpLocalhost && isLocalhost(url.hostname))) {
        send(denied(id, "blocked-by-policy"));
        return;
      }
      if (url.username || url.password) {
        send(denied(id, "blocked-by-policy"));
        return;
      }
      if (hitRateLimit(windowId)) {
        send(denied(id, "blocked-by-policy"));
        return;
      }

      const options = typeof request.options === "object" && request.options !== null
        ? request.options as LinkOpenOptions : undefined;
      const label = typeof options?.label === "string" ? options.label.slice(0, 500) : undefined;
      const idn = decodeIdnHostname(url.hostname);
      const scope = policy.scopeKey?.(windowId) ?? windowId;
      const stored = policy.decisionStore?.get(scope, url.hostname);
      if (stored === "allow") { openAndRespond(url, id, send); return; }
      if (stored === "deny") { send(denied(id, "user-denied")); return; }

      void Promise.resolve(policy.getIdentity?.(windowId)).then(async (identity) => {
        const context: LinkPromptContext = {
          windowId,
          url,
          hostname: url.hostname,
          displayHostname: idn.display,
          isIdn: idn.isIdn,
          ...(label === undefined ? {} : { label }),
          ...(identity === undefined ? {} : { identity })
        };
        if (policy.prompt) {
          const choice = await policy.prompt(context);
          if (choice === "allow-host" || choice === "deny-host") {
            const decision = choice === "allow-host" ? "allow" : "deny";
            policy.decisionStore?.set(scope, url.hostname, decision, "host");
            if (decision === "deny") { send(denied(id, "user-denied")); return; }
            openAndRespond(url, id, send);
            return;
          }
          if (choice !== "allow") { send(denied(id, "user-denied")); return; }
          openAndRespond(url, id, send);
          return;
        }
        if (policy.confirm) {
          const confirmed = await policy.confirm(windowId, url, context);
          if (!confirmed) { send(denied(id, "user-denied")); return; }
          openAndRespond(url, id, send);
          return;
        }
        openAndRespond(url, id, send);
      }).catch(() => send(denied(id, "user-denied")));
    }
  };
}

export function registerLinkService(runtime: Runtime, policy: LinkPolicy): void {
  runtime.registerService("link", createPolicyLinkService(policy));
}

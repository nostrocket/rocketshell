export const OPTIONAL_DOMAINS = ["identity", "storage", "resource", "theme", "link", "config", "intent"] as const;
export type OptionalDomain = typeof OPTIONAL_DOMAINS[number];

export interface RuntimeCapabilities {
  shell: boolean;
  outbox: boolean;
  identity: boolean;
  storage: boolean;
  resource: boolean;
  theme: boolean;
  link: boolean;
  config: boolean;
  intent: boolean;
  availableDomains: string[];
  missingOptional: OptionalDomain[];
}

interface NappletNamespace {
  [key: string]: unknown;
}

export function getNappletNamespace(win: unknown = typeof window !== "undefined" ? window : undefined): NappletNamespace | undefined {
  if (!win || typeof win !== "object") return undefined;
  const candidate = (win as { napplet?: unknown }).napplet;
  return candidate && typeof candidate === "object" ? candidate as NappletNamespace : undefined;
}

function present(namespace: NappletNamespace | undefined, domain: string): boolean {
  if (!namespace) return false;
  const value = namespace[domain];
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

export function detectCapabilities(win: unknown = typeof window !== "undefined" ? window : undefined): RuntimeCapabilities {
  const namespace = getNappletNamespace(win);
  const shell = Boolean(namespace);
  const outbox = present(namespace, "outbox");
  const flags = {
    identity: present(namespace, "identity"),
    storage: present(namespace, "storage"),
    resource: present(namespace, "resource"),
    theme: present(namespace, "theme"),
    link: present(namespace, "link"),
    config: present(namespace, "config"),
    intent: present(namespace, "intent")
  };
  const missingOptional = OPTIONAL_DOMAINS.filter((domain) => !flags[domain]);
  const availableDomains = ["outbox", ...OPTIONAL_DOMAINS].filter((domain) => domain === "outbox" ? outbox : flags[domain as OptionalDomain]);
  return {
    shell,
    outbox,
    ...flags,
    availableDomains,
    missingOptional
  };
}

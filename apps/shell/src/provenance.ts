export type ProvenanceKind = "local" | "remote";

export interface ProvenanceInfo {
  readonly provenance: ProvenanceKind;
  readonly authorPubkey?: string | undefined;
}

export interface ProvenancePresentation {
  readonly kind: ProvenanceKind;
  readonly visibleLabel: string;
  readonly accessibleLabel: string;
  readonly title: string;
}

export const shortPubkey = (pubkey: string): string =>
  pubkey.length > 12 ? pubkey.slice(0, 6) + "…" + pubkey.slice(-4) : pubkey;

/**
 * Presentation for a window provenance badge. Only verified installation records
 * produce a verified-sounding label; unknown or missing records have no label.
 */
export const provenancePresentation = (info: ProvenanceInfo | undefined): ProvenancePresentation | undefined => {
  if (!info) return undefined;
  if (info.provenance === "local") {
    const accessibleLabel = "Provenance: Built-in trusted-local napplet";
    return { kind: "local", visibleLabel: "Built-in", accessibleLabel, title: accessibleLabel };
  }
  if (!info.authorPubkey) {
    const accessibleLabel = "Provenance: Remote manifest-verified napplet";
    return { kind: "remote", visibleLabel: "Verified", accessibleLabel, title: accessibleLabel };
  }
  const short = shortPubkey(info.authorPubkey);
  const accessibleLabel = "Provenance: Remote manifest-verified napplet. Author " + short + ".";
  return {
    kind: "remote",
    visibleLabel: "Verified · " + short,
    accessibleLabel,
    title: accessibleLabel
  };
};

const DOMAIN_LABELS: Readonly<Record<string, string>> = {
  shell: "Shell basics (lifecycle and readiness)",
  identity: "Your Nostr identity",
  outbox: "Publishing and reading events through relays",
  relay: "Relay connections",
  resource: "Fetching linked resources",
  config: "App settings",
  theme: "Shell theme colors",
  intent: "Opening links and items in other apps",
  inc: "Shared incremental data",
  link: "Opening external links",
  upload: "Uploading files to media servers",
  storage: "Local app storage"
};

export const describeDomain = (domain: string): string =>
  DOMAIN_LABELS[domain] ?? domain;

export const describeDomains = (domains: readonly string[]): readonly string[] =>
  domains.map((domain) => describeDomain(domain));

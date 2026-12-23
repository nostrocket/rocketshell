export type IdentityKind = "signed-out" | "extension" | "ephemeral";

export interface IdentityPresentationInput {
  readonly pubkey?: string | undefined;
  readonly ephemeral: boolean;
  readonly profileName?: string | undefined;
  readonly displayName?: string | undefined;
}

export interface IdentityPresentation {
  readonly kind: IdentityKind;
  readonly kindLabel: string;
  /** Visible text inside the compact profile trigger; keeps per-kind labels distinct. */
  readonly triggerLabel: string;
  readonly accessibleName: string;
  readonly detail: string;
  readonly avatarFallback: string;
}

export const describeIdentity = (input: IdentityPresentationInput): IdentityPresentation => {
  if (!input.pubkey) {
    return {
      kind: "signed-out",
      kindLabel: "Not connected",
      triggerLabel: "Not connected",
      accessibleName: "Not connected. Identity menu",
      detail: "Not connected. Connect a browser extension signer or create an ephemeral local identity to sign and publish.",
      avatarFallback: "R"
    };
  }
  if (input.ephemeral) {
    const name = "ephemeral";
    return {
      kind: "ephemeral",
      kindLabel: "Ephemeral local identity",
      triggerLabel: name,
      accessibleName: "Ephemeral local identity, " + name + ". Identity menu",
      detail: "Ephemeral local identity: lives only in this browser session. You can publish while this tab stays open, but the key and preferences are not saved after a reload.",
      avatarFallback: name.slice(0, 2).toUpperCase()
    };
  }
  const name = input.displayName || input.profileName || undefined;
  const triggerLabel = name || input.pubkey.slice(0, 8) + "…";
  return {
    kind: "extension",
    kindLabel: "Extension signer",
    triggerLabel,
    accessibleName: "Extension signer, " + triggerLabel + ". Identity menu",
    detail: "Extension signer: signing requests go to your browser extension; your private key stays in the extension and the identity persists across reloads.",
    avatarFallback: (name || input.pubkey).slice(0, 2).toUpperCase()
  };
};

export const connectionAnnouncement = (method: "nip07" | "ephemeral"): string =>
  method === "nip07"
    ? "Connected with extension signer."
    : "Connected with an ephemeral local identity (this session only).";

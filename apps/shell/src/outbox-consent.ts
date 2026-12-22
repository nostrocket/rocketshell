import { gsap } from "gsap";
import type { OutboxPublishConsentContext } from "@platform/kehto-adapters";

export interface OutboxConsentRequester {
  readonly title?: string;
  readonly catalogId?: string;
  readonly artifactHash?: string;
  readonly author?: string;
}

export interface OutboxConsentContext extends OutboxPublishConsentContext {
  readonly requester?: OutboxConsentRequester;
}

export type OutboxConsentChoice = "allow" | "allow-napplet" | "deny";

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const previewContent = (content: unknown): string => {
  const text = typeof content === "string" ? content : "";
  if (text.length <= 600) return text;
  return text.slice(0, 600) + "…";
};

export function openOutboxConsent(context: OutboxConsentContext, reducedMotion: boolean): Promise<OutboxConsentChoice> {
  return new Promise((resolve) => {
    const overlay = element("div", "napplet-settings-overlay");
    const dialog = element("div", "napplet-settings-dialog upload-consent-dialog");
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Allow event publication");
    const header = element("header", "napplet-settings-header");
    header.append(element("h2", undefined, "Allow event publication?"));
    const body = element("div", "napplet-settings-fields");

    const requester = element("section", "link-prompt-section");
    requester.append(element("h3", undefined, "Requested by"));
    const identity = context.requester;
    requester.append(element("p", "link-prompt-identity", identity?.title ?? "Unknown Napplet"));
    if (identity?.catalogId) requester.append(element("p", "link-prompt-meta", "Catalog ID: " + identity.catalogId));
    if (identity?.artifactHash) requester.append(element("p", "link-prompt-meta", "Artifact: " + identity.artifactHash));
    if (identity?.author) requester.append(element("p", "link-prompt-meta", "Author: " + identity.author));

    const eventSection = element("section", "link-prompt-section");
    eventSection.append(element("h3", undefined, "Event to sign and publish"));
    const kind = typeof context.event.kind === "number" ? context.event.kind : "unknown";
    eventSection.append(element("p", "link-prompt-meta", "Kind: " + String(kind)));
    if (context.author) eventSection.append(element("p", "link-prompt-meta", "Signing key: " + context.author));
    const content = previewContent(context.event.content);
    eventSection.append(element("pre", "upload-consent-preview-text", content.length > 0 ? content : "(empty content)"));
    const tags = Array.isArray(context.event.tags) ? context.event.tags : [];
    if (tags.length > 0) {
      eventSection.append(element("p", "link-prompt-meta", "Tags: " + tags.slice(0, 12).map((tag) => Array.isArray(tag) ? tag.join(":") : String(tag)).join(", ")));
      if (tags.length > 12) eventSection.append(element("p", "link-prompt-meta", "…and " + String(tags.length - 12) + " more tags"));
    }

    const destination = element("section", "link-prompt-section");
    destination.append(element("h3", undefined, "Destination relays"));
    const options = context.options;
    if (options?.toInboxes && options.toInboxes.length > 0) {
      destination.append(element("p", "link-prompt-meta", "Recipient inboxes: " + options.toInboxes.join(", ")));
    }
    if (options?.relays && options.relays.length > 0) {
      destination.append(element("p", "link-prompt-meta", "Explicit relays: " + options.relays.join(", ")));
    }
    if (options?.toOutbox === false) destination.append(element("p", "link-prompt-meta", "Own outbox relays: excluded"));
    if (context.requiredRelays.length > 0) {
      destination.append(element("p", "link-prompt-meta", "Required relays:"));
      destination.append(element("ul", "link-prompt-list", context.requiredRelays.map((relay) => relay).join("\n")));
    }
    destination.append(element("p", "link-prompt-meta", "Publish targets (" + String(context.relays.length) + "): " + context.relays.join(", ")));
    destination.append(element("p", "link-prompt-warning", "Published events are public and durable. Anyone with a relay may read and copy them."));

    body.append(requester, eventSection, destination);
    const footer = element("footer", "napplet-settings-footer link-prompt-actions");
    let settled = false;
    const finish = (choice: OutboxConsentChoice): void => {
      if (settled) return;
      settled = true;
      document.removeEventListener("keydown", onKeydown);
      if (reducedMotion) overlay.remove();
      else {
        gsap.to(dialog, {
          autoAlpha: 0, y: 8, duration: 0.14, ease: "power2.in",
          onComplete: () => overlay.remove()
        });
      }
      resolve(choice);
    };
    const addButton = (text: string, choice: OutboxConsentChoice, className?: string): void => {
      const button = element("button", className, text);
      button.type = "button";
      button.addEventListener("click", () => finish(choice));
      footer.append(button);
    };
    addButton("Allow once", "allow", "link-prompt-allow");
    addButton("Always allow this Napplet", "allow-napplet");
    addButton("Cancel", "deny", "link-prompt-deny");
    const onKeydown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") { event.preventDefault(); finish("deny"); }
    };
    document.addEventListener("keydown", onKeydown);
    overlay.addEventListener("click", (event) => { if (event.target === overlay) finish("deny"); });
    dialog.append(header, body, footer);
    overlay.append(dialog);
    document.body.append(overlay);
    if (!reducedMotion) {
      gsap.fromTo(dialog,
        { autoAlpha: 0, y: -12, scale: 0.98 },
        { autoAlpha: 1, y: 0, scale: 1, duration: 0.24, ease: "power3.out" });
    }
    footer.querySelector<HTMLButtonElement>("button")?.focus();
  });
}

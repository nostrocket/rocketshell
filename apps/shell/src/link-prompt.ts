import { gsap } from "gsap";
import type { LinkPromptChoice, LinkPromptContext } from "@platform/host-services";

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

export function openLinkPrompt(context: LinkPromptContext, reducedMotion: boolean): Promise<LinkPromptChoice> {
  return new Promise((resolve) => {
    const overlay = element("div", "napplet-settings-overlay");
    const dialog = element("div", "napplet-settings-dialog link-prompt-dialog");
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Open external link");
    const header = element("header", "napplet-settings-header");
    header.append(element("h2", undefined, "Open external link?"));
    const body = element("div", "napplet-settings-fields");
    const identity = context.identity;
    const requester = element("section", "link-prompt-section");
    requester.append(element("h3", undefined, "Requested by"));
    requester.append(element("p", "link-prompt-identity", identity?.title ?? "Unknown Napplet"));
    if (identity?.catalogId) requester.append(element("p", "link-prompt-meta", "Catalog ID: " + identity.catalogId));
    if (identity?.artifactHash) requester.append(element("p", "link-prompt-meta", "Artifact: " + identity.artifactHash));
    if (identity?.author) requester.append(element("p", "link-prompt-meta", "Author: " + identity.author));
    const destination = element("section", "link-prompt-section");
    destination.append(element("h3", undefined, "Destination"));
    const urlLine = element("p", "link-prompt-url", context.url.href);
    destination.append(urlLine);
    const hostLine = element("p", "link-prompt-host", "Host: " + (context.isIdn
      ? context.displayHostname + " (" + context.hostname + ")"
      : context.hostname));
    destination.append(hostLine);
    if (context.isIdn) {
      destination.append(element("p", "link-prompt-warning", "Internationalized (punycode) hostname. Verify every character before allowing."));
    }
    const rawHost = context.hostname.replace(/^\[|\]$/g, "");
    if (/^\d+\.\d+\.\d+\.\d+$/.test(rawHost) || rawHost.includes(":")) {
      destination.append(element("p", "link-prompt-warning", "This destination is an IP address, not a named site."));
    }
    if (context.label !== undefined) {
      const labelSection = element("section", "link-prompt-section");
      labelSection.append(element("h3", undefined, "Napplet prompt text (unverified)"));
      labelSection.append(element("p", "link-prompt-label", context.label));
      body.append(labelSection);
    }
    body.append(requester, destination);
    const footer = element("footer", "napplet-settings-footer link-prompt-actions");
    let settled = false;
    const finish = (choice: LinkPromptChoice): void => {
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
    const addButton = (text: string, choice: LinkPromptChoice, className?: string): void => {
      const button = element("button", className, text);
      button.type = "button";
      button.addEventListener("click", () => finish(choice));
      footer.append(button);
    };
    addButton("Allow once", "allow", "link-prompt-allow");
    addButton("Always allow this host", "allow-host");
    addButton("Deny", "deny", "link-prompt-deny");
    addButton("Always deny this host", "deny-host");
    addButton("Cancel", "cancel");
    const onKeydown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") { event.preventDefault(); finish("cancel"); }
    };
    document.addEventListener("keydown", onKeydown);
    overlay.addEventListener("click", (event) => { if (event.target === overlay) finish("cancel"); });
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

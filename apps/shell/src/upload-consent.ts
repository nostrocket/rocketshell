import { gsap } from "gsap";
import type { UploadConsentChoice, UploadConsentContext } from "@platform/host-services";

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MiB";
};

export function openUploadConsent(context: UploadConsentContext, reducedMotion: boolean): Promise<UploadConsentChoice> {
  return new Promise((resolve) => {
    const overlay = element("div", "napplet-settings-overlay");
    const dialog = element("div", "napplet-settings-dialog upload-consent-dialog");
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Allow file upload");
    const header = element("header", "napplet-settings-header");
    header.append(element("h2", undefined, "Allow file upload?"));
    const body = element("div", "napplet-settings-fields");

    const requester = element("section", "link-prompt-section");
    requester.append(element("h3", undefined, "Requested by"));
    const identity = context.requester;
    requester.append(element("p", "link-prompt-identity", identity?.title ?? "Unknown Napplet"));
    if (identity?.catalogId) requester.append(element("p", "link-prompt-meta", "Catalog ID: " + identity.catalogId));
    if (identity?.artifactHash) requester.append(element("p", "link-prompt-meta", "Artifact: " + identity.artifactHash));
    if (identity?.author) requester.append(element("p", "link-prompt-meta", "Author: " + identity.author));

    const file = element("section", "link-prompt-section");
    file.append(element("h3", undefined, "File"));
    file.append(element("p", "upload-consent-file", (context.filename ?? "Untitled") + " — " + context.mimeType + " — " + formatBytes(context.size)));
    file.append(element("p", "link-prompt-meta", "Rail: " + context.rail));

    const destination = element("section", "link-prompt-section");
    destination.append(element("h3", undefined, "Destination server"));
    destination.append(element("p", "link-prompt-url", context.server));
    destination.append(element("p", "link-prompt-meta", "Endpoint: " + context.destination));

    const privacy = element("section", "link-prompt-section");
    privacy.append(element("h3", undefined, "Privacy and visibility"));
    if (context.metadataFound && context.metadataStripped) {
      privacy.append(element("p", "upload-consent-meta", "Embedded metadata (such as EXIF, GPS, or text chunks) was detected and will be stripped before upload."));
    } else if (context.metadataFound && !context.metadataStripped) {
      privacy.append(element("p", "link-prompt-warning", "Embedded metadata (such as EXIF or GPS location) was detected and will be uploaded unchanged."));
    } else if (context.stripMetadataPolicy) {
      privacy.append(element("p", "link-prompt-meta", "Metadata stripping is enabled; no embedded EXIF or text metadata was detected."));
    }
    privacy.append(element("p", "link-prompt-warning", "Uploaded URLs are public and durable. Do not upload private or sensitive files."));

    const previewSection = element("section", "link-prompt-section");
    previewSection.append(element("h3", undefined, "Preview"));
    let previewUrl: string | undefined;
    if (context.preview && context.preview.bytes && context.preview.mimeType.startsWith("image/")) {
      previewUrl = URL.createObjectURL(new Blob([context.preview.bytes.slice()], { type: context.preview.mimeType }));
      const image = element("img", "upload-consent-preview");
      image.src = previewUrl;
      image.alt = "Upload preview";
      previewSection.append(image);
    } else if (context.preview && context.preview.text !== undefined) {
      previewSection.append(element("pre", "upload-consent-preview-text", context.preview.text));
    } else {
      previewSection.append(element("p", "link-prompt-meta", "No inline preview available for this file."));
    }

    body.append(requester, file, destination, privacy, previewSection);
    const footer = element("footer", "napplet-settings-footer link-prompt-actions");
    let settled = false;
    const finish = (choice: UploadConsentChoice): void => {
      if (settled) return;
      settled = true;
      document.removeEventListener("keydown", onKeydown);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      if (reducedMotion) overlay.remove();
      else {
        gsap.to(dialog, {
          autoAlpha: 0, y: 8, duration: 0.14, ease: "power2.in",
          onComplete: () => overlay.remove()
        });
      }
      resolve(choice);
    };
    const addButton = (text: string, choice: UploadConsentChoice, className?: string): void => {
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

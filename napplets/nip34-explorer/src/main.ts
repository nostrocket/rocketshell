import "./styles.css";
import { mountNip34Explorer } from "./ui/app";

declare global {
  interface Window {
    __nip34Explorer?: { teardown(): void; ready: Promise<void> };
  }
}

function renderFatalRoot(message: string): void {
  console.error("[nip34-explorer] fatal boot failure:", message);
  const fallback = document.createElement("div");
  fallback.className = "error-state";
  fallback.setAttribute("role", "alert");
  fallback.setAttribute("aria-live", "assertive");
  const eyebrow = document.createElement("span");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = "NIP-34 Explorer";
  const heading = document.createElement("h1");
  heading.textContent = "Explorer failed to start";
  const detail = document.createElement("p");
  detail.textContent = message;
  fallback.append(eyebrow, heading, detail);
  document.body.appendChild(fallback);
}

const root = document.getElementById("app");
if (!root) {
  renderFatalRoot("The #app mount element is missing from the page.");
} else {
  try {
    const instance = mountNip34Explorer(root);
    window.__nip34Explorer = { teardown: instance.teardown, ready: instance.ready };
    instance.ready.catch((error: unknown) => {
      console.error("[nip34-explorer] ready promise rejected", error);
      if (!root.hasChildNodes()) renderFatalRoot(error instanceof Error ? error.message : String(error));
    });
  } catch (error) {
    console.error("[nip34-explorer] fatal boot failure", error);
    root.replaceChildren();
    renderFatalRoot(error instanceof Error ? error.message : String(error));
  }
}

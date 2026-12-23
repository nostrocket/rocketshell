import { identity, intent, outbox, resource, storage, themeGet, themeOnChanged } from "@napplet/sdk";
import { gsap } from "gsap";
import "./styles.css";
import { meritSlices } from "./distribution";
import { ROCKET_VIEW_CONVENTION, parseRocketViewPayload } from "./intent";
import { avatarHue, avatarLabel } from "./profiles";
import { NOSTROCKET_COORDINATE } from "./rockets";
import { createSession, type NostrocketSession, type PickerView, type SessionDeps, type SessionListeners, type StateView } from "./session";
import { aggregateMeritHoldings, firstTag, type NostrEvent } from "./state";

declare global { interface Window { napplet?: { theme?: { get?: unknown }; resource?: unknown; identity?: { onChanged?: unknown } } } }
const app = (() => {
  const element = document.querySelector<HTMLElement>("#app");
  if (!element) throw new Error("Application root is missing.");
  return element;
})();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const number = new Intl.NumberFormat("en-US");
const short = (value: string) => `${value.slice(0, 8)}…${value.slice(-8)}`;
const escapeHtml = (value: string) => value.replace(/[&<>\"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[char]!);
let currentRelays: string[] = [];
let selectedCoordinate = NOSTROCKET_COORDINATE;
let session: NostrocketSession;

function activateRocket(coordinate: string, relays: string[]): Promise<void> {
  return session.activateRocket(coordinate, relays);
}

function load(): Promise<void> {
  return session.load();
}

function setStatus(text: string): void {
  const status = document.querySelector<HTMLOutputElement>("#status");
  if (status) status.textContent = text;
}

const holderName = (view: StateView, owner: string): string => view.profiles.get(owner)?.name ?? short(owner);
const holderAvatar = (view: StateView, owner: string): string => {
  const name = view.profiles.get(owner)?.name;
  const url = view.avatarUrls.get(owner);
  return `<span class="holder-avatar" data-avatar-holder="${escapeHtml(owner)}" style="--avatar-hue:${avatarHue(owner)}">
    <span class="avatar-fallback" aria-hidden="true">${escapeHtml(avatarLabel(name, owner))}</span>
    ${url ? `<img src="${escapeHtml(url)}" data-avatar-owner="${owner}" alt="">` : ""}
  </span>`;
};

function bindAvatarError(image: HTMLImageElement): void {
  image.addEventListener("error", () => {
    console.warn("Holder avatar could not be decoded; using generated fallback", { owner: image.dataset.avatarOwner });
    image.remove();
  }, { once: true });
}

function applyTheme(theme?: { colors: { background: string; text: string; primary: string } }): void {
  if (!theme) return;
  const valid = /^#[0-9a-f]{6}$/i;
  const { background, text, primary } = theme.colors;
  if (![background, text, primary].every((color) => valid.test(color))) {
    console.warn("Shell theme rejected because colors are not six-digit hex values", { background, text, primary });
    return;
  }
  const root = document.documentElement;
  root.style.setProperty("--background", background);
  root.style.setProperty("--text", text);
  root.style.setProperty("--primary", primary);
  root.style.setProperty("--surface", `color-mix(in srgb, ${text} 5%, ${background})`);
  root.style.setProperty("--line", `color-mix(in srgb, ${text} 18%, ${background})`);
  root.style.setProperty("--muted", `color-mix(in srgb, ${text} 62%, ${background})`);
  root.style.setProperty("--error", `color-mix(in srgb, #d64545 70%, ${text})`);
}

function renderState(view: StateView): void {
  selectedCoordinate = view.selectedCoordinate;
  currentRelays = view.relays;
  const event = view.event;
  const selectedRocket = view.rockets.find(({ coordinate }) => coordinate === view.selectedCoordinate) ?? { coordinate: view.selectedCoordinate, name: firstTag(event, "d") ?? "Rocket", author: event.pubkey };
  const holdings = aggregateMeritHoldings(event);
  const slices = meritSlices(holdings);
  const total = holdings.reduce((sum, holding) => sum + holding.merits, 0n);
  const meritLots = holdings.reduce((sum, holding) => sum + holding.lots.length, 0);
  const bitcoin = firstTag(event, "bitcoin")?.split(":") ?? [];
  const pendingRequests = view.pendingRequests;
  const pendingError = view.pendingError;
  app.innerHTML = `<article class="state-view">
    <header class="masthead"><div><span class="eyebrow">Microsubjective Blockchain</span><h1>${escapeHtml(selectedRocket.name)}</h1><p>${escapeHtml(firstTag(event, "mission") ?? "Mission unavailable")}</p></div><button id="refresh" type="button">Refresh state</button></header>
    <div class="rocket-picker"><label for="rocket-select">View rocket</label><div><select id="rocket-select">${view.rockets.map((rocket) => `<option value="${escapeHtml(rocket.coordinate)}"${rocket.coordinate === view.selectedCoordinate ? " selected" : ""}>${escapeHtml(rocket.name)}</option>`).join("")}</select><span id="picker-summary">${view.rockets.length} discovered via kind 31108 · ${escapeHtml(view.trustSummary)}</span></div></div>
    <section class="summary" aria-label="State summary"><div><span>Total merit</span><strong>${number.format(total)}</strong></div><div><span>Holders</span><strong>${holdings.length}</strong></div><div><span>Merit lots</span><strong>${meritLots}</strong></div></section>
    <div class="ownership-layout">
      <figure class="distribution" aria-labelledby="distribution-title" aria-describedby="distribution-description">
        <h2 id="distribution-title">Merit distribution</h2>
        <svg viewBox="0 0 100 100" role="img">${slices.map((slice) => `<path d="${slice.path}" fill="${slice.color}"><title>${escapeHtml(holderName(view, slice.owner))}: ${slice.percent.toFixed(2)}%</title></path>`).join("")}</svg>
        <figcaption id="distribution-description">Slice colors match holder rows. Percentages use current merit totals.</figcaption>
      </figure>
      <section class="holdings" aria-labelledby="holdings-title"><header><div><h2 id="holdings-title">Merit holders</h2></div><span>${holdings.length} current holders</span></header>
        <ol>${holdings.map((holding, index) => { const slice = slices[index]; const percent = slice?.percent ?? 0; const name = holderName(view, holding.owner); return `<li class="holding" style="--slice:${slice?.color ?? "var(--primary)"}"><details><summary><span class="rank"><i></i>${String(index + 1).padStart(2, "0")}</span><span class="identity">${holderAvatar(view, holding.owner)}<span class="owner"><strong title="${escapeHtml(name)}">${escapeHtml(name)}</strong><small title="${holding.owner}">${short(holding.owner)} · ${holding.lots.length} lot${holding.lots.length === 1 ? "" : "s"}</small></span></span><span class="share"><strong>${number.format(holding.merits)}</strong><small>${percent.toFixed(2)}%</small></span><span class="bar" style="--share:${percent}%"><i></i></span></summary><div class="lots"><header><span>Approved request</span><span>Merit</span></header>${holding.lots.map((lot) => `<div><code title="${lot.requestId}">${short(lot.requestId)}</code><strong>${number.format(lot.merits)}</strong></div>`).join("")}</div></details></li>`; }).join("")}</ol>
      </section>
    </div>
    <section class="pending" aria-labelledby="pending-title"><header><div><h2 id="pending-title">Pending merit requests</h2><p>Requests not yet represented by a merit lot in this state.</p></div><strong>${pendingRequests.length}</strong></header>
      ${pendingError ? `<p class="pending-error" role="status">${escapeHtml(pendingError)} <button id="retry-pending" type="button">Try again</button></p>` : pendingRequests.length ? `<ol>${pendingRequests.map((request) => `<li><span class="identity">${holderAvatar(view, request.requester)}<span class="owner"><strong>${escapeHtml(holderName(view, request.requester))}</strong><small title="${request.requester}">${short(request.requester)} · ${new Date(request.createdAt * 1000).toLocaleDateString()}</small></span></span><span class="pending-problem">${escapeHtml(request.problem)}</span><span class="share"><strong>${number.format(request.merits)}</strong><small>requested merit</small></span></li>`).join("")}</ol>` : `<p class="empty-pending">No pending merit requests found for this rocket.</p>`}
    </section>
    <footer class="provenance"><div><span>State event</span><code title="${event.id}">${short(event.id)}</code></div><div><span>Published</span><time datetime="${new Date(event.created_at * 1000).toISOString()}">${new Date(event.created_at * 1000).toLocaleString()}</time></div><div><span>Ruleset</span><code>${escapeHtml(firstTag(event, "ruleset") ?? "unknown")}</code></div><div><span>Bitcoin height</span><code>${escapeHtml(bitcoin[0] ?? "unknown")}</code></div><div class="relay-line"><span>First response search</span><code>${escapeHtml(view.relays.length ? view.relays.join(" · ") : "author outbox routing")}</code></div></footer>
    <output id="status" aria-live="polite"></output>
  </article>`;
  document.querySelector<HTMLButtonElement>("#refresh")?.addEventListener("click", () => void load());
  document.querySelector<HTMLButtonElement>("#retry-pending")?.addEventListener("click", () => void activateRocket(selectedCoordinate, currentRelays));
  document.querySelector<HTMLSelectElement>("#rocket-select")?.addEventListener("change", (changeEvent) => {
    const coordinate = (changeEvent.currentTarget as HTMLSelectElement).value;
    void activateRocket(coordinate, view.relays);
  });
  document.querySelectorAll<HTMLImageElement>("img[data-avatar-owner]").forEach(bindAvatarError);
  if (view.animate && !reducedMotion) {
    gsap.fromTo(".rocket-picker, .summary > div, .distribution, .holding, .pending, .provenance > div", { y: 12, opacity: 0 }, { y: 0, opacity: 1, duration: .45, stagger: .035, ease: "power3.out" });
    gsap.fromTo(".distribution path", { scale: .86, transformOrigin: "50% 50%" }, { scale: 1, duration: .55, stagger: .035, ease: "expo.out" });
  }
}

function patchPicker(view: PickerView): void {
  selectedCoordinate = view.selectedCoordinate;
  currentRelays = view.relays;
  const select = document.querySelector<HTMLSelectElement>("#rocket-select");
  if (select) {
    select.innerHTML = view.rockets.map((rocket) => `<option value="${escapeHtml(rocket.coordinate)}"${rocket.coordinate === view.selectedCoordinate ? " selected" : ""}>${escapeHtml(rocket.name)}</option>`).join("");
    select.value = view.selectedCoordinate;
  }
  const summary = document.querySelector<HTMLElement>("#picker-summary");
  if (summary) summary.textContent = `${view.rockets.length} discovered via kind 31108 · ${view.trustSummary}`;
  const relayCode = document.querySelector<HTMLElement>(".relay-line code");
  if (relayCode) relayCode.textContent = view.relays.length ? view.relays.join(" · ") : "author outbox routing";
}

function patchAvatar(owner: string, url: string): void {
  document.querySelectorAll<HTMLElement>("[data-avatar-holder]").forEach((container) => {
    if (container.dataset.avatarHolder !== owner) return;
    let image = container.querySelector<HTMLImageElement>("img[data-avatar-owner]");
    if (!image) {
      image = document.createElement("img");
      image.dataset.avatarOwner = owner;
      image.alt = "";
      bindAvatarError(image);
      container.appendChild(image);
    }
    image.src = url;
  });
}

function showError(error: unknown, rocketName: string): void {
  console.error("Rocket state load failed", { coordinate: selectedCoordinate, error });
  app.innerHTML = `<section class="error-state" role="alert"><span class="eyebrow">State unavailable</span><h1>Could not read ${escapeHtml(rocketName)}.</h1><p>${escapeHtml(error instanceof Error ? error.message : String(error))}</p><button id="retry" type="button">Try again</button></section>`;
  document.querySelector<HTMLButtonElement>("#retry")?.addEventListener("click", () => void load());
}

const listeners: SessionListeners = {
  onBoot() {
    app.innerHTML = `<section class="boot-state" aria-live="polite" role="status" aria-busy="true"><div class="pulse" aria-hidden="true"></div><p>Finding healthy relays, then reading first state…</p></section>`;
  },
  onRender(view) {
    selectedCoordinate = view.selectedCoordinate;
    currentRelays = view.relays;
    renderState(view);
  },
  onPicker(view) {
    patchPicker(view);
  },
  onAvatar(owner, url) {
    patchAvatar(owner, url);
  },
  onError(error, rocketName) {
    showError(error, rocketName);
  },
  onStatus(text) {
    setStatus(text);
  }
};

const hasResource = Boolean(window.napplet?.resource);
const sessionDeps: SessionDeps = {
  query: outbox.query as unknown as SessionDeps["query"],
  subscribe: outbox.subscribe as unknown as SessionDeps["subscribe"],
  getPublicKey: () => identity.getPublicKey(),
  getFollows: () => identity.getFollows(),
  readCache: (key) => storage.getItem(key),
  writeCache: (key, value) => storage.setItem(key, value),
  resourceBytes: hasResource ? (url) => resource.bytes(url) : undefined,
  createObjectUrl: (blob) => URL.createObjectURL(blob),
  revokeObjectUrl: (url) => URL.revokeObjectURL(url)
};
session = createSession(sessionDeps, listeners);

/**
 * NAP-INTENT entry point: open the ledger for the rocket named by a
 * `napplet:rocket/open` dispatch. Before discovery finishes the request is
 * remembered and the initial load honors it; afterwards it activates directly.
 */
function handleRocketViewIntent(payload: unknown): void {
  const parsed = parseRocketViewPayload(payload);
  if (!parsed) {
    console.warn("Rocket view intent ignored; payload did not name a valid rocket", { convention: ROCKET_VIEW_CONVENTION });
    return;
  }
  session.requestRocket(parsed.coordinate);
}

let intentSubscription: { close(): void } | undefined;
function startIntentListener(): void {
  try {
    intentSubscription = intent.onDelivery((event) => {
      if (event.convention !== ROCKET_VIEW_CONVENTION) return;
      handleRocketViewIntent(event.payload);
    });
  } catch (error) {
    console.warn("Rocket view intent subscription failed; the picker still works", { convention: ROCKET_VIEW_CONVENTION, error });
  }
}

if (typeof window.napplet?.theme?.get === "function") {
  themeGet().then(applyTheme).catch((error: unknown) => console.warn("Initial shell theme could not be read", { error }));
  themeOnChanged(applyTheme);
}
// A connected-account change moves the signed-in web-of-trust root; the session refreshes it incrementally.
const identitySubscription = typeof window.napplet?.identity?.onChanged === "function"
  ? identity.onChanged((pubkey) => session.notifyIdentityChanged(pubkey))
  : undefined;
window.addEventListener("pagehide", () => { session.dispose(); intentSubscription?.close(); identitySubscription?.close(); }, { once: true });
startIntentListener();
void load();

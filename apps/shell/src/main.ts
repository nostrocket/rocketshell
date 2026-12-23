import { combineLatest } from "rxjs";
import { bootstrap } from "./bootstrap.js";
import { connectedRelayCount$, connectedRelays$ } from "@platform/nostr-engine";
import { activePubkey$, activeProfile$, getSeenRelaysForEvent, signedEvents$ } from "./nostr.js";
import { gsap } from "gsap";
import { createSettingsView, createThemeController, type SettingsView } from "./settings-view.js";
import { createWidgetGrid, type WidgetRect } from "./widget-layout.js";
import { createWindowMotion } from "./window-motion.js";
import { activateOpenWindow } from "./menu-window-activation.js";
import { createWindowSessionStore, type WindowSession } from "./open-napplets-store.js";
import { createSignedEventsView } from "./signed-events-view.js";
import { createNappletConsoleView } from "./napplet-console-view.js";
import { cacheBustedShellUrl, resetShellRuntime } from "./hard-reset.js";
import { connectPreferredAccount } from "./preferred-account.js";
import { configureCommitLink } from "./commit-link.js";
import { createPaletteView, type PaletteView, type PaletteGroupRender } from "./palette-view.js";
import { createLauncherView, type LauncherView } from "./launcher-view.js";
import { filterPaletteGroups, paletteItemCount, type PaletteGroup, type PaletteItem } from "./palette-model.js";
import { createRecentsStore, recentEntryKey } from "./recents-store.js";
import { createToastCenter, type ToastCenter } from "./toast.js";
import { connectionAnnouncement, describeIdentity } from "./identity-presentation.js";
import { applyOpenProgress, createOpenSteps, type OpenProgressEvent, type OpenStep } from "./verification-steps.js";
import { provenancePresentation, type ProvenanceInfo } from "./provenance.js";
import { matchShortcut, platformForUserAgent, shortcutDefinitions, type ShortcutId } from "./shortcuts.js";
import { emptyWorkspaceVisible, nextWindowId } from "./window-switcher.js";
import type { DockLauncher } from "./dock-launchers.js";
import type { WindowLaunchDescriptor } from "@platform/napplet-gateway";

const status = document.querySelector<HTMLElement>("#status");
const commitLink = document.querySelector<HTMLAnchorElement>("#commit-link");
const relayStatus = document.querySelector<HTMLButtonElement>("#relay-status");
const relayPopover = document.querySelector<HTMLElement>("#relay-popover");
const relayPopoverList = document.querySelector<HTMLUListElement>("#relay-popover-list");
const relayPopoverEmpty = document.querySelector<HTMLElement>("#relay-popover-empty");
const form = document.querySelector<HTMLFormElement>("#napplet-loader");
const input = document.querySelector<HTMLInputElement>("#coordinate");
const button = form?.querySelector<HTMLButtonElement>("button[type=submit]");
const loaderStatus = document.querySelector<HTMLElement>("#loader-status");
const connectAccount = document.querySelector<HTMLButtonElement>("#connect-account");
const connectEphemeral = document.querySelector<HTMLButtonElement>("#connect-ephemeral");
const signOut = document.querySelector<HTMLButtonElement>("#sign-out");
const accountStatus = document.querySelector<HTMLElement>("#account-status");
const profileTrigger = document.querySelector<HTMLButtonElement>("#profile-menu-trigger");
const profileLabel = document.querySelector<HTMLElement>("#profile-menu-label");
const profileKindLabel = document.querySelector<HTMLElement>("#profile-kind-label");
const profileImage = document.querySelector<HTMLImageElement>("#profile-avatar-image");
const profileFallback = document.querySelector<HTMLElement>("#profile-avatar-fallback");
const accountPopover = document.querySelector<HTMLElement>("#account-popover");
const profileActions = Array.from(document.querySelectorAll<HTMLButtonElement>(".profile-action"));
const spotlightTrigger = document.querySelector<HTMLButtonElement>("#spotlight-trigger");
const signedEventsTrigger = document.querySelector<HTMLButtonElement>("#signed-events-trigger");
const signedEventsCount = document.querySelector<HTMLElement>("#signed-events-count");
const signedEventsPanel = document.querySelector<HTMLElement>("#signed-events-panel");
const signedEventsClose = document.querySelector<HTMLButtonElement>("#signed-events-close");
const signedEventsList = document.querySelector<HTMLUListElement>("#signed-events-list");
const signedEventsEmpty = document.querySelector<HTMLElement>("#signed-events-empty");
const signedEventDialog = document.querySelector<HTMLDialogElement>("#signed-event-dialog");
const signedEventDialogTitle = document.querySelector<HTMLElement>("#signed-event-dialog-title");
const signedEventRelaysList = document.querySelector<HTMLUListElement>("#signed-event-relays-list");
const signedEventRelaysEmpty = document.querySelector<HTMLElement>("#signed-event-relays-empty");
const signedEventCode = document.querySelector<HTMLElement>("#signed-event-code");
const signedEventDialogClose = document.querySelector<HTMLButtonElement>("#signed-event-dialog-close");
const spotlightPanel = document.querySelector<HTMLElement>("#spotlight-panel");
const spotlightIcon = spotlightPanel?.querySelector<SVGElement>(".spotlight-icon");
const loaderProgress = document.querySelector<HTMLElement>("#loader-progress");
const loaderSteps = document.querySelector<HTMLOListElement>("#loader-steps");
const loaderRelaySummary = document.querySelector<HTMLElement>("#loader-relay-summary");
const paletteListbox = document.querySelector<HTMLElement>("#palette-listbox");
const paletteLive = document.querySelector<HTMLElement>("#palette-live");
const settingsTrigger = document.querySelector<HTMLButtonElement>("#settings-trigger");
const settingsPanel = document.querySelector<HTMLElement>("#settings-panel");
const settingsTabs = document.querySelector<HTMLElement>("#settings-tabs");
const settingsBody = document.querySelector<HTMLElement>("#settings-body");
const settingsStatus = document.querySelector<HTMLElement>("#settings-status");
const settingsClose = document.querySelector<HTMLButtonElement>("#settings-close");
const windowsContainer = document.querySelector<HTMLElement>("#windows");
const screenNavigation = document.querySelector<HTMLElement>("#screen-nav");
const dagViewerTrigger = document.querySelector<HTMLButtonElement>("#dag-viewer-trigger");
const rocketsViewerTrigger = document.querySelector<HTMLButtonElement>("#rockets-viewer-trigger");
const newRocketTrigger = document.querySelector<HTMLButtonElement>("#new-rocket-trigger");
const consoleTrigger = document.querySelector<HTMLButtonElement>("#napplet-console-trigger");
const consolePanel = document.querySelector<HTMLElement>("#napplet-console-panel");
const consoleHeader = document.querySelector<HTMLElement>("#napplet-console-header");
const consoleClose = document.querySelector<HTMLButtonElement>("#napplet-console-close");
const consoleClear = document.querySelector<HTMLButtonElement>("#napplet-console-clear");
const consoleTabs = document.querySelector<HTMLElement>("#napplet-console-tabs");
const consoleOutput = document.querySelector<HTMLElement>("#napplet-console-output");
const consoleEmpty = document.querySelector<HTMLElement>("#napplet-console-empty");
const hardResetTrigger = document.querySelector<HTMLButtonElement>("#hard-reset-trigger");
const appsLauncherTrigger = document.querySelector<HTMLButtonElement>("#apps-launcher-trigger");
const appsLauncherPanel = document.querySelector<HTMLElement>("#apps-launcher-panel");
const appsLauncherClose = document.querySelector<HTMLButtonElement>("#apps-launcher-close");
const appsLauncherList = document.querySelector<HTMLElement>("#apps-launcher-list");
const appsLauncherError = document.querySelector<HTMLElement>("#apps-launcher-error");
const appsLauncherStatus = document.querySelector<HTMLElement>("#apps-launcher-status");
const identityKindLabel = document.querySelector<HTMLElement>("#profile-kind-label");
const identityKindDetail = document.querySelector<HTMLElement>("#identity-kind-detail");
const emptyWorkspace = document.querySelector<HTMLElement>("#empty-workspace");
const emptyNewRocket = document.querySelector<HTMLButtonElement>("#empty-new-rocket");
const emptyOpenPalette = document.querySelector<HTMLButtonElement>("#empty-open-palette");
const emptyViewRockets = document.querySelector<HTMLButtonElement>("#empty-view-rockets");
const emptyBrowseApps = document.querySelector<HTMLButtonElement>("#empty-browse-apps");
const emptyPaletteShortcut = document.querySelector<HTMLElement>("#empty-palette-shortcut");
const toastPolite = document.querySelector<HTMLElement>("#toast-region-polite");
const toastAssertive = document.querySelector<HTMLElement>("#toast-region-assertive");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const toastCenter: ToastCenter | null = toastPolite && toastAssertive
  ? createToastCenter({ polite: toastPolite, assertive: toastAssertive }, reducedMotion)
  : null;
const notify = (options: Parameters<ToastCenter["notify"]>[0]): string | undefined => toastCenter?.notify(options);
const shortcutPlatform = platformForUserAgent(navigator.userAgent);
const paletteShortcutLabel = shortcutDefinitions(shortcutPlatform).find((shortcut) => shortcut.id === "open-palette")?.keysLabel ?? "Ctrl+K";
if (emptyPaletteShortcut) emptyPaletteShortcut.textContent = paletteShortcutLabel;
configureCommitLink(commitLink);
const platformLoader = status?.querySelector<HTMLElement>(".platform-loader");
const platformLoadingTween = platformLoader && !reducedMotion.matches
  ? gsap.to(platformLoader, { rotation: 360, duration: 1.15, ease: "none", repeat: -1, transformOrigin: "center" })
  : null;
const syncPlatformLoader = (): void => {
  if (document.hidden) platformLoadingTween?.pause();
  else platformLoadingTween?.resume();
};
document.addEventListener("visibilitychange", syncPlatformLoader);

hardResetTrigger?.addEventListener("click", () => {
  const confirmed = window.confirm("Hard reset shell cache and reload? Open Napplet work may be interrupted.");
  if (!confirmed) return;
  hardResetTrigger.disabled = true;
  hardResetTrigger.setAttribute("aria-busy", "true");
  hardResetTrigger.setAttribute("aria-label", "Resetting shell cache");
  const scopeUrl = new URL(import.meta.env.BASE_URL, window.location.href).href;
  void resetShellRuntime(navigator.serviceWorker, window.caches, scopeUrl).then(() => {
    window.location.replace(cacheBustedShellUrl(window.location.href, crypto.randomUUID()));
  }).catch((error: unknown) => {
    console.error("Hard reset of shell worker and caches failed", { scopeUrl, error });
    hardResetTrigger.disabled = false;
    hardResetTrigger.removeAttribute("aria-busy");
    hardResetTrigger.setAttribute("aria-label", "Hard reset shell cache");
    window.alert("Shell reset failed. Open browser site settings and clear this site's data, then reload.");
  });
});
let restoringSession = true;
const widgetGrid = windowsContainer
  ? createWidgetGrid(windowsContainer, reducedMotion, window.localStorage, screenNavigation ?? undefined, () => restoringSession)
  : null;
let loadingTimeline: gsap.core.Timeline | null = null;
let accountTimeline: gsap.core.Timeline | null = null;
let accountOpen = false;
let relayPopoverOpen = false;
let settingsView: SettingsView | null = null;
let paletteView: PaletteView | null = null;
let launcherView: LauncherView | null = null;
let onPaletteOpened: (() => void) | null = null;
let onLauncherOpened: (() => void) | null = null;
let onShellShortcut: ((id: ShortcutId) => void) | null = null;
let spotlightReturnFocus: HTMLElement | null = null;
const signedEventsView = signedEventsTrigger && signedEventsCount && signedEventsPanel && signedEventsClose && signedEventsList && signedEventsEmpty && signedEventDialog && signedEventDialogTitle && signedEventRelaysList && signedEventRelaysEmpty && signedEventCode && signedEventDialogClose
  ? createSignedEventsView({
    trigger: signedEventsTrigger, count: signedEventsCount, panel: signedEventsPanel, close: signedEventsClose,
    list: signedEventsList, empty: signedEventsEmpty, dialog: signedEventDialog,
    dialogTitle: signedEventDialogTitle, relayList: signedEventRelaysList, relayEmpty: signedEventRelaysEmpty,
    code: signedEventCode, dialogClose: signedEventDialogClose
  }, signedEvents$, reducedMotion, () => { closeAccountMenu(); closeSpotlight(); closeSettings(); closeRelayPopover(); }, getSeenRelaysForEvent)
  : null;

const relayCountSubscription = connectedRelayCount$.subscribe((count) => {
  const label = `${count} ${count === 1 ? "relay" : "relays"} connected`;
  relayStatus?.querySelector("span")?.replaceChildren(String(count));
  relayStatus?.setAttribute("aria-label", label);
  relayStatus?.setAttribute("title", label);
  if (relayStatus) relayStatus.dataset.connected = String(count > 0);
});
const connectedRelaysSubscription = connectedRelays$.subscribe((relays) => {
  if (!relayPopoverList || !relayPopoverEmpty) return;
  relayPopoverList.replaceChildren(...relays.map((url) => {
    const item = document.createElement("li");
    const indicator = document.createElement("span");
    const label = document.createElement("code");
    indicator.className = "relay-connected-dot";
    indicator.setAttribute("aria-hidden", "true");
    label.textContent = url;
    item.append(indicator, label);
    return item;
  }));
  relayPopoverEmpty.hidden = relays.length > 0;
  relayPopoverList.hidden = relays.length === 0;
});
window.addEventListener("pagehide", () => {
  relayCountSubscription.unsubscribe();
  connectedRelaysSubscription.unsubscribe();
}, { once: true });

profileImage?.addEventListener("error", () => {
  profileImage.hidden = true;
  profileImage.removeAttribute("src");
});

const setExpanded = (trigger: HTMLButtonElement | null, panel: HTMLElement | null, open: boolean): void => {
  if (!trigger || !panel) return;
  trigger.setAttribute("aria-expanded", String(open));
  panel.hidden = !open;
};

let spotlightAutoCloseTimer: ReturnType<typeof setTimeout> | undefined;

const cancelSpotlightAutoClose = (): void => {
  if (spotlightAutoCloseTimer === undefined) return;
  clearTimeout(spotlightAutoCloseTimer);
  spotlightAutoCloseTimer = undefined;
};

const closeSpotlight = (): void => {
  cancelSpotlightAutoClose();
  if (!spotlightTrigger || !spotlightPanel || spotlightPanel.hidden) return;
  spotlightTrigger.setAttribute("aria-expanded", "false");
  paletteView?.setExpanded(false);
  gsap.killTweensOf(spotlightPanel);
  if (reducedMotion.matches) {
    spotlightPanel.hidden = true;
    return;
  }
  gsap.to(spotlightPanel, {
    autoAlpha: 0,
    y: -8,
    scale: .985,
    filter: "blur(4px)",
    duration: .14,
    ease: "power2.in",
    onComplete: () => {
      spotlightPanel.hidden = true;
      gsap.set(spotlightPanel, { clearProps: "opacity,visibility,transform,filter" });
    }
  });
};

const closeRelayPopover = (): void => {
  if (!relayStatus || !relayPopover || !relayPopoverOpen) return;
  relayPopoverOpen = false;
  relayStatus.setAttribute("aria-expanded", "false");
  gsap.killTweensOf(relayPopover);
  if (reducedMotion.matches) {
    relayPopover.hidden = true;
    return;
  }
  gsap.to(relayPopover, {
    autoAlpha: 0, y: -6, scale: .98, duration: .14, ease: "power2.in",
    onComplete: () => {
      relayPopover.hidden = true;
      gsap.set(relayPopover, { clearProps: "opacity,visibility,transform" });
    }
  });
};

const openRelayPopover = (): void => {
  if (!relayStatus || !relayPopover) return;
  closeMenus();
  relayPopoverOpen = true;
  relayStatus.setAttribute("aria-expanded", "true");
  relayPopover.hidden = false;
  gsap.killTweensOf(relayPopover);
  if (reducedMotion.matches) return;
  gsap.fromTo(relayPopover,
    { autoAlpha: 0, y: -8, scale: .97, transformOrigin: "right top" },
    { autoAlpha: 1, y: 0, scale: 1, duration: .24, ease: "power3.out", clearProps: "opacity,visibility,transform" }
  );
};

const radialPosition = (index: number): { x: number; y: number } => {
  const angle = (10 + index * 26) * Math.PI / 180;
  const radius = 112;
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
};

const buildAccountTimeline = (): gsap.core.Timeline => {
  if (accountTimeline) return accountTimeline;
  const positions = profileActions.map((action, index) => radialPosition(Number(action.dataset.radialSlot ?? index)));
  gsap.set(profileActions, { x: 0, y: 0, autoAlpha: 0, scale: 0 });
  accountTimeline = gsap.timeline({
    paused: true,
    onReverseComplete: () => {
      if (accountPopover) accountPopover.hidden = true;
    }
  });
  profileActions.forEach((action, index) => {
    accountTimeline?.to(action, {
      ...positions[index],
      autoAlpha: 1,
      scale: 1,
      rotation: 0,
      duration: .6,
      ease: "elastic.out(1, 0.5)",
      easeReverse: "power3.in"
    }, index * .05);
  });
  accountTimeline.to(".profile-avatar", { scale: 1.08, duration: .32, ease: "back.out(1.7)", easeReverse: true }, 0);
  return accountTimeline;
};

const closeAccountMenu = (): void => {
  if (!profileTrigger || !accountPopover || !accountOpen) return;
  accountOpen = false;
  profileTrigger.setAttribute("aria-expanded", "false");
  if (reducedMotion.matches) {
    accountPopover.hidden = true;
    return;
  }
  buildAccountTimeline().timeScale(1.8).reverse();
};

const openAccountMenu = (): void => {
  if (!profileTrigger || !accountPopover) return;
  closeSpotlight();
  closeRelayPopover();
  launcherView?.close();
  accountOpen = true;
  profileTrigger.setAttribute("aria-expanded", "true");
  accountPopover.hidden = false;
  const positions = profileActions.map((action, index) => radialPosition(Number(action.dataset.radialSlot ?? index)));
  if (reducedMotion.matches) {
    profileActions.forEach((action, index) => gsap.set(action, { ...positions[index], autoAlpha: 1, scale: 1 }));
    return;
  }
  buildAccountTimeline().timeScale(1).play();
};

const closeSettings = (): void => {
  if (!settingsView?.isOpen()) return;
  settingsView.close();
  settingsTrigger?.setAttribute("aria-expanded", "false");
};

const closeLauncher = (restoreFocus = false): void => {
  launcherView?.close(restoreFocus);
};

const openLauncher = (): void => {
  if (!launcherView) return;
  closeMenus();
  launcherView.open();
};

const openSettings = (): void => {
  if (!settingsView) return;
  closeAccountMenu();
  closeSpotlight();
  closeRelayPopover();
  closeLauncher();
  settingsTrigger?.setAttribute("aria-expanded", "true");
  settingsView.open();
};

const closeMenus = (): void => {
  closeAccountMenu();
  closeSpotlight();
  closeSettings();
  signedEventsView?.close();
  closeRelayPopover();
  closeLauncher();
};

window.addEventListener("pagehide", () => signedEventsView?.destroy(), { once: true });

relayStatus?.addEventListener("click", () => relayPopoverOpen ? closeRelayPopover() : openRelayPopover());

profileActions.filter((action) => action.dataset.stub).forEach((action) => action.addEventListener("click", () => {
  if (accountStatus) accountStatus.textContent = `${action.dataset.stub} is coming soon.`;
  if (!reducedMotion.matches) gsap.fromTo(action, { scale: .88 }, { scale: 1, duration: .34, ease: "elastic.out(1, 0.45)" });
}));

const openSpotlight = (): void => {
  cancelSpotlightAutoClose();
  const active = document.activeElement;
  spotlightReturnFocus = active instanceof HTMLElement && !spotlightPanel?.contains(active) ? active : spotlightTrigger;
  closeMenus();
  if (!spotlightTrigger || !spotlightPanel) return;
  spotlightTrigger.setAttribute("aria-expanded", "true");
  spotlightPanel.hidden = false;
  paletteView?.setExpanded(true);
  onPaletteOpened?.();
  gsap.killTweensOf(spotlightPanel);
  if (reducedMotion.matches) {
    input?.focus();
    return;
  }
  gsap.fromTo(spotlightPanel,
    { autoAlpha: 0, y: -14, scale: .965, filter: "blur(8px)", transformOrigin: "78% top" },
    { autoAlpha: 1, y: 0, scale: 1, filter: "blur(0px)", duration: .32, ease: "power4.out", clearProps: "filter", onComplete: () => input?.focus() }
  );
};

spotlightTrigger?.addEventListener("click", () => spotlightPanel?.hidden ? openSpotlight() : closeMenus());
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    const launcherFocused = launcherView?.isOpen() === true;
    const returnFocus = settingsView?.isOpen() ? settingsTrigger
      : spotlightPanel?.hidden === false ? (spotlightReturnFocus ?? spotlightTrigger)
        : signedEventsPanel?.hidden === false ? signedEventsTrigger
          : relayPopoverOpen ? relayStatus
            : launcherFocused ? appsLauncherTrigger
              : profileTrigger;
    closeMenus();
    returnFocus?.focus();
    if (spotlightPanel?.hidden !== false) spotlightReturnFocus = null;
  } else if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
    event.preventDefault();
    openSpotlight();
  } else {
    const shortcut = matchShortcut(event, shortcutPlatform);
    if (shortcut && shortcut !== "open-palette" && shortcut !== "close-overlay") {
      event.preventDefault();
      onShellShortcut?.(shortcut);
    }
  }
});
document.addEventListener("pointerdown", (event) => {
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (accountPopover?.contains(target) || profileTrigger?.contains(target) || spotlightPanel?.contains(target) || spotlightTrigger?.contains(target)) return;
  if (relayPopover?.contains(target) || relayStatus?.contains(target)) return;
  if (signedEventsPanel?.contains(target) || signedEventsTrigger?.contains(target) || signedEventDialog?.contains(target)) return;
  if (settingsPanel?.contains(target) || settingsTrigger?.contains(target)) return;
  if (appsLauncherPanel?.contains(target) || appsLauncherTrigger?.contains(target)) return;
  closeMenus();
});

const setLoaderStatus = (message: string, state: "idle" | "busy" | "success" | "error" = "idle"): void => {
  if (!loaderStatus) return;
  loaderStatus.textContent = message;
  loaderStatus.dataset.state = state;
};

const animateLoading = (): void => {
  if (reducedMotion.matches || !loaderProgress) return;
  loadingTimeline?.kill();
  loadingTimeline = gsap.timeline();
  loadingTimeline
    .set(loaderProgress, { autoAlpha: 1, scaleX: 0, transformOrigin: "left center" })
    .to(loaderProgress, { scaleX: 1, duration: .9, ease: "power2.inOut", repeat: -1, yoyo: true });
  if (loaderStatus) gsap.fromTo(loaderStatus, { autoAlpha: .35, y: 4 }, { autoAlpha: 1, y: 0, duration: .22, ease: "power2.out" });
  if (spotlightIcon) gsap.to(spotlightIcon, { rotation: 10, scale: 1.06, duration: .55, ease: "sine.inOut", repeat: -1, yoyo: true, transformOrigin: "center" });
};

const settleLoading = (state: "success" | "error"): void => {
  loadingTimeline?.kill();
  loadingTimeline = null;
  gsap.killTweensOf([loaderProgress, spotlightIcon, loaderStatus, form]);
  if (reducedMotion.matches) return;
  if (loaderProgress) {
    gsap.to(loaderProgress, { scaleX: state === "success" ? 1 : 0, autoAlpha: state === "success" ? 1 : 0, duration: .24, ease: "power3.out" });
  }
  if (spotlightIcon) gsap.to(spotlightIcon, { rotation: 0, scale: 1, duration: .2, ease: "power2.out" });
  if (loaderStatus) gsap.fromTo(loaderStatus, { autoAlpha: .2, y: 3 }, { autoAlpha: 1, y: 0, duration: .24, ease: "power3.out" });
  if (state === "error" && form) {
    gsap.fromTo(form, { x: -5 }, { x: 0, duration: .36, ease: "elastic.out(1, 0.35)", clearProps: "transform" });
  }
};

void bootstrap({
  onNotification: (notification) => {
    toastCenter?.notify({ tone: notification.tone, message: notification.message });
  }
}).then(async (platform) => {
  platform.windows.setWindowMotion(createWindowMotion({ reducedMotion, isRestoring: () => restoringSession }));
  const nappletConsoleView = consoleTrigger && consolePanel && consoleHeader && consoleClose && consoleClear && consoleTabs && consoleOutput && consoleEmpty
    ? createNappletConsoleView({ trigger: consoleTrigger, panel: consolePanel, header: consoleHeader, close: consoleClose, clear: consoleClear, tabs: consoleTabs, output: consoleOutput, empty: consoleEmpty }, platform.windows, platform.nappletConsole, reducedMotion)
    : null;
  createThemeController({ settings: platform.settings, publishTheme: platform.publishTheme });
  if (settingsPanel && settingsTabs && settingsBody && settingsStatus) {
    settingsView = createSettingsView({
      panel: settingsPanel, tabs: settingsTabs, body: settingsBody, status: settingsStatus, platform, reducedMotion,
      onNotify: (tone, message) => { notify({ tone, message }); }
    });
    settingsTrigger?.addEventListener("click", () => { if (settingsView?.isOpen()) closeSettings(); else openSettings(); });
    settingsClose?.addEventListener("click", () => { closeSettings(); settingsTrigger?.focus(); });
  }

  if (import.meta.env.VITE_INSTALL_FIXTURE === "true") {
    Object.defineProperty(window, "__platformTest", { value: platform, configurable: true });
  }
  if (button) button.disabled = false;

  let activeIdentityPubkey: string | undefined;
  let automaticConnectionPending = false;
  const renderIdentity = (pubkey: string | undefined, profile: { name?: string | undefined; displayName?: string | undefined; picture?: string | undefined } | undefined): void => {
    activeIdentityPubkey = pubkey;
    const ephemeral = Boolean(pubkey) && platform.isEphemeralIdentity();
    const presentation = describeIdentity({
      pubkey,
      ephemeral,
      profileName: profile?.name,
      displayName: profile?.displayName
    });
    if (accountStatus) accountStatus.textContent = pubkey ? `Active: ${pubkey.slice(0, 12)}…${pubkey.slice(-8)}` : "No active identity";
    if (connectAccount) connectAccount.hidden = Boolean(pubkey);
    if (connectEphemeral) connectEphemeral.hidden = Boolean(pubkey);
    if (signOut) signOut.hidden = !pubkey;
    profileTrigger?.setAttribute("aria-label", presentation.accessibleName);
    if (profileKindLabel) {
      profileKindLabel.hidden = !pubkey;
      profileKindLabel.textContent = pubkey ? (presentation.kind === "ephemeral" ? "Ephemeral" : "Extension") : "";
    }
    if (identityKindDetail) identityKindDetail.textContent = presentation.detail;
    if (profileLabel) profileLabel.textContent = presentation.triggerLabel;
    if (profileFallback) profileFallback.textContent = presentation.avatarFallback;
    if (!pubkey) {
      if (profileImage) { profileImage.hidden = true; profileImage.removeAttribute("src"); }
      return;
    }
    if (profileImage) {
      const picture = profile?.picture;
      const validPicture = picture && (() => { try { return ["https:", "http:"].includes(new URL(picture).protocol); } catch { return false; } })();
      if (validPicture) { profileImage.src = picture; profileImage.hidden = false; }
      else { profileImage.hidden = true; profileImage.removeAttribute("src"); }
    }
  };
  // The pubkey and the profile arrive independently, so the pair is combined rather than
  // sequenced. This replaces a render-token guard that existed only to discard a stale profile.
  const identitySubscription = combineLatest([activePubkey$, activeProfile$])
    .subscribe(([pubkey, profile]) => renderIdentity(pubkey, profile));
  window.addEventListener("pagehide", () => identitySubscription.unsubscribe(), { once: true });
  if (connectAccount) connectAccount.disabled = false;
  if (connectEphemeral) connectEphemeral.disabled = false;
  profileTrigger?.addEventListener("click", () => {
    if (accountOpen) {
      closeAccountMenu();
      return;
    }
    if (activeIdentityPubkey) {
      openAccountMenu();
      return;
    }
    if (automaticConnectionPending) return;
    automaticConnectionPending = true;
    profileTrigger.disabled = true;
    profileTrigger.setAttribute("aria-busy", "true");
    if (profileLabel) profileLabel.textContent = "Connecting…";
    if (accountStatus) accountStatus.textContent = "Trying NIP-07, with ephemeral fallback…";
    const nip07 = (window as Window & { nostr?: unknown }).nostr;
    void connectPreferredAccount({
      nip07Available: Boolean(nip07),
      connectExtension: () => platform.connectExtension(),
      connectEphemeral: () => platform.connectEphemeral()
    }).then((result) => {
      const message = connectionAnnouncement(result.method);
      if (accountStatus) accountStatus.textContent = message;
      notify({ tone: "success", message });
    }).catch((error: unknown) => {
      console.error("Automatic account connection failed", { error });
      renderIdentity(undefined, undefined);
      const message = error instanceof Error ? error.message : "Unable to create identity";
      if (accountStatus) accountStatus.textContent = message;
      notify({ tone: "error", message: "Connection failed: " + message });
      openAccountMenu();
    }).finally(() => {
      automaticConnectionPending = false;
      profileTrigger.disabled = false;
      profileTrigger.removeAttribute("aria-busy");
    });
  });
  connectAccount?.addEventListener("click", () => {
    connectAccount.disabled = true;
    if (accountStatus) accountStatus.textContent = "Waiting for Nostr extension…";
    void platform.connectExtension()
      .then(() => {
        const message = connectionAnnouncement("nip07");
        if (accountStatus) accountStatus.textContent = message;
        notify({ tone: "success", message });
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Unable to connect Nostr extension";
        if (accountStatus) accountStatus.textContent = message;
        notify({ tone: "error", message: "Connection failed: " + message });
      })
      .finally(() => { connectAccount.disabled = false; });
  });
  connectEphemeral?.addEventListener("click", () => {
    connectEphemeral.disabled = true;
    if (accountStatus) accountStatus.textContent = "Creating ephemeral identity…";
    void platform.connectEphemeral()
      .then(() => {
        const message = connectionAnnouncement("ephemeral");
        if (accountStatus) accountStatus.textContent = message;
        notify({ tone: "success", message });
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Unable to create ephemeral identity";
        if (accountStatus) accountStatus.textContent = message;
        notify({ tone: "error", message: "Connection failed: " + message });
      })
      .finally(() => { connectEphemeral.disabled = false; });
  });
  signOut?.addEventListener("click", () => { platform.signOut(); closeMenus(); notify({ tone: "info", message: "Signed out." }); });

  const windowSessions = createWindowSessionStore(localStorage);
  const initialSession = windowSessions.get();
  const recentsStore = createRecentsStore(localStorage);
  let paletteGroups: readonly PaletteGroup[] = [];
  let launchersCache: readonly DockLauncher[] = [];
  let refreshPaletteData: (error?: string) => Promise<void> = async () => {};

  const setLoaderSteps = (steps: readonly OpenStep[], relayDetail?: string): void => {
    if (!loaderSteps) return;
    loaderSteps.hidden = false;
    loaderSteps.replaceChildren(...steps.map((step) => {
      const item = document.createElement("li");
      item.className = "loader-step";
      item.dataset.state = step.state;
      item.dataset.stage = step.id;
      const label = document.createElement("span");
      label.className = "loader-step-label";
      label.textContent = step.label;
      item.append(label);
      if (step.detail) {
        const detail = document.createElement("span");
        detail.className = "loader-step-detail";
        detail.textContent = step.detail;
        item.append(detail);
      }
      return item;
    }));
    if (loaderRelaySummary) {
      loaderRelaySummary.hidden = !relayDetail;
      loaderRelaySummary.textContent = relayDetail ?? "";
    }
  };
  const resetLoaderSteps = (): void => {
    if (loaderSteps) {
      loaderSteps.hidden = true;
      loaderSteps.replaceChildren();
    }
    if (loaderRelaySummary) {
      loaderRelaySummary.hidden = true;
      loaderRelaySummary.textContent = "";
    }
  };

  const openCoordinate = async (
    requestedCoordinate?: string,
    installedCatalogId?: string,
    deferLayout = false
  ): Promise<string | undefined> => {
    if (!input || !button) return;
    const coordinate = (requestedCoordinate ?? input.value).trim();
    if (!coordinate && !installedCatalogId) return;
    const direct = !installedCatalogId;
    let steps = createOpenSteps();
    let receivedProgress = false;
    let relaySummary: string | undefined;
    button.disabled = true;
    button.textContent = "Opening…";
    input.setAttribute("aria-invalid", "false");
    setLoaderStatus(installedCatalogId ? "Opening verified package…" : "Resolving signed manifest and verifying package…", "busy");
    if (direct) setLoaderSteps(steps);
    else resetLoaderSteps();
    animateLoading();
    try {
      const opened = installedCatalogId
        ? await platform.openInstalled(installedCatalogId, { deferLayout })
        : await platform.installAndOpen(coordinate, {
          onProgress: (event: OpenProgressEvent) => {
            receivedProgress = true;
            steps = applyOpenProgress(steps, event);
            if (event.stage === "resolve-manifest" && event.detail !== undefined) relaySummary = event.detail;
            setLoaderSteps(steps, relaySummary);
          }
        });
      platform.windows.setLaunchDescriptor(opened.windowId, installedCatalogId
        ? { type: "installed", catalogId: opened.catalogId }
        : { type: "direct", coordinate });
      if (direct && !receivedProgress) resetLoaderSteps();
      if (coordinate && (!requestedCoordinate || input.value.trim() === coordinate)) input.value = "";
      setLoaderStatus(`Opened ${opened.title}.`, "success");
      settleLoading("success");
      try {
        if (installedCatalogId) recentsStore.add({ kind: "installed", catalogId: opened.catalogId, title: opened.title });
        else if (coordinate) recentsStore.add({ kind: "coordinate", coordinate, title: opened.title });
      } catch { /* recents storage is optional */ }
      if (paletteView && spotlightPanel?.hidden === false) void refreshPaletteData();
      notify({ tone: "success", message: `Opened ${opened.title}.` });
      if (spotlightPanel && spotlightPanel.hidden === false) {
        cancelSpotlightAutoClose();
        spotlightAutoCloseTimer = setTimeout(() => {
          spotlightAutoCloseTimer = undefined;
          if (spotlightPanel && spotlightPanel.hidden === false) closeSpotlight();
        }, 500);
      }
      return opened.windowId;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to open Napplet";
      input.setAttribute("aria-invalid", "true");
      setLoaderStatus(message, "error");
      if (direct) {
        if (receivedProgress) setLoaderSteps(steps, relaySummary);
        else resetLoaderSteps();
      }
      settleLoading("error");
      paletteView?.announce(message);
      notify({ tone: "error", message: "Could not open Napplet: " + message });
    } finally {
      button.disabled = false;
      button.textContent = "Open Napplet";
    }
  };

  const openMenuLauncher = async (
    launcher: { readonly catalogId: string; readonly coordinate?: string; readonly dTag?: string; readonly title: string },
    fullscreenWhenCreated = false
  ): Promise<void> => {
    const existing = activateOpenWindow(platform.windows, widgetGrid, launcher.catalogId);
    if (existing) {
      const title = existing.element.querySelector<HTMLElement>(".napplet-window-title")?.textContent?.trim() || launcher.title;
      setLoaderStatus(`Focused ${title}.`, "success");
      return;
    }
    const windowId = await openCoordinate(launcher.coordinate, launcher.catalogId, fullscreenWhenCreated);
    if (!fullscreenWhenCreated || !windowId) return;
    const managed = platform.windows.findByWindowId(windowId);
    if (!managed) return;
    widgetGrid?.prepareFullscreen(managed.element);
    platform.windows.show(windowId);
  };

  dagViewerTrigger?.addEventListener("click", () => {
    dagViewerTrigger.disabled = true;
    dagViewerTrigger.setAttribute("aria-busy", "true");
    void platform.dockLaunchers().then(async (launchers) => {
      const launcher = launchers.find(({ dTag }) => dTag === "navigate-problem-tree");
      if (!launcher) throw new Error("DAG viewer is not installed");
      await openMenuLauncher(launcher);
    }).catch((error: unknown) => {
      console.error("Opening DAG viewer from menu bar failed", { dTag: "navigate-problem-tree", error });
      setLoaderStatus(error instanceof Error ? error.message : "Unable to open DAG viewer", "error");
      notify({ tone: "error", message: "Unable to open DAG viewer: " + (error instanceof Error ? error.message : "unknown error") });
    }).finally(() => {
      dagViewerTrigger.disabled = false;
      dagViewerTrigger.removeAttribute("aria-busy");
    });
  });

  rocketsViewerTrigger?.addEventListener("click", () => {
    rocketsViewerTrigger.disabled = true;
    rocketsViewerTrigger.setAttribute("aria-busy", "true");
    void platform.dockLaunchers().then(async (launchers) => {
      const launcher = launchers.find(({ dTag }) => dTag === "nostrocket-state");
      if (!launcher) throw new Error("Rocket viewer is not installed");
      await openMenuLauncher(launcher);
    }).catch((error: unknown) => {
      console.error("Opening Rocket viewer from menu bar failed", { dTag: "nostrocket-state", error });
      setLoaderStatus(error instanceof Error ? error.message : "Unable to open Rocket viewer", "error");
      notify({ tone: "error", message: "Unable to open Rocket viewer: " + (error instanceof Error ? error.message : "unknown error") });
    }).finally(() => {
      rocketsViewerTrigger.disabled = false;
      rocketsViewerTrigger.removeAttribute("aria-busy");
    });
  });

  newRocketTrigger?.addEventListener("click", () => {
    newRocketTrigger.disabled = true;
    newRocketTrigger.setAttribute("aria-busy", "true");
    void platform.dockLaunchers().then(async (launchers) => {
      const launcher = launchers.find(({ dTag }) => dTag === "create-rocket");
      if (!launcher) throw new Error("Rocket creator is not installed");
      await openMenuLauncher(launcher, true);
    }).catch((error: unknown) => {
      console.error("Opening Rocket creator from menu bar failed", { dTag: "create-rocket", error });
      setLoaderStatus(error instanceof Error ? error.message : "Unable to open Rocket creator", "error");
      notify({ tone: "error", message: "Unable to open Rocket creator: " + (error instanceof Error ? error.message : "unknown error") });
    }).finally(() => {
      newRocketTrigger.disabled = false;
      newRocketTrigger.removeAttribute("aria-busy");
    });
  });

  const loadLaunchers = async (): Promise<{ readonly launchers: readonly DockLauncher[]; readonly error?: string }> => {
    try {
      const launchers = await platform.dockLaunchers();
      launchersCache = launchers;
      return { launchers };
    } catch (error) {
      console.error("Loading installed app launchers failed", { error });
      return { launchers: [], error: error instanceof Error ? error.message : "Unable to load installed apps" };
    }
  };

  const refreshLauncher = async (): Promise<void> => {
    const { launchers, error } = await loadLaunchers();
    launcherView?.render(launchers, error);
    if (error) notify({ tone: "error", message: "Installed apps could not be loaded: " + error });
  };

  const openLauncherByDTag = async (dTag: string, label: string, fullscreen = false): Promise<void> => {
    try {
      const launchers = await platform.dockLaunchers();
      const launcher = launchers.find(({ dTag: candidate }) => candidate === dTag);
      if (!launcher) throw new Error(label + " is not installed");
      await openMenuLauncher(launcher, fullscreen);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to open " + label;
      console.error("Opening launcher failed", { dTag, label, error });
      setLoaderStatus(message, "error");
      notify({ tone: "error", message: "Unable to open " + label + ": " + message });
    }
  };

  const shellActionItems = (): readonly PaletteItem[] => [
    { id: "action:new-rocket", group: "actions", label: "New Rocket", description: "Open Rocket creator in a fullscreen workspace", keywords: ["create", "rocket", "new"], hint: "Action" },
    { id: "action:view-rockets", group: "actions", label: "View Rockets", description: "Open the Rocket viewer", keywords: ["rockets", "nostrocket", "view"], hint: "Action" },
    { id: "action:problem-tracker", group: "actions", label: "Problem Tracker", description: "Open the Nostrocket problem tree", keywords: ["dag", "problem", "tree"], hint: "Action" },
    { id: "action:preferences", group: "actions", label: "Preferences", description: "Theme, relays, media servers, installed apps, and shortcuts", keywords: ["settings", "preferences"], hint: "Action" },
    { id: "action:toggle-theme", group: "actions", label: "Toggle theme", description: "Switch between light and dark shell theme", keywords: ["theme", "dark", "light"], hint: "Action" },
    { id: "action:signed-events", group: "actions", label: "Open signed events", description: "Review events signed this session", keywords: ["events", "signatures", "signed"], hint: "Action" },
    { id: "action:napplet-console", group: "actions", label: "Open Napplet console", description: "View live output from open napplets", keywords: ["console", "logs", "output"], hint: "Action" },
    { id: "action:hard-reset", group: "actions", label: "Hard reset shell", description: "Clear shell cache and reload", keywords: ["reset", "cache", "reload"], hint: "Action" }
  ];

  const activatePaletteItem = (item: PaletteItem): void => {
    closeMenus();
    if (item.id.startsWith("window:")) {
      const windowId = item.id.slice("window:".length);
      const managed = platform.windows.findByWindowId(windowId);
      if (!managed) {
        notify({ tone: "error", message: "That window is no longer open." });
        return;
      }
      if (managed.element.dataset.desktopHidden === "true") delete managed.element.dataset.desktopHidden;
      if (managed.element.hidden) platform.windows.show(windowId);
      platform.windows.activate(windowId);
      widgetGrid?.reveal(managed.element);
      widgetGrid?.refresh();
      return;
    }
    if (item.id.startsWith("app:")) {
      const catalogId = item.id.slice("app:".length);
      const launcher = launchersCache.find((candidate) => candidate.catalogId === catalogId);
      if (launcher) {
        void openMenuLauncher(launcher);
        return;
      }
      void openCoordinate(undefined, catalogId);
      return;
    }
    if (item.id.startsWith("recent:")) {
      const key = item.id.slice("recent:".length);
      const entry = recentsStore.get().find((candidate) => recentEntryKey(candidate) === key);
      if (!entry) return;
      if (entry.kind === "installed") void openCoordinate(undefined, entry.catalogId);
      else void openCoordinate(entry.coordinate);
      return;
    }
    switch (item.id) {
      case "action:new-rocket":
        void openLauncherByDTag("create-rocket", "Rocket creator", true);
        break;
      case "action:view-rockets":
        void openLauncherByDTag("nostrocket-state", "Rocket viewer");
        break;
      case "action:problem-tracker":
        void openLauncherByDTag("navigate-problem-tree", "DAG viewer");
        break;
      case "action:preferences":
        openSettings();
        break;
      case "action:toggle-theme": {
        const currentTheme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
        const nextTheme = currentTheme === "light" ? "dark" : "light";
        platform.settings.update({ theme: nextTheme });
        notify({ tone: "success", message: "Theme set to " + nextTheme + "." });
        break;
      }
      case "action:signed-events":
        if (signedEventsPanel?.hidden !== false) signedEventsTrigger?.click();
        break;
      case "action:napplet-console":
        if (consolePanel?.hidden !== false) consoleTrigger?.click();
        break;
      case "action:hard-reset":
        hardResetTrigger?.click();
        break;
    }
  };

  if (form && input && paletteListbox && paletteLive) {
    paletteView = createPaletteView({
      elements: { form, input, listbox: paletteListbox, live: paletteLive },
      onActivate: (item) => activatePaletteItem(item),
      onSubmitCoordinate: () => { void openCoordinate(); }
    });
    input.addEventListener("input", () => { renderPalette(); });
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Delete") return;
      const active = paletteView?.getActiveItem();
      if (!active || active.group !== "recents") return;
      const key = active.id.slice("recent:".length);
      const entry = recentsStore.get().find((candidate) => recentEntryKey(candidate) === key);
      if (!entry) return;
      event.preventDefault();
      recentsStore.remove(entry);
      void refreshPaletteData().then(() => paletteView?.announce("Removed from recent apps."));
    });
  }
  onPaletteOpened = () => { void refreshPaletteData(); };

  const renderPalette = (errorMessage?: string): void => {
    if (!paletteView) return;
    const query = input?.value ?? "";
    const filtered = filterPaletteGroups(paletteGroups, query);
    const groups: PaletteGroupRender[] = filtered.map((group) => ({
      id: group.id,
      label: group.label,
      items: group.items,
      ...(group.id === "recents" && group.items.length > 0
        ? {
          action: {
            label: "Clear recents",
            ariaLabel: "Clear recent Napplets",
            onActivate: () => {
              recentsStore.clear();
              void refreshPaletteData();
              paletteView?.announce("Cleared recent Napplets.");
            }
          }
        }
        : {})
    }));
    paletteView.update(groups, errorMessage);
  };

  refreshPaletteData = async (): Promise<void> => {
    if (!paletteView) return;
    const { launchers, error } = await loadLaunchers();
    launcherView?.render(launchers, error);
    const windowsItems: PaletteItem[] = platform.windows.listWindowIds().flatMap((windowId) => {
      const managed = platform.windows.findByWindowId(windowId);
      if (!managed) return [];
      const title = managed.element.querySelector<HTMLElement>(".napplet-window-title")?.textContent?.trim() || "Napplet";
      const hidden = managed.element.hidden || managed.element.dataset.desktopHidden === "true";
      const focused = platform.windows.focusedWindowId === windowId;
      return [{
        id: "window:" + windowId,
        group: "windows",
        label: title,
        description: hidden ? "Hidden window" : focused ? "Focused window" : "Open window",
        keywords: ["window", title],
        hint: hidden ? "Hidden" : "Window",
        initial: title.slice(0, 1).toLocaleUpperCase()
      }];
    });
    const appsItems: PaletteItem[] = launchers.map((launcher) => ({
      id: "app:" + launcher.catalogId,
      group: "apps",
      label: launcher.title,
      description: launcher.builtIn ? "Built-in app" : "Remote manifest-verified app",
      keywords: ["app", "launcher", launcher.title, ...(launcher.dTag ? [launcher.dTag] : [])],
      hint: launcher.builtIn ? "Built-in" : "Verified",
      ...(launcher.iconUrl ? { iconUrl: launcher.iconUrl } : {}),
      initial: launcher.initial
    }));
    const recentItems: PaletteItem[] = recentsStore.get().map((entry) => ({
      id: "recent:" + recentEntryKey(entry),
      group: "recents",
      label: entry.title,
      description: entry.kind === "installed" ? "Recently opened installed app" : entry.coordinate,
      keywords: ["recent", entry.title],
      hint: "Recent",
      initial: entry.title.slice(0, 1).toLocaleUpperCase()
    }));
    paletteGroups = [
      { id: "windows", label: "Open windows", items: windowsItems },
      { id: "apps", label: "Installed apps", items: appsItems },
      { id: "recents", label: "Recent", items: recentItems },
      { id: "actions", label: "Shell actions", items: shellActionItems() }
    ];
    renderPalette(error ? "Could not load installed apps: " + error : undefined);
  };

  if (appsLauncherTrigger && appsLauncherPanel && appsLauncherClose && appsLauncherList && appsLauncherError && appsLauncherStatus) {
    launcherView = createLauncherView({
      elements: {
        trigger: appsLauncherTrigger,
        panel: appsLauncherPanel,
        close: appsLauncherClose,
        list: appsLauncherList,
        error: appsLauncherError,
        status: appsLauncherStatus
      },
      reducedMotion,
      onBeforeOpen: () => {
        closeAccountMenu();
        closeSpotlight();
        closeSettings();
        signedEventsView?.close();
        closeRelayPopover();
      },
      onOpen: (launcher) => { void openMenuLauncher(launcher); }
    });
    void refreshLauncher();
  }

  const unsubscribeInstallations = platform.onInstallationsChanged(() => {
    provenanceByCatalog.clear();
    void refreshLauncher();
    if (paletteView && spotlightPanel?.hidden === false) void refreshPaletteData();
  });
  window.addEventListener("pagehide", () => unsubscribeInstallations(), { once: true });

  const updateEmptyWorkspace = (): void => {
    if (!emptyWorkspace) return;
    const empty = emptyWorkspaceVisible(platform.windows.listWindowIds().length);
    if (!empty) {
      gsap.killTweensOf(emptyWorkspace);
      if (!emptyWorkspace.hidden) emptyWorkspace.hidden = true;
      return;
    }
    if (!emptyWorkspace.hidden) return;
    emptyWorkspace.hidden = false;
    if (reducedMotion.matches) return;
    gsap.fromTo(emptyWorkspace,
      { autoAlpha: 0, y: 14 },
      { autoAlpha: 1, y: 0, duration: .34, ease: "power3.out", clearProps: "opacity,visibility,transform" }
    );
  };
  emptyNewRocket?.addEventListener("click", () => newRocketTrigger?.click());
  emptyOpenPalette?.addEventListener("click", () => openSpotlight());
  emptyViewRockets?.addEventListener("click", () => rocketsViewerTrigger?.click());
  emptyBrowseApps?.addEventListener("click", () => openLauncher());

  const restoreWindowFromScreenNav = (event: Event): void => {
    const detail = (event as CustomEvent<{ readonly windowId?: string }>).detail;
    const windowId = detail?.windowId;
    if (!windowId) return;
    const managed = platform.windows.findByWindowId(windowId);
    if (!managed) return;
    if (managed.element.dataset.desktopHidden === "true") delete managed.element.dataset.desktopHidden;
    if (managed.element.hidden) platform.windows.show(windowId);
    platform.windows.activate(windowId);
    widgetGrid?.refresh();
  };
  const focusWindowFromScreenNav = (event: Event): void => {
    const detail = (event as CustomEvent<{ readonly windowId?: string }>).detail;
    const windowId = detail?.windowId;
    if (!windowId) return;
    const managed = platform.windows.findByWindowId(windowId);
    if (!managed || managed.element.hidden || managed.element.dataset.desktopHidden === "true") return;
    platform.windows.activate(windowId);
  };
  screenNavigation?.addEventListener("widget-restore-window", restoreWindowFromScreenNav);
  screenNavigation?.addEventListener("widget-focus-window", focusWindowFromScreenNav);

  type ManagedWindow = NonNullable<ReturnType<typeof platform.windows.findByWindowId>>;
  const provenanceByCatalog = new Map<string, ProvenanceInfo | null>();
  const decorateWindowProvenance = async (managed: ManagedWindow): Promise<void> => {
    const catalogId = managed.identity.catalogId;
    let info = provenanceByCatalog.get(catalogId);
    if (info === undefined) {
      let loaded = false;
      try {
        const apps = await platform.installedApps();
        for (const app of apps) {
          provenanceByCatalog.set(app.catalogId, {
            provenance: app.builtIn ? "local" : "remote",
            ...(app.authorPubkey ? { authorPubkey: app.authorPubkey } : {})
          });
        }
        loaded = true;
      } catch { /* leave provenance unknown; never label unverified data */ }
      if (loaded && provenanceByCatalog.get(catalogId) === undefined) provenanceByCatalog.set(catalogId, null);
      info = provenanceByCatalog.get(catalogId);
    }
    if (!managed.element.isConnected) return;
    const toolbar = managed.element.querySelector<HTMLElement>(".napplet-window-toolbar");
    if (!toolbar) return;
    let badge = toolbar.querySelector<HTMLElement>(".napplet-provenance");
    const presentation = info ? provenancePresentation(info) : undefined;
    if (!presentation) {
      badge?.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "napplet-provenance";
      toolbar.querySelector(".napplet-window-title")?.after(badge);
    }
    badge.textContent = presentation.visibleLabel;
    badge.dataset.provenance = presentation.kind;
    badge.setAttribute("aria-label", presentation.accessibleLabel);
    badge.title = presentation.title;
  };

  interface WindowMetadata {
    readonly catalogId: string;
    readonly launch: WindowLaunchDescriptor;
    readonly title: string;
    readonly order: number;
    readonly rect: WidgetRect | undefined;
    readonly hidden: boolean;
    readonly desktopHidden: boolean;
  }
  interface ClosedWindowRecord extends WindowMetadata {
    readonly windowId: string;
    readonly siblings: readonly { readonly windowId: string; readonly rect: WidgetRect | undefined }[];
  }
  const windowMetadata = new Map<string, WindowMetadata>();
  const closedWindows: ClosedWindowRecord[] = [];
  const parseGridRect = (element: Element | null): WidgetRect | undefined => {
    if (!(element instanceof HTMLElement)) return undefined;
    const columnMatch = /^(\d+)\s*\/\s*span\s+(\d+)$/.exec(element.style.gridColumn);
    const rowMatch = /^(\d+)\s*\/\s*span\s+(\d+)$/.exec(element.style.gridRow);
    if (!columnMatch || !rowMatch) return undefined;
    return {
      column: Number(columnMatch[1]) - 1,
      width: Number(columnMatch[2]),
      row: Number(rowMatch[1]) - 1,
      height: Number(rowMatch[2])
    };
  };
  const syncWindowMetadata = (): void => {
    const ids = platform.windows.listWindowIds();
    const current = new Set(ids);
    for (const [id, meta] of [...windowMetadata]) {
      if (current.has(id)) continue;
      const element = windowsContainer?.querySelector<HTMLElement>('.napplet-window[data-window-id="' + CSS.escape(id) + '"]') ?? null;
      const rect = (element ? widgetGrid?.rectOf(element) : undefined) ?? parseGridRect(element) ?? meta.rect;
      const hidden = element ? element.hidden : meta.hidden;
      const desktopHidden = element ? element.dataset.desktopHidden === "true" : meta.desktopHidden;
      if (!restoringSession) {
        const siblings = platform.windows.listWindowIds().flatMap((siblingId) => {
          const sibling = platform.windows.findByWindowId(siblingId);
          const siblingRect = (sibling ? widgetGrid?.rectOf(sibling.element) ?? parseGridRect(sibling.element) : undefined) ?? windowMetadata.get(siblingId)?.rect;
          return siblingRect ? [{ windowId: siblingId, rect: siblingRect }] : [];
        });
        closedWindows.push({ ...meta, windowId: id, rect, hidden, desktopHidden, siblings });
        if (closedWindows.length > 20) closedWindows.shift();
      }
      windowMetadata.delete(id);
    }
    ids.forEach((id, index) => {
      const managed = platform.windows.findByWindowId(id);
      if (!managed?.launch) return;
      const existing = windowMetadata.get(id);
      const title = managed.element.querySelector<HTMLElement>(".napplet-window-title")?.textContent?.trim() || existing?.title || "Napplet";
      const rect = widgetGrid?.rectOf(managed.element) ?? parseGridRect(managed.element) ?? existing?.rect;
      windowMetadata.set(id, {
        catalogId: managed.identity.catalogId,
        launch: managed.launch,
        title,
        order: index,
        rect,
        hidden: managed.element.hidden,
        desktopHidden: managed.element.dataset.desktopHidden === "true"
      });
      void decorateWindowProvenance(managed);
    });
  };

  const visibleWindowIds = (): readonly string[] => platform.windows.listWindowIds().filter((id) => {
    const managed = platform.windows.findByWindowId(id);
    return managed !== undefined && !managed.element.hidden && managed.element.dataset.desktopHidden !== "true";
  });
  const switchWindowFocus = (direction: "next" | "previous"): void => {
    const ids = visibleWindowIds();
    if (ids.length === 0) {
      notify({ tone: "info", message: "No visible windows to switch to." });
      return;
    }
    const targetId = nextWindowId(ids, platform.windows.focusedWindowId, direction);
    if (!targetId) return;
    const target = platform.windows.findByWindowId(targetId);
    platform.windows.activate(targetId);
    if (target) widgetGrid?.reveal(target.element);
  };
  const toggleShowDesktop = (): void => {
    const managed = platform.windows.listWindowIds().flatMap((id) => {
      const candidate = platform.windows.findByWindowId(id);
      return candidate ? [candidate] : [];
    });
    if (managed.length === 0) {
      notify({ tone: "info", message: "No windows are open." });
      return;
    }
    const shownDesktopHidden = managed.some((candidate) => candidate.element.dataset.desktopHidden === "true");
    if (shownDesktopHidden) {
      for (const candidate of managed) delete candidate.element.dataset.desktopHidden;
      notify({ tone: "success", message: "Restored desktop windows." });
    } else {
      let hiddenCount = 0;
      for (const candidate of managed) {
        if (candidate.element.hidden) continue;
        candidate.element.dataset.desktopHidden = "true";
        hiddenCount += 1;
      }
      if (hiddenCount === 0) {
        notify({ tone: "info", message: "No visible windows to hide." });
        return;
      }
      notify({ tone: "info", message: "Desktop shown. Press the shortcut again to restore windows." });
    }
    widgetGrid?.refresh();
  };
  const undoLastClose = async (): Promise<void> => {
    const record = closedWindows.pop();
    if (!record) {
      notify({ tone: "info", message: "Nothing to undo." });
      return;
    }
    try {
      // The closing iframe still owns the old window id during its exit presentation, so the
      // restored window takes a fresh id and keeps its session position and geometry instead.
      const opened = await platform.openInstalled(record.catalogId);
      platform.windows.setLaunchDescriptor(opened.windowId, record.launch);
      const managed = platform.windows.findByWindowId(opened.windowId);
      if (!managed) throw new Error("Restored window is unavailable");
      const layoutEntries = new Map<HTMLElement, WidgetRect>();
      for (const sibling of record.siblings) {
        const siblingManaged = platform.windows.findByWindowId(sibling.windowId);
        if (siblingManaged && sibling.rect) layoutEntries.set(siblingManaged.element, sibling.rect);
      }
      if (record.rect) layoutEntries.set(managed.element, record.rect);
      if (layoutEntries.size > 0) widgetGrid?.restoreLayout(layoutEntries);
      if (record.hidden) managed.element.hidden = true;
      if (record.desktopHidden) managed.element.dataset.desktopHidden = "true";
      // Session/screen order comes from the window manager; moving a loaded iframe in the DOM
      // would reload it and trip the NIP-5D second-load revocation.
      platform.windows.reorder(opened.windowId, record.order);
      widgetGrid?.refresh();
      if (!managed.element.hidden && managed.element.dataset.desktopHidden !== "true") {
        platform.windows.activate(opened.windowId);
        widgetGrid?.reveal(managed.element);
      }
      notify({ tone: "success", message: "Restored " + opened.title + "." });
    } catch (error) {
      console.error("Unable to restore closed window", { error });
      const message = error instanceof Error ? error.message : "Unable to restore window";
      notify({ tone: "error", message: "Could not restore window: " + message });
    }
  };
  onShellShortcut = (id: ShortcutId): void => {
    if (id === "previous-window") switchWindowFocus("previous");
    else if (id === "next-window") switchWindowFocus("next");
    else if (id === "show-desktop") toggleShowDesktop();
    else if (id === "undo-close") void undoLastClose();
  };

  const currentSession = (): WindowSession => {
    const windows = platform.windows.listWindowIds().flatMap((windowId) => {
      const managed = platform.windows.findByWindowId(windowId);
      if (!managed?.launch) return [];
      const replacesWindowId = managed.replacesWindowId;
      const replaced = replacesWindowId ? platform.windows.findByWindowId(replacesWindowId) : undefined;
      return [{
        windowId, catalogId: managed.identity.catalogId, launch: managed.launch, hidden: managed.element.hidden,
        ...(replacesWindowId && replaced?.element.hidden ? { replacesWindowId } : {})
      }];
    });
    const focusedWindowId = platform.windows.focusedWindowId;
    return {
      version: 3, windows,
      ...(focusedWindowId && windows.some((window) => window.windowId === focusedWindowId) ? { focusedWindowId } : {})
    };
  };
  const unsubscribeWindows = platform.windows.onWindowsChanged(() => {
    if (restoringSession) return;
    syncWindowMetadata();
    windowSessions.set(currentSession());
    updateEmptyWorkspace();
  });
  window.addEventListener("pagehide", () => {
    unsubscribeWindows();
    onShellShortcut = null;
    nappletConsoleView?.close();
    toastCenter?.destroy();
  }, { once: true });

  form?.addEventListener("submit", (event) => { event.preventDefault(); void openCoordinate(); });
  platformLoadingTween?.kill();
  document.removeEventListener("visibilitychange", syncPlatformLoader);
  if (status) status.hidden = true;
  void (async () => {
    const restoredIds = new Map<string, string>();
    for (const saved of initialSession.windows) {
      try {
        const launch = saved.launch;
        if (!saved.catalogId) throw new Error("Saved Napplet is no longer installed");
        const opened = await platform.openInstalled(saved.catalogId, { windowId: saved.windowId });
        restoredIds.set(saved.windowId, opened.windowId);
        platform.windows.setLaunchDescriptor(opened.windowId, saved.launch);
        const managed = platform.windows.findByWindowId(opened.windowId);
        if (saved.launch.type === "intent" && managed) {
          await managed.ready;
          platform.deliverIntent(opened.windowId, saved.launch);
        }
      } catch (error) {
        console.error("Unable to restore saved Napplet window", { catalogId: saved.catalogId, error });
      }
    }
    for (const saved of initialSession.windows) {
      const targetId = restoredIds.get(saved.windowId);
      const callerId = saved.replacesWindowId ? restoredIds.get(saved.replacesWindowId) : undefined;
      if (targetId && callerId) platform.windows.focus(targetId, callerId);
    }
    for (const saved of initialSession.windows) {
      const restoredId = restoredIds.get(saved.windowId);
      const managed = restoredId ? platform.windows.findByWindowId(restoredId) : undefined;
      if (managed) managed.element.hidden = saved.hidden;
    }
    const focusedId = initialSession.focusedWindowId ? restoredIds.get(initialSession.focusedWindowId) : undefined;
    if (focusedId) platform.windows.activate(focusedId);
  })().catch((error: unknown) => {
    console.error("Unable to restore saved Napplet session", error);
  }).finally(() => {
    restoringSession = false;
    syncWindowMetadata();
    windowSessions.set(currentSession());
    updateEmptyWorkspace();
    widgetGrid?.refresh();
  });
}).catch((error: unknown) => {
  const message = `Startup failed: ${error instanceof Error ? error.message : "unknown error"}`;
  platformLoadingTween?.kill();
  document.removeEventListener("visibilitychange", syncPlatformLoader);
  if (!status) return;
  status.textContent = message;
  status.dataset.state = "error";
  status.title = message;
  status.setAttribute("role", "alert");
});

window.addEventListener("pagehide", () => widgetGrid?.destroy(), { once: true });

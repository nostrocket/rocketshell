import { gsap } from "gsap";
import type { DockLauncher } from "./dock-launchers.js";

export interface LauncherElements {
  readonly trigger: HTMLButtonElement;
  readonly panel: HTMLElement;
  readonly close: HTMLButtonElement;
  readonly list: HTMLElement;
  readonly error: HTMLElement;
  readonly status: HTMLElement;
}

export interface LauncherViewOptions {
  readonly elements: LauncherElements;
  readonly reducedMotion: MediaQueryList;
  readonly onOpen: (launcher: DockLauncher) => void;
  readonly onOpened?: () => void;
  /** Runs before the panel is shown so sibling menus can close first. */
  readonly onBeforeOpen?: () => void;
}

export interface LauncherView {
  open(): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
  render(launchers: readonly DockLauncher[], error?: string): void;
  destroy(): void;
}

const makeIcon = (launcher: DockLauncher): HTMLElement => {
  const icon = document.createElement("span");
  icon.className = "launcher-item-icon";
  icon.setAttribute("aria-hidden", "true");
  if (launcher.iconUrl && /^data:image\//i.test(launcher.iconUrl)) {
    const image = document.createElement("img");
    image.alt = "";
    image.src = launcher.iconUrl;
    image.addEventListener("error", () => {
      image.remove();
      icon.textContent = launcher.initial;
    });
    icon.append(image);
  } else {
    icon.textContent = launcher.initial;
  }
  return icon;
};

export const createLauncherView = (options: LauncherViewOptions): LauncherView => {
  const { trigger, panel, close, list, error, status } = options.elements;
  let open = false;

  const closePanel = (restoreFocus = false): void => {
    if (!open) return;
    open = false;
    trigger.setAttribute("aria-expanded", "false");
    gsap.killTweensOf(panel);
    const finish = (): void => {
      if (open) return;
      panel.hidden = true;
      gsap.set(panel, { clearProps: "opacity,visibility,transform" });
    };
    if (options.reducedMotion.matches) finish();
    else gsap.to(panel, { autoAlpha: 0, y: -8, scale: .98, duration: .14, ease: "power2.in", onComplete: finish });
    if (restoreFocus) trigger.focus();
  };

  const openPanel = (): void => {
    if (open) return;
    options.onBeforeOpen?.();
    open = true;
    trigger.setAttribute("aria-expanded", "true");
    panel.hidden = false;
    gsap.killTweensOf(panel);
    if (!options.reducedMotion.matches) {
      // Keep the panel focusable while it fades in; autoAlpha would hold visibility hidden and block focus.
      gsap.fromTo(panel,
        { opacity: 0, y: -10, scale: .98 },
        { opacity: 1, y: 0, scale: 1, duration: .22, ease: "power3.out", clearProps: "opacity,transform" }
      );
    }
    options.onOpened?.();
    const first = list.querySelector<HTMLButtonElement>(".launcher-item");
    (first ?? close).focus();
  };

  const render = (launchers: readonly DockLauncher[], errorMessage?: string): void => {
    error.hidden = !errorMessage;
    error.textContent = errorMessage ?? "";
    list.replaceChildren();
    if (errorMessage) {
      status.textContent = errorMessage;
    } else if (launchers.length === 0) {
      const empty = document.createElement("p");
      empty.className = "apps-launcher-empty";
      empty.textContent = "No verified apps are installed yet. Paste a Napplet coordinate in the command palette to install one.";
      list.append(empty);
      status.textContent = "No installed apps.";
    } else {
      status.textContent = launchers.length + " installed app" + (launchers.length === 1 ? "" : "s") + ".";
    }
    for (const launcher of launchers) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "launcher-item";
      item.dataset.catalogId = launcher.catalogId;
      item.setAttribute("aria-label", "Open " + launcher.title + (launcher.builtIn ? ", built-in app" : ", remote verified app"));
      item.append(makeIcon(launcher));
      const text = document.createElement("span");
      text.className = "launcher-item-text";
      const title = document.createElement("span");
      title.className = "launcher-item-title";
      title.textContent = launcher.title;
      const meta = document.createElement("span");
      meta.className = "launcher-item-meta";
      meta.textContent = launcher.builtIn ? "Built-in" : "Remote · manifest verified";
      text.append(title, meta);
      item.append(text);
      item.addEventListener("click", () => {
        closePanel(false);
        options.onOpen(launcher);
      });
      list.append(item);
    }
    if (open && (document.activeElement === close || document.activeElement === trigger || document.activeElement === document.body)) {
      const first = list.querySelector<HTMLButtonElement>(".launcher-item");
      (first ?? close).focus();
    }
  };

  trigger.addEventListener("click", () => {
    if (open) closePanel();
    else openPanel();
  });
  close.addEventListener("click", () => closePanel(true));
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>(".launcher-item"));
    if (buttons.length === 0) return;
    const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const next = buttons[(currentIndex + delta + buttons.length) % buttons.length];
    event.preventDefault();
    next?.focus();
  });

  return {
    open: openPanel,
    close: closePanel,
    isOpen: () => open,
    render,
    destroy() { gsap.killTweensOf(panel); }
  };
};

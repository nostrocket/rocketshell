import { gsap } from "gsap";

export type ToastTone = "info" | "success" | "error";

export interface ToastAction {
  readonly label: string;
  readonly onClick: () => void;
}

export interface ToastOptions {
  readonly id?: string;
  readonly tone?: ToastTone;
  readonly message: string;
  readonly duration?: number;
  readonly action?: ToastAction;
}

export interface ToastCenter {
  notify(options: ToastOptions): string;
  dismiss(id: string): void;
  clear(): void;
  destroy(): void;
}

export interface ToastElements {
  readonly polite: HTMLElement;
  readonly assertive: HTMLElement;
}

interface ToastRecord {
  readonly id: string;
  readonly tone: ToastTone;
  readonly key: string;
  element: HTMLElement;
  timer: ReturnType<typeof setTimeout> | undefined;
  duration: number;
  remove: () => void;
}

const DEFAULT_DURATION: Readonly<Record<ToastTone, number>> = {
  info: 4500,
  success: 4000,
  error: 7500
};

const MAX_VISIBLE = 5;

export const createToastCenter = (
  elements: ToastElements,
  reducedMotion: MediaQueryList = window.matchMedia("(prefers-reduced-motion: reduce)")
): ToastCenter => {
  const records = new Map<string, ToastRecord>();
  let counter = 0;

  const clearTimer = (record: ToastRecord): void => {
    if (record.timer !== undefined) {
      clearTimeout(record.timer);
      record.timer = undefined;
    }
  };

  const schedule = (record: ToastRecord): void => {
    clearTimer(record);
    if (record.duration <= 0) return;
    record.timer = setTimeout(() => {
      record.timer = undefined;
      // Never remove a toast while keyboard focus is inside it: pause until blur.
      if (record.element.contains(document.activeElement)) return;
      dismiss(record.id, false);
    }, record.duration);
  };

  const removeRecord = (record: ToastRecord): void => {
    if (!records.has(record.id)) return;
    clearTimer(record);
    records.delete(record.id);
    record.element.remove();
  };

  const dismiss = (id: string, restoreFocus = true): void => {
    const record = records.get(id);
    if (!record) return;
    clearTimer(record);
    const active = document.activeElement;
    const hadFocus = active instanceof HTMLElement && record.element.contains(active);
    records.delete(id);
    if (reducedMotion.matches) {
      record.element.remove();
      if (hadFocus && restoreFocus) focusAfterRemoval();
      return;
    }
    gsap.killTweensOf(record.element);
    gsap.to(record.element, {
      autoAlpha: 0,
      x: 18,
      duration: .16,
      ease: "power2.in",
      onComplete: () => {
        record.element.remove();
        if (hadFocus && restoreFocus) focusAfterRemoval();
      }
    });
  };

  let lastFocused: HTMLElement | null = null;

  const updateLastFocused = (): void => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && !(active.closest(".shell-toast"))) lastFocused = active;
  };

  const focusAfterRemoval = (): void => {
    if (lastFocused && lastFocused.isConnected) lastFocused.focus();
    else document.body.focus?.();
  };

  const notify = (options: ToastOptions): string => {
    const tone = options.tone ?? "info";
    const key = tone + "\u0000" + options.message;
    const existing = [...records.values()].find((record) => record.key === key);
    if (existing) {
      existing.duration = options.duration ?? existing.duration;
      schedule(existing);
      return existing.id;
    }
    const id = options.id ?? "toast-" + (++counter);
    const region = tone === "error" ? elements.assertive : elements.polite;
    const element = document.createElement("div");
    element.className = "shell-toast";
    element.dataset.tone = tone;
    element.dataset.toastId = id;
    if (tone === "error") element.setAttribute("role", "alert");
    const body = document.createElement("p");
    body.className = "shell-toast-message";
    body.textContent = options.message;
    element.append(body);
    if (options.action) {
      const actionButton = document.createElement("button");
      actionButton.type = "button";
      actionButton.className = "shell-toast-action";
      actionButton.textContent = options.action.label;
      actionButton.addEventListener("click", () => {
        options.action?.onClick();
        dismiss(id);
      });
      element.append(actionButton);
    }
    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "shell-toast-dismiss";
    closeButton.setAttribute("aria-label", "Dismiss notification: " + options.message);
    closeButton.textContent = "×";
    closeButton.addEventListener("click", () => dismiss(id));
    element.append(closeButton);

    const record: ToastRecord = { id, tone, key, element, timer: undefined, duration: options.duration ?? DEFAULT_DURATION[tone], remove: () => removeRecord(record) };
    element.addEventListener("mouseenter", () => clearTimer(record));
    element.addEventListener("mouseleave", () => schedule(record));
    element.addEventListener("focusin", () => { clearTimer(record); updateLastFocused(); });
    element.addEventListener("focusout", () => {
      if (!element.contains(document.activeElement)) schedule(record);
    });
    // Keep the element in the map before appending so synchronous observers see it.
    records.set(id, record);
    region.append(element);
    while (records.size > MAX_VISIBLE) {
      const oldest = records.values().next().value as ToastRecord | undefined;
      if (!oldest || oldest.id === id) break;
      removeRecord(oldest);
    }
    if (!reducedMotion.matches) {
      gsap.fromTo(element,
        { autoAlpha: 0, y: 12, scale: .97 },
        { autoAlpha: 1, y: 0, scale: 1, duration: .24, ease: "power3.out", clearProps: "opacity,visibility,transform" }
      );
    }
    schedule(record);
    return id;
  };

  const clear = (): void => {
    for (const record of [...records.values()]) {
      clearTimer(record);
      records.delete(record.id);
      gsap.killTweensOf(record.element);
      record.element.remove();
    }
  };

  return {
    notify,
    dismiss: (id) => dismiss(id),
    clear,
    destroy() {
      clear();
    }
  };
};

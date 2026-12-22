import { gsap } from "gsap";
import type { ManagedNappletWindow, WindowMotion } from "@platform/napplet-gateway";
import { clearGsapProps } from "./gsap-props.js";

export interface WindowMotionOptions {
  readonly reducedMotion: MediaQueryList;
  readonly isRestoring: () => boolean;
}

export const WINDOW_OPEN_DURATION = .42;
export const WINDOW_CLOSE_DURATION = .22;

const clearOpeningState = (element: HTMLElement): void => {
  delete element.dataset.windowMotion;
  clearGsapProps([element], "opacity,visibility,transform,transformOrigin,willChange");
};

/**
 * Shell-owned GSAP presentation for Napplet window open and close.
 * Kept outside the gateway so animation libraries never enter the platform contract.
 */
export const createWindowMotion = ({ reducedMotion, isRestoring }: WindowMotionOptions): WindowMotion => ({
  open(window: ManagedNappletWindow): void {
    const { element } = window;
    if (reducedMotion.matches || isRestoring() || element.dataset.windowClosing === "true") return;
    gsap.killTweensOf(element);
    element.dataset.windowMotion = "opening";
    element.style.willChange = "transform, opacity";
    gsap.fromTo(element,
      { autoAlpha: 0, scale: .9, y: 28, transformOrigin: "center center" },
      {
        autoAlpha: 1, scale: 1, y: 0,
        duration: WINDOW_OPEN_DURATION,
        ease: "power3.out",
        overwrite: "auto",
        onComplete: () => clearOpeningState(element),
        onInterrupt: () => { delete element.dataset.windowMotion; }
      });
  },
  closing(window: ManagedNappletWindow): void | Promise<void> {
    const { element } = window;
    if (
      reducedMotion.matches
      || isRestoring()
      || element.hidden
      || element.dataset.startupPending === "true"
      || element.dataset.layoutPending === "true"
      || typeof element.getBoundingClientRect !== "function"
    ) return;
    const opening = element.dataset.windowMotion === "opening";
    gsap.killTweensOf(element);
    delete element.dataset.windowMotion;
    // Interrupted openings can carry a mid-flight transform; measure the layout box instead.
    if (opening) clearGsapProps([element], "transform,transformOrigin");
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    element.dataset.windowClosing = "true";
    // Pin the live element outside the grid flow without reparenting it, so its iframe stays loaded.
    element.style.position = "fixed";
    element.style.left = `${rect.left}px`;
    element.style.top = `${rect.top}px`;
    element.style.width = `${rect.width}px`;
    element.style.height = `${rect.height}px`;
    element.style.margin = "0";
    element.style.pointerEvents = "none";
    element.style.zIndex = "8";
    element.style.willChange = "transform, opacity";
    element.setAttribute("aria-hidden", "true");
    element.setAttribute("inert", "");
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };
      gsap.to(element, {
        autoAlpha: 0,
        scale: .92,
        y: 16,
        duration: WINDOW_CLOSE_DURATION,
        ease: "power2.in",
        overwrite: "auto",
        onComplete: finish,
        onInterrupt: finish
      });
    });
  },
  cancel(window: ManagedNappletWindow): void {
    const { element } = window;
    gsap.killTweensOf(element);
    delete element.dataset.windowMotion;
    delete element.dataset.windowClosing;
  }
});

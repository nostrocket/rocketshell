import { beforeEach, describe, expect, it, vi } from "vitest";

const tweenConfigs: Array<{ vars: Record<string, unknown>; target: unknown }> = [];
const setCalls: Array<{ target: unknown; vars: Record<string, unknown> }> = [];

vi.mock("gsap", () => ({
  gsap: {
    killTweensOf: vi.fn(),
    fromTo: vi.fn((target: unknown, _from: Record<string, unknown>, vars: Record<string, unknown>) => {
      tweenConfigs.push({ target, vars });
      return {};
    }),
    to: vi.fn((target: unknown, vars: Record<string, unknown>) => {
      tweenConfigs.push({ target, vars });
      return {};
    }),
    set: vi.fn((target: unknown, vars: Record<string, unknown>) => {
      setCalls.push({ target, vars });
    })
  }
}));

import { gsap } from "gsap";
import { createWindowMotion } from "./window-motion.js";
import type { ManagedNappletWindow } from "@platform/napplet-gateway";

const reducedMotion = (matches: boolean): MediaQueryList => ({ matches }) as MediaQueryList;

const fakeWindow = (overrides: Partial<{ hidden: boolean; dataset: Record<string, string>; rect: { left: number; top: number; width: number; height: number } }> = {}) => {
  const listenerRecords: Record<string, string> = {};
  const style: Record<string, string> = {};
  const attributes = new Map<string, string>();
  const element = {
    hidden: overrides.hidden ?? false,
    dataset: overrides.dataset ?? { ...listenerRecords },
    style,
    setAttribute: vi.fn((name: string, value: string) => { attributes.set(name, value); }),
    getBoundingClientRect: vi.fn(() => overrides.rect ?? { left: 20, top: 30, width: 400, height: 300 })
  };
  return {
    element,
    attributes,
    managed: { element } as unknown as ManagedNappletWindow
  };
};

const lastTween = () => tweenConfigs[tweenConfigs.length - 1]!;

describe("window motion", () => {
  beforeEach(() => {
    tweenConfigs.length = 0;
    setCalls.length = 0;
    vi.clearAllMocks();
  });

  it("animates the first reveal and clears opening state when it completes", () => {
    const { element, managed } = fakeWindow();
    const motion = createWindowMotion({ reducedMotion: reducedMotion(false), isRestoring: () => false });
    motion.open?.(managed);
    expect(gsap.fromTo).toHaveBeenCalledOnce();
    expect(element.dataset.windowMotion).toBe("opening");
    expect(element.style.willChange).toBe("transform, opacity");
    const { vars } = lastTween();
    expect(vars.autoAlpha).toBe(1);
    expect(vars.ease).toBe("power3.out");
    (vars.onComplete as () => void)();
    expect(element.dataset.windowMotion).toBeUndefined();
    expect(gsap.set).toHaveBeenCalledWith(element, { clearProps: "opacity,visibility,transform,transformOrigin,willChange" });
  });

  it("skips opening motion for reduced motion, session restore, or a closing window", () => {
    const { managed } = fakeWindow();
    createWindowMotion({ reducedMotion: reducedMotion(true), isRestoring: () => false }).open?.(managed);
    createWindowMotion({ reducedMotion: reducedMotion(false), isRestoring: () => true }).open?.(managed);
    const closing = fakeWindow({ dataset: { windowClosing: "true" } });
    createWindowMotion({ reducedMotion: reducedMotion(false), isRestoring: () => false }).open?.(closing.managed);
    expect(gsap.fromTo).not.toHaveBeenCalled();
  });

  it("leaves no opening state when the entrance is interrupted", () => {
    const { element, managed } = fakeWindow();
    const motion = createWindowMotion({ reducedMotion: reducedMotion(false), isRestoring: () => false });
    motion.open?.(managed);
    (lastTween().vars.onInterrupt as () => void)();
    expect(element.dataset.windowMotion).toBeUndefined();
  });

  it("pins a closing window outside grid flow and resolves when its exit settles", async () => {
    const { element, attributes, managed } = fakeWindow();
    const motion = createWindowMotion({ reducedMotion: reducedMotion(false), isRestoring: () => false });
    const closing = motion.closing?.(managed);
    expect(closing).toBeInstanceOf(Promise);
    expect(element.dataset.windowClosing).toBe("true");
    expect(element.style).toMatchObject({
      position: "fixed", left: "20px", top: "30px", width: "400px", height: "300px",
      margin: "0", pointerEvents: "none", zIndex: "8"
    });
    expect(attributes.get("aria-hidden")).toBe("true");
    expect(attributes.get("inert")).toBe("");
    const { vars } = lastTween();
    expect(vars.ease).toBe("power2.in");
    expect(vars.duration).toBeCloseTo(.22);
    let settled = false;
    void closing?.then(() => { settled = true; });
    expect(settled).toBe(false);
    (vars.onComplete as () => void)();
    await Promise.resolve();
    expect(settled).toBe(true);
  });

  it("resolves close and resets transform when closing interrupts an opening", async () => {
    const { element, managed } = fakeWindow({ dataset: { windowMotion: "opening" } });
    const motion = createWindowMotion({ reducedMotion: reducedMotion(false), isRestoring: () => false });
    const closing = motion.closing?.(managed);
    expect(setCalls).toContainEqual({ target: element, vars: { clearProps: "transform,transformOrigin" } });
    expect(element.dataset.windowMotion).toBeUndefined();
    expect(element.dataset.windowClosing).toBe("true");
    const { vars } = lastTween();
    (vars.onInterrupt as () => void)();
    await expect(closing).resolves.toBeUndefined();
  });

  it("skips close motion for reduced motion, restore, hidden, or pending layout windows", () => {
    const cases = [
      createWindowMotion({ reducedMotion: reducedMotion(true), isRestoring: () => false }),
      createWindowMotion({ reducedMotion: reducedMotion(false), isRestoring: () => true })
    ];
    for (const motion of cases) expect(motion.closing?.(fakeWindow().managed)).toBeUndefined();
    const hidden = createWindowMotion({ reducedMotion: reducedMotion(false), isRestoring: () => false });
    expect(hidden.closing?.(fakeWindow({ hidden: true }).managed)).toBeUndefined();
    for (const dataset of [{ startupPending: "true" }, { layoutPending: "true" }]) {
      expect(hidden.closing?.(fakeWindow({ dataset }).managed)).toBeUndefined();
      expect(hidden.closing?.(fakeWindow({ rect: { left: 0, top: 0, width: 0, height: 0 } }).managed)).toBeUndefined();
    }
    expect(gsap.to).not.toHaveBeenCalled();
  });

  it("cancels an in-flight close presentation", () => {
    const { element, managed } = fakeWindow({ dataset: { windowClosing: "true", windowMotion: "opening" } });
    const motion = createWindowMotion({ reducedMotion: reducedMotion(false), isRestoring: () => false });
    motion.cancel?.(managed);
    expect(gsap.killTweensOf).toHaveBeenCalledWith(element);
    expect(element.dataset.windowClosing).toBeUndefined();
    expect(element.dataset.windowMotion).toBeUndefined();
  });
});

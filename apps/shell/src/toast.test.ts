import { describe, expect, it } from "vitest";
import { createToastCenter } from "./toast.js";
import type { ToastCenter, ToastElements } from "./toast.js";

const fakeElement = () => {
  const append = [] as unknown[];
  return {
    append: (...children: unknown[]) => { append.push(...children); },
    addEventListener: () => {},
    remove: () => {},
    contains: () => false,
    className: "",
    dataset: {} as Record<string, string>,
    setAttribute: () => {},
    textContent: ""
  } as unknown as HTMLElement;
};

describe("toast center availability", () => {
  it("creates a toast center for polite and assertive regions", () => {
    const elements: ToastElements = { polite: fakeElement(), assertive: fakeElement() };
    const reducedMotion = { matches: true } as MediaQueryList;
    const center: ToastCenter = createToastCenter(elements, reducedMotion);
    expect(typeof center.notify).toBe("function");
    expect(typeof center.dismiss).toBe("function");
  });
});

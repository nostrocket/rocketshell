import { beforeEach, describe, expect, it, vi } from "vitest";

const setCalls: Array<{ target: unknown; vars: Record<string, unknown> }> = [];

vi.mock("gsap", () => ({
  gsap: {
    set: vi.fn((target: unknown, vars: Record<string, unknown>) => {
      setCalls.push({ target, vars });
    })
  }
}));

import { clearGsapProps } from "./gsap-props.js";

const fakeStyle = () => {
  const removed: string[] = [];
  return { removed, removeProperty: (property: string) => { removed.push(property); } };
};

describe("GSAP property cleanup", () => {
  beforeEach(() => {
    setCalls.length = 0;
    vi.clearAllMocks();
  });

  it("clears rendered targets through GSAP", () => {
    const style = fakeStyle();
    const element = { hidden: false, isConnected: true, getClientRects: () => [{}], style };
    clearGsapProps([element], "opacity,visibility,transform,filter");
    expect(setCalls).toEqual([{ target: element, vars: { clearProps: "opacity,visibility,transform,filter" } }]);
    expect(style.removed).toEqual([]);
  });

  it("clears hidden and unrendered targets without asking GSAP to measure them", () => {
    for (const element of [
      { hidden: true, isConnected: true, getClientRects: () => [{}], style: fakeStyle(), _gsap: {} as { uncache?: number } },
      { hidden: false, isConnected: true, getClientRects: () => [], style: fakeStyle(), _gsap: {} as { uncache?: number } }
    ]) {
      clearGsapProps([element], "opacity,visibility,transform,filter");
      expect(element.style.removed).toHaveLength(7);
      expect(new Set(element.style.removed)).toEqual(new Set(["opacity", "visibility", "transform", "translate", "rotate", "scale", "filter"]));
      expect(element._gsap.uncache).toBe(1);
    }
    expect(setCalls).toEqual([]);
  });
});

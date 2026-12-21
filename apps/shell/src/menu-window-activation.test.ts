import { describe, expect, it, vi } from "vitest";
import { activateOpenWindow } from "./menu-window-activation";

describe("menu window activation", () => {
  const catalogId = "cat_" + "a".repeat(64);
  it("shows, focuses, and reveals an existing matching widget without creating another", () => {
    const element = {} as HTMLElement;
    const focus = vi.fn();
    const existing = { identity: { windowId: "window-1", catalogId }, element, iframe: { focus } } as never;
    const windows = { findByCatalogId: vi.fn(() => existing), show: vi.fn() };
    const grid = { reveal: vi.fn() };

    expect(activateOpenWindow(windows, grid, catalogId)).toBe(existing);
    expect(windows.findByCatalogId).toHaveBeenCalledWith(catalogId);
    expect(windows.show).toHaveBeenCalledWith("window-1");
    expect(grid.reveal).toHaveBeenCalledWith(element);
    expect(focus).toHaveBeenCalledOnce();
  });

  it("leaves unopened widgets for the normal creation path", () => {
    const windows = { findByCatalogId: vi.fn(() => undefined), show: vi.fn() };
    const grid = { reveal: vi.fn() };
    expect(activateOpenWindow(windows, grid, catalogId)).toBeUndefined();
    expect(windows.show).not.toHaveBeenCalled();
    expect(grid.reveal).not.toHaveBeenCalled();
  });
});

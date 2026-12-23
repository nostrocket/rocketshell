import { describe, expect, it } from "vitest";
import { isEditableTarget, nextListIndex, resolveShortcut } from "./nav";

describe("resolveShortcut", () => {
  it("focuses the smart input on Ctrl/Cmd+K even from editable fields", () => {
    expect(resolveShortcut({ key: "k", ctrlKey: true, editable: false })).toBe("focus-open");
    expect(resolveShortcut({ key: "K", metaKey: true, editable: true })).toBe("focus-open");
    expect(resolveShortcut({ key: "k", ctrlKey: true, shiftKey: true, editable: false })).toBeUndefined();
    expect(resolveShortcut({ key: "k", editable: false })).toBeUndefined();
  });

  it("focuses the list filter with slash and navigates up only outside editable fields", () => {
    expect(resolveShortcut({ key: "/", editable: false })).toBe("focus-filter");
    expect(resolveShortcut({ key: "/", editable: true })).toBeUndefined();
    expect(resolveShortcut({ key: "Escape", editable: false })).toBe("up");
    expect(resolveShortcut({ key: "Backspace", editable: false })).toBe("up");
    expect(resolveShortcut({ key: "Escape", editable: true })).toBeUndefined();
    expect(resolveShortcut({ key: "Backspace", editable: true })).toBeUndefined();
    expect(resolveShortcut({ key: "/", ctrlKey: true, editable: false })).toBeUndefined();
  });
});

describe("nextListIndex", () => {
  it("moves with arrows and j/k, clamps edges, and supports Home/End", () => {
    expect(nextListIndex(-1, "ArrowDown", 3)).toBe(0);
    expect(nextListIndex(2, "ArrowDown", 3)).toBe(2);
    expect(nextListIndex(-1, "ArrowUp", 3)).toBe(2);
    expect(nextListIndex(0, "ArrowUp", 3)).toBe(0);
    expect(nextListIndex(0, "j", 3)).toBe(1);
    expect(nextListIndex(1, "k", 3)).toBe(0);
    expect(nextListIndex(1, "Home", 3)).toBe(0);
    expect(nextListIndex(0, "End", 3)).toBe(2);
    expect(nextListIndex(0, "x", 3)).toBeUndefined();
    expect(nextListIndex(0, "ArrowDown", 0)).toBeUndefined();
  });
});

describe("isEditableTarget", () => {
  it("recognizes form fields, contenteditable, and textbox roles", () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget({})).toBe(false);
    expect(isEditableTarget({ tagName: "input" })).toBe(true);
    expect(isEditableTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableTarget({ tagName: "SELECT" })).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", getAttribute: (name: string) => (name === "role" ? "combobox" : null) })).toBe(true);
    expect(isEditableTarget({ tagName: "BUTTON", getAttribute: () => "button" })).toBe(false);
  });
});

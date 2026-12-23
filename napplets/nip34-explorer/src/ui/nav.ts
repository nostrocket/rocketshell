export type NavShortcut = "focus-open" | "focus-filter" | "up";

export interface ShortcutEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  editable: boolean;
}

/** Resolve global keyboard shortcuts without colliding with editable fields. */
export function resolveShortcut(event: ShortcutEventLike): NavShortcut | undefined {
  const key = event.key;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key.toLowerCase() === "k") {
    return "focus-open";
  }
  if (event.editable) return undefined;
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
  if (key === "/") return "focus-filter";
  if (key === "Escape" || key === "Backspace") return "up";
  return undefined;
}

/** Resolve list roving-focus movement for Arrow keys and j/k. */
export function nextListIndex(current: number, key: string, count: number): number | undefined {
  if (count <= 0) return undefined;
  if (key === "ArrowDown" || key === "j") return current < 0 ? 0 : Math.min(count - 1, current + 1);
  if (key === "ArrowUp" || key === "k") return current < 0 ? count - 1 : Math.max(0, current - 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return undefined;
}

export interface EditableLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
}

export function isEditableTarget(target: EventTarget | EditableLike | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;
  const node = target as EditableLike;
  if (node.isContentEditable) return true;
  const tag = (node.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  const role = node.getAttribute?.("role");
  return role === "textbox" || role === "searchbox" || role === "combobox";
}

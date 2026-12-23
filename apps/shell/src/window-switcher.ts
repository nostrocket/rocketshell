export type WindowCycleDirection = "next" | "previous";

/** Returns the next window id in list order, wrapping in both directions. */
export const nextWindowId = (
  windowIds: readonly string[],
  currentId: string | undefined,
  direction: WindowCycleDirection = "next"
): string | undefined => {
  if (windowIds.length === 0) return undefined;
  const index = currentId === undefined ? -1 : windowIds.indexOf(currentId);
  if (index === -1) return direction === "next" ? windowIds[0] : windowIds[windowIds.length - 1];
  const step = direction === "next" ? 1 : -1;
  return windowIds[(index + step + windowIds.length) % windowIds.length];
};

/** The empty-workspace state is visible only when no managed window is open. */
export const emptyWorkspaceVisible = (openWindowCount: number): boolean => openWindowCount === 0;

/** Moves a window id to a requested position without duplicating it. */
export const orderedWindowIds = (windowIds: readonly string[], windowId: string, index: number): readonly string[] => {
  const without = windowIds.filter((id) => id !== windowId);
  const clamped = Math.max(0, Math.min(without.length, index));
  return [...without.slice(0, clamped), windowId, ...without.slice(clamped)];
};

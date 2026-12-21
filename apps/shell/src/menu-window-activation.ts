import type { ManagedNappletWindow } from "@platform/napplet-gateway";
import type { WidgetGridController } from "./widget-layout.js";

interface OpenWindowLookup {
  findByCatalogId(catalogId: string): ManagedNappletWindow | undefined;
  show(windowId: string): void;
}

export const activateOpenWindow = (
  windows: OpenWindowLookup,
  grid: Pick<WidgetGridController, "reveal"> | null,
  catalogId: string
): ManagedNappletWindow | undefined => {
  const existing = windows.findByCatalogId(catalogId);
  if (!existing) return undefined;
  windows.show(existing.identity.windowId);
  grid?.reveal(existing.element);
  existing.iframe.focus();
  return existing;
};

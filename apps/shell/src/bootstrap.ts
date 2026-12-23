import { createBrowserPlatform, type BrowserPlatform, type BrowserPlatformOptions } from "./platform.js";

export async function bootstrap(options: BrowserPlatformOptions = {}): Promise<BrowserPlatform> {
  const container = document.querySelector<HTMLElement>("#windows");
  if (!container) throw new Error("Napplet window container missing");
  return createBrowserPlatform(container, options);
}

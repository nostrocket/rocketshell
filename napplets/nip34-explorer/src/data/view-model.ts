import { validateLinkUrl } from "../domain/format";
import type { RuntimeCapabilities } from "./capabilities";

export function identityBadgeModel(caps: RuntimeCapabilities, pubkey: string): { text: string; signedIn: boolean; detail: string } {
  if (!caps.identity) return { text: "Identity unavailable", signedIn: false, detail: "The optional identity domain is not provided by this shell." };
  if (!pubkey) return { text: "Signed out", signedIn: false, detail: "No active public key; repositories can still be opened from pins or the open field." };
  return { text: `Signed in · ${pubkey.slice(0, 8)}…${pubkey.slice(-6)}`, signedIn: true, detail: "Read-only public identity." };
}

export function avatarModel(caps: RuntimeCapabilities, pictureUrl: string | undefined): { mode: "image" | "initials"; url?: string } {
  if (!caps.resource || !pictureUrl) return { mode: "initials" };
  const valid = validateLinkUrl(pictureUrl);
  return valid ? { mode: "image", url: valid } : { mode: "initials" };
}

export function linkControlModel(caps: RuntimeCapabilities, url: string): { mode: "button" | "selectable" | "blocked"; normalized?: string } {
  const normalized = validateLinkUrl(url);
  if (!normalized) return { mode: "blocked" };
  return caps.link ? { mode: "button", normalized } : { mode: "selectable", normalized };
}

export function storageModeModel(caps: RuntimeCapabilities, degraded: boolean): { mode: "persistent" | "memory"; hint: string } {
  if (!caps.storage) return { mode: "memory", hint: "Saved locally unavailable; using in-memory state." };
  if (degraded) return { mode: "memory", hint: "Saved locally unavailable; storage failed, using in-memory state." };
  return { mode: "persistent", hint: "Selections and pins are saved through shell storage." };
}

export function configSourceModel(caps: RuntimeCapabilities): { source: "shell" | "defaults"; label: string } {
  return caps.config
    ? { source: "shell", label: "Configuration provided by shell settings." }
    : { source: "defaults", label: "Shell config domain unavailable; using built-in defaults." };
}

export function intentModel(caps: RuntimeCapabilities): { mode: "listening" | "unavailable"; label: string } {
  return caps.intent
    ? { mode: "listening", label: "Ready for napplet:repo/open deliveries." }
    : { mode: "unavailable", label: "Shell intent domain unavailable; incoming repository deliveries are disabled." };
}

export function themeSourceModel(caps: RuntimeCapabilities): { source: "shell" | "fallback"; label: string } {
  return caps.theme
    ? { source: "shell", label: "Theme follows the shell." }
    : { source: "fallback", label: "Shell theme domain unavailable; using the dark fallback palette." };
}

export function resourceModel(caps: RuntimeCapabilities): { mode: "avatars" | "initials"; label: string } {
  return caps.resource
    ? { mode: "avatars", label: "Author pictures are loaded through the shell resource domain with initials fallback." }
    : { mode: "initials", label: "Shell resource domain unavailable; showing initials instead of author pictures." };
}

export function describeFallbacks(caps: RuntimeCapabilities, pubkey: string): string[] {
  return [
    identityBadgeModel(caps, pubkey).detail,
    storageModeModel(caps, false).hint,
    resourceModel(caps).label,
    themeSourceModel(caps).label,
    linkControlModel(caps, "https://example.com").mode === "button" ? "External links open through the shell." : "Shell link domain unavailable; URLs are selectable text.",
    configSourceModel(caps).label,
    intentModel(caps).label
  ];
}

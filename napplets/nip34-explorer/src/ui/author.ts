import { shortPubkey } from "../domain/format";
import type { AuthorProfile } from "../data/profiles-loader";
import { el } from "./dom";

function profileFor(pubkey: string, profiles: ReadonlyMap<string, AuthorProfile>): AuthorProfile | undefined {
  return profiles.get(pubkey) ?? profiles.get(pubkey.toLowerCase());
}

export function authorName(pubkey: string, profiles: ReadonlyMap<string, AuthorProfile>): string {
  const name = profileFor(pubkey, profiles)?.name;
  return name && name.trim() ? name : shortPubkey(pubkey);
}

export function avatarEl(pubkey: string, profiles: ReadonlyMap<string, AuthorProfile>): HTMLElement {
  const profile = profileFor(pubkey, profiles);
  const name = profile?.name;
  const source = (name ?? pubkey).trim();
  const parts = source.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const initials = (parts.length > 1 ? `${parts[0]![0]}${parts[1]![0]}` : source.slice(0, 2)).toUpperCase().padEnd(2, "?");
  const avatar = el("span", { class: "avatar", title: name ?? pubkey, "aria-hidden": "true" },
    el("span", { class: "avatar-fallback", text: initials })
  );
  if (profile?.avatarUrl) {
    const img = el("img", { src: profile.avatarUrl, alt: "" });
    img.addEventListener("error", () => {
      img.remove();
    });
    avatar.appendChild(img);
  }
  return avatar;
}

export function authorEl(pubkey: string, profiles: ReadonlyMap<string, AuthorProfile>): HTMLElement {
  return el("span", { class: "author", title: pubkey },
    avatarEl(pubkey, profiles),
    el("span", { class: "author-name", text: authorName(pubkey, profiles) })
  );
}

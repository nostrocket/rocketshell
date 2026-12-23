import type { NostrFilter } from "@napplet/sdk";
import { normalizePubkey, validateLinkUrl } from "../domain/format";
import type { NostrEvent } from "../domain/types";
import type { RuntimeCapabilities } from "./capabilities";
import { loadAvatarObjectUrl } from "./optional-services";
import type { QueryLogger, QueryRunner } from "./query-runner";
import type { ExplorerSession } from "./session";

export const MAX_PROFILE_AUTHORS = 50;
export const PROFILE_QUERY_TIMEOUT_MS = 2000;
const AVATAR_CONCURRENCY = 4;

export interface AuthorProfile {
  name?: string;
  avatarUrl?: string;
}

export interface ProfilesResult {
  profiles: Map<string, AuthorProfile>;
  error?: string;
}

export interface ProfilesLoadOptions {
  onPartial?: (profiles: ReadonlyMap<string, AuthorProfile>) => void;
  avatarConcurrency?: number;
}

function profileName(content: Record<string, unknown>): string | undefined {
  for (const key of ["display_name", "name", "nip05"]) {
    const value = content[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 80);
  }
  return undefined;
}

export async function loadAuthorProfiles(
  runner: QueryRunner,
  authorsRaw: readonly string[],
  caps: RuntimeCapabilities,
  logger: QueryLogger,
  session: ExplorerSession,
  options: ProfilesLoadOptions = {}
): Promise<ProfilesResult> {
  const profiles = new Map<string, AuthorProfile>();
  const authors = [...new Set(authorsRaw.map((value) => normalizePubkey(value)).filter((value): value is string => Boolean(value)))].slice(0, MAX_PROFILE_AUTHORS);
  if (authors.length === 0) return { profiles };
  const outcome = await runner.query(
    [{ kinds: [0], authors }] as NostrFilter[],
    { authors, limit: authors.length, timeoutMs: PROFILE_QUERY_TIMEOUT_MS },
    { limit: authors.length, timeoutMs: PROFILE_QUERY_TIMEOUT_MS },
    "author profiles"
  );
  if (!outcome.ok) {
    logger.warn("[nip34-explorer] author profiles query failed; using initials", { error: outcome.error });
    return { profiles, error: outcome.error };
  }
  const latest = new Map<string, NostrEvent>();
  for (const event of outcome.events) {
    if (event.kind !== 0 || !authors.includes(event.pubkey.toLowerCase())) continue;
    const current = latest.get(event.pubkey.toLowerCase());
    if (!current || event.created_at > current.created_at || (event.created_at === current.created_at && event.id < current.id)) {
      latest.set(event.pubkey.toLowerCase(), event);
    }
  }
  const parsed: Array<{ author: string; picture?: string }> = [];
  for (const [author, event] of latest) {
    try {
      const content = JSON.parse(event.content) as Record<string, unknown>;
      const name = profileName(content);
      const picture = typeof content.picture === "string" ? validateLinkUrl(content.picture) : undefined;
      if (!name && !picture) continue;
      parsed.push({ author, ...(picture ? { picture } : {}) });
      if (name) profiles.set(author, { name });
    } catch (error) {
      logger.warn("[nip34-explorer] ignoring malformed author profile metadata", { author, eventId: event.id, error });
    }
  }
  if (profiles.size > 0) options.onPartial?.(new Map(profiles));

  const pictureAuthors = new Map<string, string[]>();
  for (const entry of parsed) {
    if (!entry.picture) continue;
    const authorsForPicture = pictureAuthors.get(entry.picture) ?? [];
    authorsForPicture.push(entry.author);
    pictureAuthors.set(entry.picture, authorsForPicture);
  }
  const uniquePictures = caps.resource ? [...pictureAuthors.keys()] : [];
  if (uniquePictures.length > 0) {
    const concurrency = Math.min(8, Math.max(1, Math.trunc(options.avatarConcurrency ?? AVATAR_CONCURRENCY)));
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < uniquePictures.length) {
        const picture = uniquePictures[cursor]!;
        cursor += 1;
        const avatarUrl = await loadAvatarObjectUrl(picture, { caps, logger });
        if (!avatarUrl) continue;
        session.trackObjectUrl(avatarUrl);
        for (const author of pictureAuthors.get(picture) ?? []) {
          const existing = profiles.get(author) ?? {};
          profiles.set(author, { ...existing, avatarUrl });
        }
        options.onPartial?.(new Map(profiles));
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, uniquePictures.length) }, () => worker()));
  }
  return { profiles };
}

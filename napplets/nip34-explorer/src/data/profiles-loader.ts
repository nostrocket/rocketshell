import type { NostrFilter } from "@napplet/sdk";
import { normalizePubkey, validateLinkUrl } from "../domain/format";
import type { NostrEvent } from "../domain/types";
import type { RuntimeCapabilities } from "./capabilities";
import { loadAvatarObjectUrl } from "./optional-services";
import type { QueryLogger, QueryRunner } from "./query-runner";
import type { ExplorerSession } from "./session";

export interface AuthorProfile {
  name?: string;
  avatarUrl?: string;
}

export interface ProfilesResult {
  profiles: Map<string, AuthorProfile>;
  error?: string;
}

export async function loadAuthorProfiles(
  runner: QueryRunner,
  authorsRaw: readonly string[],
  caps: RuntimeCapabilities,
  logger: QueryLogger,
  session: ExplorerSession
): Promise<ProfilesResult> {
  const profiles = new Map<string, AuthorProfile>();
  if (!caps.resource) return { profiles };
  const authors = [...new Set(authorsRaw.map((value) => normalizePubkey(value)).filter((value): value is string => Boolean(value)))].slice(0, 50);
  if (authors.length === 0) return { profiles };
  const outcome = await runner.query(
    [{ kinds: [0], authors }] as NostrFilter[],
    { authors, limit: authors.length, timeoutMs: 6000 },
    { limit: authors.length, timeoutMs: 6000 },
    "author profiles query"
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
  const avatarCache = new Map<string, string | undefined>();
  for (const [author, event] of latest) {
    try {
      const content = JSON.parse(event.content) as Record<string, unknown>;
      const nameValue = content.display_name ?? content.name ?? content.nip05;
      const name = typeof nameValue === "string" && nameValue.trim() ? nameValue.trim().slice(0, 80) : undefined;
      const picture = typeof content.picture === "string" ? validateLinkUrl(content.picture) : undefined;
      let avatarUrl: string | undefined;
      if (picture) {
        if (avatarCache.has(picture)) {
          avatarUrl = avatarCache.get(picture);
        } else {
          avatarUrl = await loadAvatarObjectUrl(picture, { caps, logger });
          if (avatarUrl) session.trackObjectUrl(avatarUrl);
          avatarCache.set(picture, avatarUrl);
        }
      }
      if (name || avatarUrl) profiles.set(author, { ...(name ? { name } : {}), ...(avatarUrl ? { avatarUrl } : {}) });
    } catch (error) {
      logger.warn("[nip34-explorer] ignoring malformed author profile metadata", { author, eventId: event.id, error });
    }
  }
  return { profiles };
}

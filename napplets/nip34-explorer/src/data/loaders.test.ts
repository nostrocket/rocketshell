import { afterEach, describe, expect, it } from "vitest";
import type { NostrFilter } from "@napplet/sdk";
import { detectCapabilities } from "./capabilities";
import { QueryRunner, boundQueryOptions } from "./query-runner";
import { createRepositoryLoader } from "./repository-loader";
import { loadRepoList, searchReposByIdentifier } from "./list-loader";
import { loadRepoActivity } from "./thread-loader";
import { startRepoLive } from "./live";
import { loadAuthorProfiles } from "./profiles-loader";
import { ExplorerSession } from "./session";
import { event, pk, commit, hexId, encodeNaddr } from "../test/helpers";
import { KINDS } from "../domain/kinds";
import type { NostrEvent } from "../domain/types";

const ALICE = pk("alice");
const BOB = pk("bob");
const CAROL = pk("carol");
const MOD = pk("mod");
const ALICE_COORD = `30617:${ALICE}:repo`;
const BOB_COORD = `30617:${BOB}:repo`;

interface QueryCall {
  filters: NostrFilter[];
  options: Record<string, unknown>;
}

interface SubscribeCall {
  filters: NostrFilter[];
  options: Record<string, unknown>;
  handlers: Record<string, (arg: unknown) => void>;
  closed: number;
}

interface OutboxMock {
  queryCalls: QueryCall[];
  subscribeCalls: SubscribeCall[];
  query: (filters: NostrFilter | NostrFilter[], options?: Record<string, unknown>) => Promise<{ events: Array<{ event: NostrEvent }>; incomplete: boolean; error?: string }>;
  subscribe: (filters: NostrFilter | NostrFilter[], options?: Record<string, unknown>) => { on: (type: string, handler: (arg: unknown) => void) => void; close: () => void };
}

function tval(eventObj: NostrEvent, tagName: string): string[] {
  return eventObj.tags.filter((tag) => tag[0] === tagName).flatMap((tag) => tag.slice(1));
}

function matchesFilter(eventObj: NostrEvent, filter: NostrFilter): boolean {
  const record = filter as Record<string, unknown>;
  if (Array.isArray(record.kinds) && !(record.kinds as number[]).includes(eventObj.kind)) return false;
  if (Array.isArray(record.authors) && !(record.authors as string[]).map((a) => a.toLowerCase()).includes(eventObj.pubkey.toLowerCase())) return false;
  for (const [key, value] of Object.entries(record)) {
    if (!key.startsWith("#")) continue;
    const tagName = key.slice(1);
    const values = (Array.isArray(value) ? value : [value]).map(String);
    const eventValues = tval(eventObj, tagName);
    if (!eventValues.some((candidate) => values.includes(candidate))) return false;
  }
  return true;
}

function createOutboxMock(
  events: readonly NostrEvent[],
  options: {
    fail?: (filters: NostrFilter[], queryOptions: Record<string, unknown>) => string | undefined;
    failSubscribe?: (filters: NostrFilter[]) => boolean;
    hang?: boolean;
  } = {}
): OutboxMock {
  const queryCalls: QueryCall[] = [];
  const subscribeCalls: SubscribeCall[] = [];
  const query: OutboxMock["query"] = async (filters, queryOptions) => {
    const list = Array.isArray(filters) ? filters : [filters];
    const opts = queryOptions ?? {};
    queryCalls.push({ filters: list, options: opts });
    if (options.hang) return new Promise(() => undefined);
    const failure = options.fail?.(list, opts);
    if (failure) return { events: [], incomplete: true, error: failure };
    const matched = events.filter((eventObj) => list.some((filter) => matchesFilter(eventObj, filter)));
    return { events: matched.map((eventObj) => ({ event: eventObj })), incomplete: false };
  };
  const subscribe: OutboxMock["subscribe"] = (filters, subscribeOptions) => {
    const list = Array.isArray(filters) ? filters : [filters];
    const record: SubscribeCall = { filters: list, options: subscribeOptions ?? {}, handlers: {}, closed: 0 };
    subscribeCalls.push(record);
    if (options.failSubscribe?.(list)) throw new Error("subscribe rejected");
    return {
      on: (type, handler) => { record.handlers[type] = handler; },
      close: () => { record.closed += 1; }
    };
  };
  return { queryCalls, subscribeCalls, query, subscribe };
}

function installRuntime(outbox: OutboxMock, extras: Record<string, unknown> = {}) {
  const napplet = { outbox: { query: (f: NostrFilter | NostrFilter[], o?: Record<string, unknown>) => outbox.query(f, o), subscribe: (f: NostrFilter | NostrFilter[], o?: Record<string, unknown>) => outbox.subscribe(f, o) }, ...extras };
  (globalThis as Record<string, unknown>).window = { napplet };
  return detectCapabilities((globalThis as Record<string, unknown>).window);
}

function makeLogger() {
  const warns: string[] = [];
  const errors: string[] = [];
  return {
    warns,
    errors,
    logger: {
      warn: (message: string) => { warns.push(message); },
      error: (message: string) => { errors.push(message); }
    }
  };
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

function repoFixture() {
  const aliceAnnouncement = event({
    kind: KINDS.REPO,
    pubkey: ALICE,
    created_at: 1000,
    tags: [
      ["d", "repo"],
      ["M", ALICE],
      ["m", BOB],
      ["name", "Demo Repo"],
      ["description", "A demo"],
      ["clone", "https://git.example/demo.git"],
      ["relays", "wss://r1.example"],
      ["t", "demo"]
    ],
    content: ""
  });
  const bobAnnouncement = event({
    kind: KINDS.REPO,
    pubkey: BOB,
    created_at: 1000,
    tags: [["d", "repo"], ["m", BOB], ["M", ALICE]],
    content: ""
  });
  const stateEvent = event({
    kind: KINDS.REPO_STATE,
    pubkey: ALICE,
    created_at: 1200,
    tags: [["d", "repo"], ["refs/heads/main", commit("main")], ["HEAD", "ref: refs/heads/main"]],
    content: ""
  });
  const prId = hexId("pr-for-update");
  const issue = event({
    kind: KINDS.ISSUE,
    pubkey: BOB,
    created_at: 1300,
    tags: [["a", BOB_COORD], ["subject", "Bug report"], ["t", "bug"]],
    content: "Something broke"
  });
  const patch = event({
    kind: KINDS.PATCH,
    pubkey: BOB,
    created_at: 1400,
    tags: [["a", BOB_COORD], ["subject", "[PATCH] Fix bug"]],
    content: "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new"
  });
  const pr = event({
    id: prId,
    kind: KINDS.PR,
    pubkey: BOB,
    created_at: 1500,
    tags: [["a", BOB_COORD], ["subject", "Feature PR"], ["c", commit("tip1")]],
    content: ""
  });
  const update = event({
    kind: KINDS.PR_UPDATE,
    pubkey: BOB,
    created_at: 1600,
    tags: [["E", prId], ["e", prId], ["c", commit("tip2")]],
    content: "Rebased"
  });
  const statusResolved = event({
    kind: KINDS.STATUS_RESOLVED,
    pubkey: ALICE,
    created_at: 1700,
    tags: [["e", issue.id, "", "root"]],
    content: ""
  });
  const statusUnauthorized = event({
    kind: KINDS.STATUS_CLOSED,
    pubkey: MOD,
    created_at: 1800,
    tags: [["e", issue.id, "", "root"]],
    content: ""
  });
  const coverNote = event({
    kind: KINDS.COVER_NOTE,
    pubkey: ALICE,
    created_at: 1750,
    tags: [["e", issue.id, "", "root"]],
    content: "Resolved in latest patch"
  });
  const comment = event({
    kind: KINDS.COMMENT,
    pubkey: BOB,
    created_at: 1900,
    tags: [["E", issue.id], ["e", issue.id]],
    content: "NIP-22 comment"
  });
  const legacyComment = event({
    kind: KINDS.LEGACY_REPLY,
    pubkey: MOD,
    created_at: 1950,
    tags: [["e", issue.id, "", "root"]],
    content: "Legacy reply"
  });
  const deletion = event({
    kind: KINDS.DELETION,
    pubkey: BOB,
    created_at: 2000,
    tags: [["e", issue.id]],
    content: ""
  });
  return { aliceAnnouncement, bobAnnouncement, stateEvent, issue, patch, pr, update, statusResolved, statusUnauthorized, coverNote, comment, legacyComment, deletion };
}

describe("QueryRunner", () => {
  it("bounds options, normalizes relays/authors, and caches successful outcomes", async () => {
    const fixture = repoFixture();
    const outbox = createOutboxMock([fixture.issue]);
    installRuntime(outbox);
    const { logger, errors } = makeLogger();
    const runner = new QueryRunner({ logger, cacheTtlMs: 1000, now: () => 5000 });
    const bounded = boundQueryOptions({ limit: 99999, timeoutMs: 1, authors: [ALICE.toUpperCase(), "bad"], relays: ["wss://ok.example", "http://bad.example", "ws://insecure.example", "wss://192.168.1.20/ws", "wss://ok.example"] }, { limit: 50, timeoutMs: 8000 });
    expect(bounded).toEqual({ authors: [ALICE], relays: ["wss://ok.example"], limit: 200, timeoutMs: 10 });
    expect(boundQueryOptions({ relays: ["ws://insecure.example", "wss://localhost"], limit: 10, timeoutMs: 100 }, { limit: 10, timeoutMs: 100 })).toEqual({ limit: 10, timeoutMs: 100 });
    const outcome = await runner.query([{ kinds: [KINDS.ISSUE], "#a": [BOB_COORD] }], { limit: 99999, timeoutMs: 999999, relays: ["wss://ok.example", "ws://insecure.example"] }, { limit: 50, timeoutMs: 8000 }, "test issues");
    expect(outcome.ok).toBe(true);
    expect(outcome.events).toHaveLength(1);
    expect(outbox.queryCalls[0]?.options).toMatchObject({ limit: 200, timeoutMs: 30000, relays: ["wss://ok.example"] });
    expect(outcome.cached).toBeUndefined();
    const second = await runner.query([{ kinds: [KINDS.ISSUE], "#a": [BOB_COORD] }], { limit: 99999, timeoutMs: 999999, relays: ["wss://ok.example", "ws://insecure.example"] }, { limit: 50, timeoutMs: 8000 }, "test issues");
    expect(second.cached).toBe(true);
    expect(outbox.queryCalls).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it("retries a policy-denied relay-hinted query once without relay hints", async () => {
    const fixedIssue: NostrEvent = { id: "a".repeat(64), pubkey: ALICE, created_at: 1000, kind: KINDS.ISSUE, tags: [["a", BOB_COORD]], content: "hinted" };
    const outbox = createOutboxMock([fixedIssue], {
      fail: (_filters, options) => (Array.isArray(options.relays) && options.relays.length > 0 ? "policy denied: relay hints rejected" : undefined)
    });
    installRuntime(outbox);
    const { logger, errors, warns } = makeLogger();
    const runner = new QueryRunner({ logger });
    const outcome = await runner.query([{ kinds: [KINDS.ISSUE] }], { limit: 10, timeoutMs: 1000, relays: ["wss://ok.example"] }, { limit: 10, timeoutMs: 1000 }, "relay hinted query");
    expect(outcome.ok).toBe(true);
    expect(outcome.events).toHaveLength(1);
    expect(outbox.queryCalls).toHaveLength(2);
    expect(outbox.queryCalls[0]?.options).toMatchObject({ relays: ["wss://ok.example"] });
    expect(outbox.queryCalls[1]?.options.relays).toBeUndefined();
    expect(warns.some((message) => message.includes("retrying without relay hints"))).toBe(true);
    expect(errors).toEqual([]);

    const nonPolicy = createOutboxMock([], { fail: () => "relay error" });
    installRuntime(nonPolicy);
    const failed = await new QueryRunner({ logger }).query([{ kinds: [KINDS.PATCH] }], { limit: 10, timeoutMs: 1000, relays: ["wss://ok.example"] }, { limit: 10, timeoutMs: 1000 }, "relay hinted query");
    expect(failed.ok).toBe(false);
    expect(nonPolicy.queryCalls).toHaveLength(1);
  });

  it("returns errors for failed responses, thrown calls, malformed events, and hard timeouts", async () => {
    const outbox = createOutboxMock([], { fail: (filters) => (filters.some((f) => (f as Record<string, unknown>).kinds && ((f as Record<string, unknown>).kinds as number[]).includes(KINDS.ISSUE)) ? "relay error" : undefined) });
    installRuntime(outbox);
    const { logger, errors, warns } = makeLogger();
    const runner = new QueryRunner({ logger });
    const failed = await runner.query({ kinds: [KINDS.ISSUE] }, { limit: 10, timeoutMs: 1000 }, { limit: 10, timeoutMs: 1000 }, "issues query");
    expect(failed).toMatchObject({ ok: false, incomplete: true, error: "relay error" });
    expect(errors.some((message) => message.includes("issues query query failed"))).toBe(true);

    const throwingOutbox = createOutboxMock([]);
    throwingOutbox.query = async () => { throw new Error("transport down"); };
    installRuntime(throwingOutbox);
    const thrown = await runner.query({ kinds: [KINDS.PATCH] }, { limit: 10, timeoutMs: 1000 }, { limit: 10, timeoutMs: 1000 }, "patches query");
    expect(thrown).toMatchObject({ ok: false, error: "transport down" });
    expect(errors.some((message) => message.includes("patches query query failed"))).toBe(true);

    const malformedOutbox = createOutboxMock([]);
    malformedOutbox.query = async () => ({ events: [{ event: { id: "bad" } as unknown as NostrEvent }], incomplete: false });
    installRuntime(malformedOutbox);
    const malformed = await runner.query({ kinds: [KINDS.PR] }, { limit: 10, timeoutMs: 1000 }, { limit: 10, timeoutMs: 1000 }, "prs query");
    expect(malformed).toMatchObject({ ok: true, events: [], rejected: 1 });
    expect(warns.some((message) => message.includes("malformed events"))).toBe(true);

    const partialIssue: NostrEvent = { id: "c".repeat(64), pubkey: ALICE, created_at: 1000, kind: KINDS.ISSUE, tags: [["a", BOB_COORD]], content: "partial" };
    const partialOutbox = createOutboxMock([]);
    partialOutbox.query = async () => ({ events: [{ event: partialIssue }], incomplete: true });
    installRuntime(partialOutbox);
    const partial = await new QueryRunner({ logger, hardTimeoutGraceMs: 50 }).query({ kinds: [KINDS.ISSUE] }, { limit: 10, timeoutMs: 10 }, { limit: 10, timeoutMs: 10 }, "partial query");
    expect(partial).toMatchObject({ ok: true, incomplete: true });
    expect(partial.events).toHaveLength(1);

    const hangingOutbox = createOutboxMock([], { hang: true });
    installRuntime(hangingOutbox);
    const started = Date.now();
    const timedOut = await new QueryRunner({ logger, hardTimeoutGraceMs: 50 }).query({ kinds: [KINDS.ISSUE] }, { limit: 10, timeoutMs: 10 }, { limit: 10, timeoutMs: 10 }, "slow query");
    expect(timedOut.ok).toBe(false);
    expect(timedOut.error).toContain("hard timeout");
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("repository loader", () => {
  it("loads announcements, state, items, and relationships with bounded queries", async () => {
    const fixture = repoFixture();
    const events = [
      fixture.aliceAnnouncement,
      fixture.bobAnnouncement,
      fixture.stateEvent,
      fixture.issue,
      fixture.patch,
      fixture.pr,
      fixture.update
    ];
    const outbox = createOutboxMock(events);
    installRuntime(outbox);
    const { logger } = makeLogger();
    const runner = new QueryRunner({ logger });
    const loader = createRepositoryLoader({ runner, logger, now: () => 5000 });
    const outcome = await loader.loadShell(ALICE_COORD, { maxItems: 50 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const shell = outcome.shell;
    expect(shell.group.confirmedMaintainers).toEqual([ALICE, BOB].sort());
    expect(shell.fields.name).toBe("Demo Repo");
    expect(shell.state.selected?.event.id).toBe(fixture.stateEvent.id);
    expect(shell.state.selected?.defaultBranch?.name).toBe("refs/heads/main");
    expect(shell.issues.items).toHaveLength(1);
    expect(shell.patches.items).toHaveLength(1);
    expect(shell.patches.items[0]?.isCoverLetter).toBe(false);
    expect(shell.prs.items).toHaveLength(1);
    expect(shell.prs.items[0]?.tipCommit).toBe(commit("tip2"));
    expect(shell.prs.items[0]?.updates).toHaveLength(1);
    expect(shell.relaysHints).toEqual(["wss://r1.example"]);
    expect(shell.errors).toEqual([]);
    expect(shell.repoDeleted).toBe(false);

    const seedCall = outbox.queryCalls[0]!;
    expect(seedCall.filters).toEqual([{ kinds: [KINDS.REPO], authors: [ALICE], "#d": ["repo"] }]);
    expect(seedCall.options).toMatchObject({ limit: 5, timeoutMs: 8000 });
    const discoveryCall = outbox.queryCalls[1]!;
    expect(discoveryCall.filters).toEqual([{ kinds: [KINDS.REPO], "#d": ["repo"] }]);
    expect(discoveryCall.options).toMatchObject({ limit: 50, timeoutMs: 8000, relays: ["wss://r1.example"] });
    const stateCall = outbox.queryCalls.find((call) => call.filters.some((f) => ((f as Record<string, unknown>).kinds as number[])?.includes(KINDS.REPO_STATE)))!;
    expect(stateCall.filters[0]).toMatchObject({ kinds: [KINDS.REPO_STATE], authors: [ALICE, BOB].sort(), "#d": ["repo"] });
    expect(stateCall.options).toMatchObject({ limit: 50, timeoutMs: 8000, relays: ["wss://r1.example"] });
    const itemCalls = outbox.queryCalls.filter((call) => call.filters.some((f) => Boolean((f as Record<string, unknown>)["#a"])));
    expect(itemCalls).toHaveLength(4);
    for (const call of itemCalls) {
      expect(call.options).toMatchObject({ limit: 50, timeoutMs: 8000, relays: ["wss://r1.example"] });
      const filter = call.filters[0] as Record<string, unknown>;
      expect(filter["#a"]).toEqual(shell.group.confirmedCoordinates);
    }
    for (const call of outbox.queryCalls) {
      expect(Number(call.options.limit)).toBeGreaterThanOrEqual(1);
      expect(Number(call.options.limit)).toBeLessThanOrEqual(200);
      expect(Number(call.options.timeoutMs)).toBeLessThanOrEqual(30000);
      expect(Object.keys(call.options).every((key) => ["authors", "relays", "limit", "timeoutMs"].includes(key))).toBe(true);
    }
  });

  it("isolates per-pane item errors and redirects discovery failures to warnings", async () => {
    const fixture = repoFixture();
    const events = [fixture.aliceAnnouncement, fixture.bobAnnouncement, fixture.stateEvent, fixture.issue, fixture.patch, fixture.pr, fixture.update];
    const outbox = createOutboxMock(events, {
      fail: (filters) => {
        const first = filters[0] as Record<string, unknown>;
        const kinds = Array.isArray(first?.kinds) ? (first.kinds as number[]) : [];
        if (kinds.includes(KINDS.ISSUE) && first["#a"]) return "issues backend down";
        return undefined;
      }
    });
    installRuntime(outbox);
    const { logger } = makeLogger();
    const loader = createRepositoryLoader({ runner: new QueryRunner({ logger }), logger, now: () => 5000 });
    const outcome = await loader.loadShell(ALICE_COORD, { maxItems: 50 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.shell.issues.error?.message).toContain("issues backend down");
    expect(outcome.shell.patches.items).toHaveLength(1);
    expect(outcome.shell.prs.items).toHaveLength(1);
    expect(outcome.shell.issues.items).toEqual([]);

    const discoveryFail = createOutboxMock(events, {
      fail: (filters) => {
        const first = filters[0] as Record<string, unknown>;
        if (Array.isArray(first?.kinds) && (first.kinds as number[]).includes(KINDS.REPO) && !first.authors) return "authorless unsupported";
        return undefined;
      }
    });
    installRuntime(discoveryFail);
    const loader2 = createRepositoryLoader({ runner: new QueryRunner({ logger }), logger, now: () => 5000 });
    const outcome2 = await loader2.loadShell(ALICE_COORD, { maxItems: 50 });
    expect(outcome2.ok).toBe(true);
    if (!outcome2.ok) return;
    expect(outcome2.shell.warnings.some((warning) => warning.code === "discovery-partial")).toBe(true);
    expect(outcome2.shell.group.confirmedMaintainers).toEqual([ALICE]);
    expect(outcome2.shell.state.warnings.some((warning) => warning.code === "ignored-newer-state")).toBe(false);
  });

  it("stops on deleted repositories and reports missing seeds or invalid coordinates", async () => {
    const fixture = repoFixture();
    const deletion = event({ kind: KINDS.DELETION, pubkey: ALICE, created_at: 1100, tags: [["e", fixture.aliceAnnouncement.id]], content: "" });
    const outbox = createOutboxMock([fixture.aliceAnnouncement, fixture.bobAnnouncement, deletion, fixture.stateEvent, fixture.issue]);
    installRuntime(outbox);
    const { logger } = makeLogger();
    const loader = createRepositoryLoader({ runner: new QueryRunner({ logger }), logger, now: () => 5000 });
    const outcome = await loader.loadShell(ALICE_COORD, { maxItems: 50 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.shell.repoDeleted).toBe(true);
    expect(outcome.shell.issues.items).toEqual([]);
    expect(outcome.shell.warnings.some((warning) => warning.code === "repo-deleted")).toBe(true);
    expect(outbox.queryCalls.some((call) => call.filters.some((f) => ((f as Record<string, unknown>).kinds as number[])?.includes(KINDS.REPO_STATE)))).toBe(false);

    const empty = createOutboxMock([]);
    installRuntime(empty);
    const loaderEmpty = createRepositoryLoader({ runner: new QueryRunner({ logger }), logger, now: () => 5000 });
    const missing = await loaderEmpty.loadShell(ALICE_COORD, { maxItems: 50 });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.message).toContain("was not found");
    const invalid = await loaderEmpty.loadShell("not-a-coordinate", { maxItems: 50 });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.message).toContain("Invalid repository coordinate");
  });
});

describe("repo list loader", () => {
  it("merges 10018 follows, pins, announcements, deletions, and placeholders", async () => {
    const alphaCoord = "30617:" + ALICE + ":alpha";
    const betaCoord = "30617:" + BOB + ":beta";
    const announceA = event({ kind: KINDS.REPO, pubkey: ALICE, created_at: 1000, tags: [["d", "alpha"], ["name", "Alpha"]], content: "" });
    const announceB = event({ kind: KINDS.REPO, pubkey: BOB, created_at: 1000, tags: [["d", "beta"], ["name", "Beta"]], content: "" });
    const followList = event({ kind: KINDS.GIT_REPOS, pubkey: CAROL, created_at: 900, tags: [["a", alphaCoord], ["a", betaCoord], ["e", hexId("ignored")]], content: "" });
    const deleteB = event({ kind: KINDS.DELETION, pubkey: BOB, created_at: 1100, tags: [["e", announceB.id]], content: "" });
    const pinMissing = "30617:" + ALICE + ":missing";
    const outbox = createOutboxMock([announceA, announceB, followList, deleteB]);
    installRuntime(outbox);
    const { logger } = makeLogger();
    const runner = new QueryRunner({ logger });
    const result = await loadRepoList(runner, { viewerPubkey: CAROL, pins: [pinMissing, alphaCoord] });
    expect(result.errors).toEqual([]);
    expect(result.items.map((item) => item.identifier)).toEqual(["alpha", "missing"]);
    expect(result.items[0]?.sources).toEqual(["pinned", "10018", "discovered"]);
    expect(result.items[1]?.sources).toEqual(["pinned"]);
    expect(result.items).toHaveLength(2);
    expect(result.notices.some((notice) => notice.code === "repo-deleted")).toBe(true);
    expect(result.notices.some((notice) => notice.code === "follow-list-ignored")).toBe(true);
    const followCall = outbox.queryCalls[0]!;
    expect(followCall.filters).toEqual([{ kinds: [KINDS.GIT_REPOS], authors: [CAROL] }]);
    expect(followCall.options).toMatchObject({ authors: [CAROL], limit: 1, timeoutMs: 8000 });
    const announceCall = outbox.queryCalls.find((call) => call.filters.length === 3)!;
    expect(announceCall.options).toMatchObject({ limit: 3, timeoutMs: 8000 });
    expect(announceCall.options.authors).toEqual(expect.arrayContaining([ALICE, BOB]));
    expect(announceCall.filters.some((f) => (f as Record<string, unknown>)["#d"] && ((f as Record<string, unknown>)["#d"] as string[])[0] === "missing")).toBe(true);
    const browseCall = outbox.queryCalls.find((call) => {
      const first = call.filters[0] as Record<string, unknown>;
      return call.filters.length === 1 && Array.isArray(first.kinds) && (first.kinds as number[]).includes(KINDS.REPO) && !first.authors && !first["#d"];
    });
    expect(browseCall?.filters).toEqual([{ kinds: [KINDS.REPO], limit: 100 }]);
    expect(browseCall?.options).toMatchObject({ limit: 100, timeoutMs: 8000 });
  });

  it("reports follow-list failure and searches identifiers defensively", async () => {
    const announceA = event({ kind: KINDS.REPO, pubkey: ALICE, created_at: 1000, tags: [["d", "alpha"], ["name", "Alpha"]], content: "" });
    const outbox = createOutboxMock([announceA], {
      fail: (filters) => {
        const first = filters[0] as Record<string, unknown>;
        if (Array.isArray(first?.kinds) && (first.kinds as number[]).includes(KINDS.GIT_REPOS)) return "follow list unavailable";
        return undefined;
      }
    });
    installRuntime(outbox);
    const { logger } = makeLogger();
    const runner = new QueryRunner({ logger });
    const result = await loadRepoList(runner, { viewerPubkey: CAROL, pins: [] });
    expect(result.items.map((item) => item.identifier)).toEqual(["alpha"]);
    expect(result.items[0]?.sources).toEqual(["discovered"]);
    expect(result.errors.some((error) => error.pane === "follow-list")).toBe(true);

    const searchBad = await searchReposByIdentifier(runner, "bad identifier");
    expect(searchBad.error?.message).toContain("valid repository identifier");
    const search = await searchReposByIdentifier(runner, "alpha");
    expect(search.items).toHaveLength(1);
    expect(search.items[0]?.coordinate).toBe("30617:" + ALICE + ":alpha");
    expect(search.items[0]?.sources).toEqual(["searched"]);
    const naddr = encodeNaddr({ kind: 30617, pubkey: ALICE, identifier: "alpha" });
    expect(naddr.startsWith("naddr1")).toBe(true);
  });

  it("browses authorless announcements without identity and keeps multiple repos per author", async () => {
    const first = event({ kind: KINDS.REPO, pubkey: ALICE, created_at: 1000, tags: [["d", "one"], ["name", "One"]], content: "" });
    const second = event({ kind: KINDS.REPO, pubkey: ALICE, created_at: 1000, tags: [["d", "two"], ["name", "Two"]], content: "" });
    const older = event({ kind: KINDS.REPO, pubkey: ALICE, created_at: 900, tags: [["d", "one"], ["name", "Old One"]], content: "" });
    const outbox = createOutboxMock([first, second, older]);
    installRuntime(outbox);
    const { logger } = makeLogger();
    const runner = new QueryRunner({ logger });
    const result = await loadRepoList(runner, { viewerPubkey: "", pins: [] });
    expect(result.errors).toEqual([]);
    expect(result.items.map((item) => item.identifier)).toEqual(["one", "two"]);
    expect(result.items.map((item) => item.name)).toEqual(["One", "Two"]);
    expect(result.items.every((item) => item.sources.includes("discovered"))).toBe(true);
    expect(result.items.every((item) => !item.sources.includes("10018"))).toBe(true);
    expect(outbox.queryCalls.some((call) => call.filters.some((f) => ((f as Record<string, unknown>).kinds as number[])?.includes(KINDS.GIT_REPOS)))).toBe(false);
    expect(outbox.queryCalls[0]?.filters).toEqual([{ kinds: [KINDS.REPO], limit: 100 }]);
    expect(outbox.queryCalls[0]?.options).not.toHaveProperty("authors");
  });

  it("reports browse failures and still exposes search and placeholder pins", async () => {
    const outbox = createOutboxMock([], {
      fail: (filters) => {
        const first = filters[0] as Record<string, unknown>;
        const kinds = Array.isArray(first?.kinds) ? (first.kinds as number[]) : [];
        if (kinds.includes(KINDS.REPO) && !first.authors && !first["#d"]) return "browse relay unavailable";
        return undefined;
      }
    });
    installRuntime(outbox);
    const { logger } = makeLogger();
    const runner = new QueryRunner({ logger });
    const missing = "30617:" + BOB + ":missing";
    const result = await loadRepoList(runner, { viewerPubkey: "", pins: [missing] });
    expect(result.items.map((item) => item.identifier)).toEqual(["missing"]);
    expect(result.items[0]?.sources).toEqual(["pinned"]);
    expect(result.errors.some((error) => error.operation === "repository browse query")).toBe(true);
  });
});

describe("repository activity loader", () => {
  it("loads statuses, cover notes, NIP-22 threads, legacy replies, and deletions", async () => {
    const fixture = repoFixture();
    const events = [
      fixture.aliceAnnouncement,
      fixture.bobAnnouncement,
      fixture.stateEvent,
      fixture.issue,
      fixture.patch,
      fixture.pr,
      fixture.update,
      fixture.statusResolved,
      fixture.statusUnauthorized,
      fixture.coverNote,
      fixture.comment,
      fixture.legacyComment,
      fixture.deletion
    ];
    const outbox = createOutboxMock(events);
    installRuntime(outbox);
    const { logger } = makeLogger();
    const loader = createRepositoryLoader({ runner: new QueryRunner({ logger }), logger, now: () => 5000 });
    const outcome = await loader.loadShell(ALICE_COORD, { maxItems: 50 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const activity = await loadRepoActivity(outcome.shell, new QueryRunner({ logger }), { showLegacyReplies: true });
    expect(activity.errors).toEqual([]);
    expect(activity.partial).toBe(false);
    const status = activity.statuses.get(fixture.issue.id);
    expect(status?.status).toBe("resolved");
    expect(status?.ignored).toBe(1);
    const cover = activity.covers.get(fixture.issue.id);
    expect(cover?.content).toBe("Resolved in latest patch");
    const thread = activity.threads.get(fixture.issue.id);
    expect(thread?.total).toBe(2);
    expect(thread?.all.map((node) => node.content)).toEqual(["NIP-22 comment", "Legacy reply"]);
    expect(activity.deletedItemIds.has(fixture.issue.id)).toBe(true);

    const withoutLegacy = await loadRepoActivity(outcome.shell, new QueryRunner({ logger }), { showLegacyReplies: false });
    expect(withoutLegacy.threads.get(fixture.issue.id)?.total).toBe(1);
    expect([...withoutLegacy.deletedCommentIds]).toEqual([]);
    const legacyQuery = outbox.queryCalls.find((call) => call.filters.some((f) => {
      const kinds = (f as Record<string, unknown>).kinds as number[] | undefined;
      return Array.isArray(kinds) && kinds.includes(KINDS.LEGACY_REPLY);
    }));
    expect(legacyQuery).toBeDefined();
  });

  it("reports pane errors for failed status or comment queries", async () => {
    const fixture = repoFixture();
    const events = [fixture.aliceAnnouncement, fixture.bobAnnouncement, fixture.stateEvent, fixture.issue];
    const outbox = createOutboxMock(events, {
      fail: (filters) => {
        const first = filters[0] as Record<string, unknown>;
        const kinds = Array.isArray(first?.kinds) ? (first.kinds as number[]) : [];
        if (kinds.includes(KINDS.STATUS_RESOLVED)) return "status backend down";
        if (kinds.includes(KINDS.COMMENT) && first["#E"]) return "comments down";
        return undefined;
      }
    });
    installRuntime(outbox);
    const { logger } = makeLogger();
    const loader = createRepositoryLoader({ runner: new QueryRunner({ logger }), logger, now: () => 5000 });
    const outcome = await loader.loadShell(ALICE_COORD, { maxItems: 50 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const activity = await loadRepoActivity(outcome.shell, new QueryRunner({ logger }), { showLegacyReplies: true });
    expect(activity.errors.some((error) => error.pane === "statuses")).toBe(true);
    expect(activity.errors.some((error) => error.pane === "comments")).toBe(true);
    expect(activity.partial).toBe(true);
    expect(activity.statuses.get(fixture.issue.id)?.status).toBe("unspecified");
  });
});

describe("live subscriptions", () => {
  it("opens bounded subscriptions, deduplicates events, and reports closures/errors", () => {
    const outbox = createOutboxMock([], { failSubscribe: (filters) => filters.some((f) => ((f as Record<string, unknown>).kinds as number[])?.includes(KINDS.REPO_STATE)) });
    installRuntime(outbox);
    const { logger, warns } = makeLogger();
    const received: NostrEvent[] = [];
    const closedReasons: string[] = [];
    const itemA = event({ kind: KINDS.ISSUE, pubkey: BOB, tags: [["a", BOB_COORD]], content: "a" });
    const result = startRepoLive({
      coords: [ALICE_COORD, BOB_COORD],
      identifier: "repo",
      maintainers: [ALICE, BOB],
      itemIds: [hexId("item-1")],
      announcementIds: [hexId("ann-1")],
      relays: ["wss://r1.example", "bad-relay", "ws://insecure.example"],
      limit: 77,
      onEvent: (eventObj) => received.push(eventObj),
      onClosed: (reason) => closedReasons.push(reason),
      logger
    });
    expect(result.errors.some((error) => error.pane === "live-state")).toBe(true);
    expect(result.handles).toHaveLength(2);
    expect(outbox.subscribeCalls).toHaveLength(3);
    const itemsCall = outbox.subscribeCalls[0]!;
    expect(itemsCall.filters[0]).toMatchObject({ kinds: [KINDS.ISSUE, KINDS.PATCH, KINDS.PR, KINDS.PR_UPDATE], "#a": [ALICE_COORD, BOB_COORD] });
    expect(itemsCall.options).toMatchObject({ limit: 77, timeoutMs: 8000, relays: ["wss://r1.example"] });
    const activityCall = outbox.subscribeCalls[2]!;
    expect(activityCall.filters).toHaveLength(2);
    expect(activityCall.options).toMatchObject({ limit: 200, timeoutMs: 6000, relays: ["wss://r1.example"] });

    itemsCall.handlers.event?.({ event: itemA });
    itemsCall.handlers.event?.({ event: itemA });
    itemsCall.handlers.event?.({ event: { id: "bad" } });
    expect(received.map((eventObj) => eventObj.id)).toEqual([itemA.id]);
    itemsCall.handlers.closed?.("relay dropped");
    expect(closedReasons).toEqual(["relay dropped"]);
    itemsCall.handlers.closed?.("");
    expect(closedReasons).toEqual(["relay dropped", "closed by shell"]);
    expect(warns.some((message) => message.includes("subscription closed"))).toBe(true);
    expect(warns.some((message) => message.includes("subscription failed"))).toBe(true);
    for (const call of outbox.subscribeCalls) {
      expect(Number(call.options.limit)).toBeLessThanOrEqual(200);
      expect(Number(call.options.timeoutMs)).toBeLessThanOrEqual(30000);
    }
    for (const handle of result.handles) handle.close();
    expect(outbox.subscribeCalls[0]?.closed).toBe(1);
    expect(outbox.subscribeCalls[2]?.closed).toBe(1);
  });
});

describe("profiles loader", () => {
  it("loads latest kind 0 metadata and avatars only when resource is available", async () => {
    const oldProfile = event({ kind: 0, pubkey: ALICE, created_at: 100, tags: [], content: JSON.stringify({ name: "Old" }) });
    const newProfile = event({ kind: 0, pubkey: ALICE, created_at: 200, tags: [], content: JSON.stringify({ display_name: "Alice", picture: "https://img.example/a.png" }) });
    const badProfile = event({ kind: 0, pubkey: BOB, created_at: 200, tags: [], content: "{bad json" });
    const resourceCalls: string[] = [];
    const outbox = createOutboxMock([oldProfile, newProfile, badProfile]);
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = () => "blob:avatar-a";
    URL.revokeObjectURL = () => undefined;
    try {
      installRuntime(outbox, {
        resource: {
          bytes: async (url: string) => {
            resourceCalls.push(url);
            return new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
          }
        }
      });
      const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
      const { logger, warns } = makeLogger();
      const revoked: string[] = [];
      const session = new ExplorerSession({ logger, revokeObjectUrl: (url) => revoked.push(url) });
      const runner = new QueryRunner({ logger });
      const result = await loadAuthorProfiles(runner, [ALICE, BOB, "bad"], caps, logger, session);
      expect(result.profiles.get(ALICE)).toEqual({ name: "Alice", avatarUrl: "blob:avatar-a" });
      expect(result.profiles.get(BOB)).toBeUndefined();
      expect(resourceCalls).toEqual(["https://img.example/a.png"]);
      expect(warns.some((message) => message.includes("malformed author profile"))).toBe(true);
      expect(outbox.queryCalls[0]?.filters).toEqual([{ kinds: [0], authors: [ALICE, BOB] }]);
      expect(outbox.queryCalls[0]?.options).toMatchObject({ authors: [ALICE, BOB], limit: 2, timeoutMs: 2000 });
      session.teardown();
      expect(revoked).toEqual(["blob:avatar-a"]);
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });

  it("publishes names before avatars, dedupes shared pictures, and falls back through profile names", async () => {
    const aliceProfile = event({ kind: 0, pubkey: ALICE, created_at: 200, tags: [], content: JSON.stringify({ name: "Alice", picture: "https://img.example/shared.png" }) });
    const bobProfile = event({ kind: 0, pubkey: BOB, created_at: 200, tags: [], content: JSON.stringify({ display_name: "  ", name: "Bob", nip05: "bob@example.com", picture: "https://img.example/shared.png" }) });
    const carolProfile = event({ kind: 0, pubkey: CAROL, created_at: 200, tags: [], content: JSON.stringify({ nip05: "carol@example.com" }) });
    const outbox = createOutboxMock([aliceProfile, bobProfile, carolProfile]);
    const resourceCalls: string[] = [];
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = () => "blob:shared";
    URL.revokeObjectURL = () => undefined;
    try {
      installRuntime(outbox, {
        resource: {
          bytes: async (url: string) => {
            resourceCalls.push(url);
            return new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
          }
        }
      });
      const caps = detectCapabilities((globalThis as Record<string, unknown>).window);
      const { logger } = makeLogger();
      const session = new ExplorerSession({ logger });
      const runner = new QueryRunner({ logger });
      const partials: Array<ReadonlyMap<string, { name?: string; avatarUrl?: string }>> = [];
      const result = await loadAuthorProfiles(runner, [ALICE, BOB, CAROL], caps, logger, session, {
        onPartial: (profiles) => { partials.push(profiles); }
      });
      expect(partials[0]?.get(ALICE)).toEqual({ name: "Alice" });
      expect(partials[0]?.get(ALICE)?.avatarUrl).toBeUndefined();
      expect(partials[0]?.get(BOB)).toEqual({ name: "Bob" });
      expect(partials[0]?.get(CAROL)).toEqual({ name: "carol@example.com" });
      expect(partials.length).toBeGreaterThanOrEqual(2);
      expect(partials[partials.length - 1]?.get(ALICE)).toEqual({ name: "Alice", avatarUrl: "blob:shared" });
      expect(resourceCalls).toEqual(["https://img.example/shared.png"]);
      expect(result.profiles.get(ALICE)).toEqual({ name: "Alice", avatarUrl: "blob:shared" });
      expect(result.profiles.get(BOB)).toEqual({ name: "Bob", avatarUrl: "blob:shared" });
      expect(result.profiles.get(CAROL)).toEqual({ name: "carol@example.com" });
      session.teardown();
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  });

  it("loads profile names without resource and reports query failures", async () => {
    const nameOnlyProfile = event({ kind: 0, pubkey: ALICE, content: JSON.stringify({ name: "Alice", picture: "https://img.example/a.png" }) });
    const outbox = createOutboxMock([nameOnlyProfile]);
    const capsNoResource = installRuntime(outbox);
    const { logger } = makeLogger();
    const session = new ExplorerSession({ logger });
    const runner = new QueryRunner({ logger });
    const namesOnly = await loadAuthorProfiles(runner, [ALICE], capsNoResource, logger, session);
    expect(namesOnly.profiles.get(ALICE)).toEqual({ name: "Alice" });
    expect(outbox.queryCalls).toHaveLength(1);
    const failedOutbox = createOutboxMock([], { fail: () => "profile relay down" });
    const capsWithResource = installRuntime(failedOutbox, { resource: { bytes: async () => new Blob([]) } });
    const failed = await loadAuthorProfiles(new QueryRunner({ logger }), [ALICE], capsWithResource, logger, session);
    expect(failed.profiles.size).toBe(0);
    expect(failed.error).toBe("profile relay down");
    session.teardown();
  });
});

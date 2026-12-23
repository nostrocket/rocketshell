import {
  displayRepoName,
  formatUtc,
  naddrFromCoordinate,
  relativeTime,
  shortCommit,
  shortEventId,
  shortPubkey
} from "../domain/format";
import {
  compareDiffSummaries,
  diffStatText,
  parsePatchDiff,
  type DiffSummary
} from "../domain/diff";
import { diffFileViews, type DiffDisplayRow } from "./diff-view";
import { STATUS_KIND_LABELS, type StatusKind } from "../domain/kinds";
import {
  applyListFilter,
  DEFAULT_LIST_FILTER,
  listItemCountText,
  type ExplorerConfig,
  type ExplorerTab,
  type ItemListTab,
  type ListFilterState,
  type ListSortValue,
  type StatusFilterValue
} from "../domain/selectors";
import {
  itemActivitySummary,
  prVersions,
  type ItemStatusResult,
  type IssueItem,
  type PatchItem,
  type PrItem,
  type PrVersion,
  type RepoItem,
  type ThreadComment
} from "../domain/items";
import type { RepoShell } from "../data/repository-loader";
import type { RepoActivity } from "../data/thread-loader";
import type { AuthorProfile } from "../data/profiles-loader";
import type { RuntimeCapabilities } from "../data/capabilities";
import { linkControlModel } from "../data/view-model";
import type { PaneError } from "../domain/types";
import { authorEl, authorName, avatarEl } from "./author";
import { appendChildren, button, clearNode, el, icon, safeIsoTime, type Child } from "./dom";
import { nextListIndex } from "./nav";

export interface DiffViewState {
  wrap: boolean;
  collapsed: ReadonlySet<string>;
}

export interface SectionContext {
  shell: RepoShell;
  activity?: RepoActivity;
  activityLoading: boolean;
  profiles: ReadonlyMap<string, AuthorProfile>;
  caps: RuntimeCapabilities;
  config: ExplorerConfig;
  now: () => number;
  activeTab: ExplorerTab;
  selectedItemId?: string;
  pinned: boolean;
  liveMessage?: string;
  liveErrors: PaneError[];
  detailError?: PaneError;
  diffCache: Map<string, DiffSummary>;
  diffView: DiffViewState;
  getListFilter(tab: ItemListTab): ListFilterState;
  setListFilter(tab: ItemListTab, filters: ListFilterState): void;
  scheduleDebounced(key: string, callback: () => void, ms: number): void;
  onCopy(text: string, label: string): void;
  onOpenLink(url: string, label: string): void;
  onSetTab(tab: ExplorerTab, focusTab?: boolean): void;
  onSelectItem(id: string): void;
  onBackItem(): void;
  onTogglePin(): void;
  onRetryRepo(): void;
  onRetryActivity(): void;
  onBackToRepos(): void;
  onSetDiffWrap(wrap: boolean): void;
  onSetFileCollapsed(key: string, collapsed: boolean): void;
}

const ROLE_LABELS: Record<string, string> = {
  lead: "Lead",
  "co-maintainer": "Co-maintainer",
  moderator: "Moderator",
  legacy: "Legacy",
  sole: "Sole maintainer"
};

const DEFAULT_STATUS: ItemStatusResult = {
  status: "unspecified",
  label: "Open (default)",
  history: [],
  ignored: 0
};

const AUTHORITY_HELP = "Maintainers are confirmed only through reciprocal M/m role records, or legacy/sole fallback from the repository announcement. Only confirmed maintainers may publish repository state (kind 30618). This browser reports what the announcement graph confirms and does not claim a repository is verified or official.";

function badge(text: string, className = "", title?: string): HTMLElement {
  return el("span", { class: ["badge", className].filter(Boolean).join(" "), ...(title ? { title } : {}) }, text);
}

function timeEl(timestampSec: number, now: number): HTMLElement {
  const iso = safeIsoTime(timestampSec);
  const attrs: Record<string, unknown> = { class: "time", title: formatUtc(timestampSec) };
  if (iso) attrs.datetime = iso;
  const nowSec = now > 1e12 ? Math.floor(now / 1000) : now;
  return el("time", attrs, relativeTime(timestampSec, nowSec));
}

function chipList(labels: readonly string[], className = "chips"): HTMLElement | undefined {
  if (labels.length === 0) return undefined;
  const container = el("div", { class: className, "aria-label": "Labels" });
  for (const label of labels) container.appendChild(el("span", { class: "chip", text: label }));
  return container;
}

function copyButton(text: string, label: string, ctx: SectionContext): HTMLButtonElement {
  return button([], { onClick: () => ctx.onCopy(text, label), title: `Copy ${label}` }, { icon: "copy", className: "copy-btn", ariaLabel: `Copy ${label}` });
}

function codeWithCopy(text: string, label: string, ctx: SectionContext, className = "code-row"): HTMLElement {
  return el("div", { class: className },
    el("code", { class: "wrap-code", text }),
    copyButton(text, label, ctx)
  );
}

function linkRow(url: string, label: string, ctx: SectionContext): HTMLElement {
  const model = linkControlModel(ctx.caps, url);
  if (model.mode === "button") {
    const openButton = el("button", {
      type: "button",
      class: "link-button",
      onClick: () => ctx.onOpenLink(url, label),
      title: `Open ${label}`
    },
    el("span", { class: "link-url", text: url }),
    icon("external")
    );
    openButton.setAttribute("aria-label", `Open ${label}: ${url}`);
    return el("div", { class: "code-row link-row" }, openButton, copyButton(url, label, ctx));
  }
  return codeWithCopy(url, label, ctx);
}

function cloneRow(url: string, ctx: SectionContext, label = "clone URL"): HTMLElement {
  return codeWithCopy(url, label, ctx);
}

function renderValueList(title: string, rows: Child[], emptyText = "None provided."): HTMLElement {
  const block = el("div", { class: "meta-block" }, el("h4", { text: title }));
  if (rows.length === 0) {
    block.appendChild(el("p", { class: "muted-text", text: emptyText }));
  } else {
    const list = el("div", { class: "value-list" });
    appendChildren(list, rows);
    block.appendChild(list);
  }
  return block;
}

export interface BreadcrumbCrumb {
  label: string;
  onClick?: () => void;
  current?: boolean;
  title?: string;
}

export function renderBreadcrumbTrail(crumbs: readonly BreadcrumbCrumb[]): HTMLElement {
  const nav = el("nav", { class: "breadcrumb", "aria-label": "Breadcrumb" });
  const list = el("ol", { class: "breadcrumb-list" });
  crumbs.forEach((crumb, index) => {
    if (index > 0) list.appendChild(el("li", { class: "breadcrumb-sep", "aria-hidden": "true", text: "/" }));
    const item = el("li", { class: "breadcrumb-item" });
    if (crumb.onClick && !crumb.current) {
      item.appendChild(button(crumb.label, {
        onClick: crumb.onClick,
        class: "breadcrumb-link",
        ...(crumb.title ? { title: crumb.title } : {})
      }));
    } else {
      item.appendChild(el("span", {
        class: "breadcrumb-current",
        ...(crumb.current ? { "aria-current": "page" } : {}),
        ...(crumb.title ? { title: crumb.title } : {}),
        text: crumb.label
      }));
    }
    list.appendChild(item);
  });
  nav.appendChild(list);
  return nav;
}

function skeletonLines(count: number, widths?: readonly number[]): HTMLElement {
  const box = el("div", { class: "skeleton-lines", "aria-hidden": "true" });
  for (let index = 0; index < count; index += 1) {
    const width = widths?.[index] ?? (index === 0 ? 82 : index % 2 === 0 ? 64 : 92);
    box.appendChild(el("div", { class: "skeleton-line", style: `width: ${width}%` }));
  }
  return box;
}

function skeletonCard(className = "skeleton-card", lines = 2): HTMLElement {
  return el("div", { class: `skeleton ${className}`, "aria-hidden": "true" }, skeletonLines(lines));
}

export function skeletonListItems(count = 4): HTMLLIElement[] {
  const items: HTMLLIElement[] = [];
  for (let index = 0; index < count; index += 1) {
    const item = el("li", { class: "repo-row-item skeleton-row-item", "aria-hidden": "true" });
    item.appendChild(el("div", { class: "skeleton repo-row-skeleton" },
      el("span", { class: "skeleton-circle" }),
      el("div", { class: "skeleton-lines" },
        el("div", { class: "skeleton-line", style: `width: ${60 + (index % 3) * 10}%` }),
        el("div", { class: "skeleton-line", style: `width: ${40 + (index % 2) * 18}%` })
      )
    ));
    items.push(item);
  }
  return items;
}

export function renderRepositorySkeleton(message = "Loading repository metadata…"): HTMLElement {
  const container = el("div", { class: "repo-detail repo-skeleton", "aria-busy": "true" });
  container.appendChild(el("p", { class: "sr-only", role: "status", "aria-live": "polite", text: message }));
  container.appendChild(skeletonCard("skeleton-header-card", 3));
  const grid = el("div", { class: "meta-grid meta-skeleton-grid" },
    skeletonCard("skeleton-card", 3),
    skeletonCard("skeleton-card", 3),
    skeletonCard("skeleton-card", 2)
  );
  container.appendChild(grid);
  const tabsSkeleton = el("div", { class: "skeleton-tabs", "aria-hidden": "true" });
  for (let index = 0; index < 4; index += 1) tabsSkeleton.appendChild(el("div", { class: "skeleton skeleton-tab" }));
  container.appendChild(tabsSkeleton);
  const panelSkeleton = el("div", { class: "skeleton skeleton-panel", "aria-hidden": "true" },
    skeletonLines(4, [72, 88, 58, 76]),
    skeletonCard("skeleton-row-card", 2),
    skeletonCard("skeleton-row-card", 2)
  );
  container.appendChild(panelSkeleton);
  return container;
}

function renderFailures(ctx: SectionContext): HTMLElement | undefined {
  const entries: Array<{ tone: string; text: string }> = [];
  for (const error of ctx.shell.errors) entries.push({ tone: "error", text: error.message });
  if (ctx.detailError) entries.push({ tone: "error", text: ctx.detailError.message });
  for (const error of ctx.liveErrors) entries.push({ tone: "error", text: error.message });
  if (ctx.liveMessage) entries.push({ tone: "warn", text: ctx.liveMessage });
  if (entries.length === 0) return undefined;
  const box = el("div", { class: "notice-stack", role: "alert", "aria-label": "Repository failures and notices" });
  const list = el("ul", { class: "notice-list" });
  for (const entry of entries) list.appendChild(el("li", { class: `notice notice-${entry.tone}`, text: entry.text }));
  box.appendChild(list);
  const hasError = entries.some((entry) => entry.tone === "error");
  if (hasError) {
    box.appendChild(button("Retry", { onClick: ctx.onRetryRepo, class: "retry-btn" }, { icon: "refresh", ariaLabel: "Retry repository load" }));
  }
  return box;
}

function collectDiagnostics(ctx: SectionContext): string[] {
  const entries: string[] = [];
  const shell = ctx.shell;
  for (const warning of shell.warnings) entries.push(warning.message);
  for (const announcement of shell.group.unconfirmedAnnouncements) {
    const related = shell.group.warnings.filter((warning) => warning.eventId === announcement.id || warning.pubkey === announcement.pubkey);
    const reasons = related.length > 0 ? related.map((warning) => warning.message).join(" ") : "Not confirmed by reciprocal role records.";
    entries.push(`Unconfirmed announcement from ${shortPubkey(announcement.pubkey)} (${shortEventId(announcement.id)}): ${reasons}`);
  }
  for (const warning of shell.group.warnings) entries.push(warning.message);
  if (shell.group.legacyFallback) entries.push("Some membership is inferred through legacy maintainers or sole-announcement fallback.");
  for (const ignored of shell.state.ignored) {
    const reason = ignored.reason === "non-maintainer"
      ? "ignored state from non-maintainer"
      : ignored.reason === "not-active-at-time"
        ? "ignored state: maintainer inactive at publication time"
        : ignored.reason === "wrong-identifier"
          ? "ignored state: different repository identifier"
          : "ignored state: malformed state event";
    entries.push(`${shortPubkey(ignored.event.pubkey)} · ${shortEventId(ignored.event.id)} · ${formatUtc(ignored.event.created_at)} · ${reason}${ignored.newerThanSelected ? " (newer than selected state)" : ""}`);
  }
  for (const warning of shell.state.warnings) entries.push(warning.message);
  const activity = ctx.activity;
  if (activity) {
    for (const notice of activity.notices) entries.push(notice.message);
    for (const [id, status] of activity.statuses) {
      if (status.ignored > 0) entries.push(`Item ${shortEventId(id)}: ignored ${status.ignored} unauthorized status event${status.ignored === 1 ? "" : "s"}.`);
    }
    for (const [id, cover] of activity.covers) {
      if (cover.ignored > 0) entries.push(`Item ${shortEventId(id)}: ignored ${cover.ignored} unauthorized cover note${cover.ignored === 1 ? "" : "s"}.`);
    }
  }
  return [...new Set(entries)];
}

function renderDiagnostics(ctx: SectionContext): HTMLElement | undefined {
  const entries = collectDiagnostics(ctx);
  if (entries.length === 0) return undefined;
  const details = el("details", { class: "diagnostics repo-diagnostics" });
  details.appendChild(el("summary", { text: `Diagnostics (${entries.length})` }));
  const list = el("ul", { class: "diagnostic-list" });
  for (const entry of entries) list.appendChild(el("li", { text: entry }));
  details.appendChild(list);
  details.appendChild(el("p", { class: "diagnostic-help muted-text", text: AUTHORITY_HELP }));
  return details;
}

function roleWindowsText(entry: RepoShell["group"]["maintainers"][number]): string {
  if (entry.windows.length === 0) return "No role window recorded";
  return entry.windows.map((window) => {
    const start = window.untimedStart ? "start unknown" : formatUtc(window.start);
    const end = window.end !== undefined ? formatUtc(window.end) : window.deferred ? "historical (deferred)" : "present";
    return `${start} → ${end}`;
  }).join("; ");
}

function renderMaintainersCard(ctx: SectionContext): HTMLElement {
  const group = ctx.shell.group;
  const card = el("section", { class: "card", "aria-labelledby": "maintainers-heading" });
  card.appendChild(el("h3", { id: "maintainers-heading", text: "Maintainers" }));
  const entries = [...group.maintainers, ...group.moderators];
  if (entries.length === 0) {
    card.appendChild(el("p", { class: "muted-text", text: "No confirmed maintainers were resolved for this repository." }));
  } else {
    const list = el("ul", { class: "maintainer-list" });
    for (const entry of entries) {
      const roleChips = el("div", { class: "chips" });
      for (const role of entry.roles) roleChips.appendChild(badge(ROLE_LABELS[role] ?? role, "role-chip"));
      const meta = el("div", { class: "maintainer-meta" },
        el("span", { class: `badge ${entry.activeNow ? "badge-active" : "badge-inactive"}`, text: entry.activeNow ? "Active now" : "Inactive now" }),
        el("span", { class: "muted-text secondary", text: roleWindowsText(entry) })
      );
      list.appendChild(el("li", { class: "maintainer-row" },
        avatarEl(entry.pubkey, ctx.profiles),
        el("div", { class: "maintainer-info" },
          el("div", { class: "maintainer-name-row" },
            el("span", { class: "maintainer-name", title: entry.pubkey, text: authorName(entry.pubkey, ctx.profiles) }),
            roleChips
          ),
          meta
        )
      ));
    }
    card.appendChild(list);
  }
  return card;
}

function renderStateCard(ctx: SectionContext): HTMLElement {
  const shell = ctx.shell;
  const card = el("section", { class: "card", "aria-labelledby": "state-heading" });
  card.appendChild(el("h3", { id: "state-heading", text: "State & refs" }));
  const selected = shell.state.selected;
  if (selected) {
    const branches = selected.refs.filter((ref) => ref.type === "branch").length;
    const tags = selected.refs.filter((ref) => ref.type === "tag").length;
    const dl = el("dl", { class: "kv" });
    dl.appendChild(el("dt", { text: "Publisher" }));
    dl.appendChild(el("dd", {}, authorEl(selected.publisher, ctx.profiles)));
    dl.appendChild(el("dt", { text: "Published" }));
    dl.appendChild(el("dd", {}, timeEl(selected.createdAt, ctx.now())));
    dl.appendChild(el("dt", { text: "Default branch" }));
    dl.appendChild(el("dd", {}, selected.defaultBranch ? el("code", { text: selected.defaultBranch.name }) : el("span", { class: "muted-text", text: "None" })));
    dl.appendChild(el("dt", { text: "Refs" }));
    dl.appendChild(el("dd", { text: `${branches} branch${branches === 1 ? "" : "es"} · ${tags} tag${tags === 1 ? "" : "s"}` }));
    card.appendChild(dl);
    card.appendChild(button("View refs", { onClick: () => ctx.onSetTab("refs", true), class: "small-btn" }, { ariaLabel: "View repository refs" }));
  } else {
    card.appendChild(el("p", { class: "warning-text", text: "No authorized repository state (kind 30618) is available from confirmed maintainers." }));
  }
  return card;
}

function renderLinksCard(ctx: SectionContext): HTMLElement {
  const fields = ctx.shell.fields;
  const card = el("section", { class: "card", "aria-labelledby": "links-heading" });
  card.appendChild(el("h3", { id: "links-heading", text: "Links & hints" }));
  card.appendChild(renderValueList("Clone URLs", fields.clone.map((url) => cloneRow(url, ctx, "clone URL")), "No clone URLs provided."));
  card.appendChild(renderValueList("Web", fields.web.map((url) => linkRow(url, "repository website", ctx)), "No web URLs provided."));
  const hasLinks = fields.clone.length > 0 || fields.web.length > 0;
  card.appendChild(el("p", {
    class: "muted-text inline-hint",
    text: hasLinks
      ? "Read-only: file and README browsing needs git transport (Gap G1); use the web or clone links above to view files."
      : "Read-only: file and README browsing needs git transport (Gap G1); no web or clone links were provided."
  }));
  const upstreamRows: Child[] = [];
  for (const upstream of fields.upstreams) {
    if (upstream.coordinate) upstreamRows.push(codeWithCopy(upstream.coordinate.raw, "upstream coordinate", ctx));
    if (upstream.gitUrl) upstreamRows.push(cloneRow(upstream.gitUrl, ctx, "upstream git URL"));
  }
  card.appendChild(renderValueList("Upstreams", upstreamRows, "No upstream targets provided."));
  card.appendChild(renderValueList("Hashtags", fields.hashtags.length > 0 ? [chipList(fields.hashtags) as HTMLElement] : [], "No hashtags."));
  card.appendChild(renderValueList("Relay hints", fields.relays.map((relay) => codeWithCopy(relay, "relay hint", ctx)), "No relay hints provided."));
  card.appendChild(renderValueList("Blossom hints", fields.blossoms.map((url) => linkRow(url, "Blossom server", ctx)), "No Blossom hints provided."));
  return card;
}

function renderStatusStrip(ctx: SectionContext): HTMLElement {
  const shell = ctx.shell;
  const strip = el("div", { class: "status-strip", role: "group", "aria-label": "Repository status summary" });
  const maintainerCount = shell.group.confirmedMaintainers.length;
  strip.appendChild(el("span", { class: "status-chip", text: `${maintainerCount} confirmed maintainer${maintainerCount === 1 ? "" : "s"}` }));
  const selectedState = shell.state.selected;
  if (selectedState) {
    strip.appendChild(el("span", { class: "status-chip", title: `State published by ${selectedState.publisher}` },
      "State by ",
      authorEl(selectedState.publisher, ctx.profiles),
      " · ",
      timeEl(selectedState.createdAt, ctx.now())
    ));
  } else {
    strip.appendChild(el("span", { class: "status-chip status-chip-warn", text: "No authorized state" }));
  }
  strip.appendChild(el("span", { class: "status-chip", text: `${shell.issues.total} issue${shell.issues.total === 1 ? "" : "s"}` }));
  strip.appendChild(el("span", { class: "status-chip", text: `${shell.prs.total} pull request${shell.prs.total === 1 ? "" : "s"}` }));
  if (shell.patches.total > 0) {
    strip.appendChild(el("span", { class: "status-chip", text: `${shell.patches.total} patch${shell.patches.total === 1 ? "" : "es"}` }));
  }
  return strip;
}

function renderHeaderCard(ctx: SectionContext): HTMLElement {
  const shell = ctx.shell;
  const card = el("section", { class: "repo-header-card", "aria-labelledby": "repo-title" });
  const titleRow = el("div", { class: "repo-title-row" });
  const titleBlock = el("div", { class: "repo-title-block" },
    el("h2", { id: "repo-title", class: "repo-title", text: displayRepoName(shell.fields.name, shell.identifier) }),
    el("div", { class: "repo-badges" },
      shell.fields.isPrivate ? badge("Private", "badge-private") : badge("Public", "badge-public"),
      shell.fields.hasBuzzChannel ? badge("Buzz channel", "badge-buzz") : null,
      shell.repoDeleted ? badge("Deleted by author", "badge-danger") : null,
      ctx.pinned ? badge("Pinned", "badge-pinned") : null
    )
  );
  titleRow.appendChild(titleBlock);
  titleRow.appendChild(button(ctx.pinned ? "Unpin" : "Pin", {
    onClick: ctx.onTogglePin,
    "aria-pressed": ctx.pinned ? "true" : "false",
    class: "pin-button"
  }, { icon: "pin", ariaLabel: ctx.pinned ? "Unpin repository" : "Pin repository" }));
  card.appendChild(titleRow);
  card.appendChild(renderStatusStrip(ctx));
  card.appendChild(el("div", { class: "repo-publisher-line" },
    authorEl(shell.seedAnnouncement.pubkey.toLowerCase(), ctx.profiles),
    el("span", { class: "muted-text", text: " published " }),
    timeEl(shell.seedAnnouncement.created_at, ctx.now())
  ));
  card.appendChild(el("div", { class: "coordinate-row" },
    el("span", { class: "eyebrow", text: "Repository coordinate" }),
    codeWithCopy(shell.coordinate, "repository coordinate", ctx)
  ));
  const naddr = naddrFromCoordinate(shell.coordinate);
  if (naddr) {
    card.appendChild(el("div", { class: "coordinate-row naddr-row" },
      el("span", { class: "eyebrow", text: "naddr" }),
      codeWithCopy(naddr, "repository naddr", ctx)
    ));
  }
  const description = shell.fields.description.trim();
  card.appendChild(el("p", { class: "repo-description secondary-prose", text: description || "No description provided." }));
  return card;
}

const TAB_DEFS: Array<{ id: ExplorerTab; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "refs", label: "Refs" },
  { id: "issues", label: "Issues" },
  { id: "patches", label: "Patches" },
  { id: "pull-requests", label: "Pull requests" }
];

function tabCount(tab: ExplorerTab, shell: RepoShell): number | undefined {
  if (tab === "refs") return shell.state.selected?.refs.length;
  if (tab === "issues") return shell.issues.total;
  if (tab === "patches") return shell.patches.total;
  if (tab === "pull-requests") return shell.prs.total;
  return undefined;
}

function renderTabs(ctx: SectionContext): HTMLElement {
  const tablist = el("div", { class: "tabs", role: "tablist", "aria-label": "Repository sections" });
  TAB_DEFS.forEach((tab, index) => {
    const active = tab.id === ctx.activeTab;
    const count = tabCount(tab.id, ctx.shell);
    const tabButton = el("button", {
      type: "button",
      role: "tab",
      id: `tab-${tab.id}`,
      class: `tab${active ? " active" : ""}`,
      "aria-selected": active ? "true" : "false",
      "aria-controls": `panel-${tab.id}`,
      tabindex: active ? "0" : "-1",
      onClick: () => ctx.onSetTab(tab.id, true),
      onKeydown: (rawEvent: Event) => {
        const event = rawEvent as KeyboardEvent;
        let nextIndex: number | undefined;
        if (event.key === "ArrowRight") nextIndex = (index + 1) % TAB_DEFS.length;
        else if (event.key === "ArrowLeft") nextIndex = (index - 1 + TAB_DEFS.length) % TAB_DEFS.length;
        else if (event.key === "Home") nextIndex = 0;
        else if (event.key === "End") nextIndex = TAB_DEFS.length - 1;
        if (nextIndex === undefined) return;
        event.preventDefault();
        ctx.onSetTab(TAB_DEFS[nextIndex]!.id, true);
      }
    },
    el("span", { class: "tab-label", text: tab.label }),
    count !== undefined ? el("span", { class: "tab-count", text: String(count) }) : null
    );
    tablist.appendChild(tabButton);
  });
  return el("div", { class: "tabs-wrap" }, tablist);
}

function renderStatusBadge(status: ItemStatusResult): HTMLElement {
  const symbol = status.status === "resolved" ? "✓" : status.status === "closed" ? "✕" : status.status === "draft" ? "✎" : status.status === "open" ? "○" : "◌";
  return el("span", { class: `badge status-badge status-${status.status}`, title: status.label, text: `${symbol} ${status.label}` });
}

function statusForItem(item: RepoItem, activity: RepoActivity | undefined): ItemStatusResult {
  return activity?.statuses.get(item.id) ?? DEFAULT_STATUS;
}

function renderPaneError(error: PaneError | undefined, retryLabel: string, onRetry: () => void): HTMLElement | undefined {
  if (!error) return undefined;
  return el("div", { class: "pane-error", role: "alert" },
    el("p", { text: error.message }),
    button(retryLabel, { onClick: onRetry, class: "retry-btn" }, { icon: "refresh", ariaLabel: retryLabel })
  );
}

function activityErrorsFor(ctx: SectionContext, panes: readonly string[]): HTMLElement | undefined {
  const errors = (ctx.activity?.errors ?? []).filter((error) => panes.includes(error.pane));
  if (errors.length === 0) return undefined;
  return el("div", { class: "pane-error", role: "alert" },
    ...errors.map((error) => el("p", { text: error.message })),
    button("Retry activity", { onClick: ctx.onRetryActivity, class: "retry-btn" }, { icon: "refresh", ariaLabel: "Retry activity load" })
  );
}

function renderRefsPanel(ctx: SectionContext): HTMLElement {
  const shell = ctx.shell;
  const panel = el("div", { class: "refs-panel" });
  const selected = shell.state.selected;
  if (!selected) {
    panel.appendChild(el("div", { class: "empty-state compact" },
      el("p", { text: "No repository state (kind 30618) is available from confirmed maintainers." })
    ));
    panel.appendChild(button("Retry", { onClick: ctx.onRetryRepo, class: "small-btn" }, { icon: "refresh", ariaLabel: "Retry repository load" }));
    return panel;
  }
  const branches = selected.refs.filter((ref) => ref.type === "branch");
  const tags = selected.refs.filter((ref) => ref.type === "tag");
  panel.appendChild(el("div", { class: "refs-summary" },
    el("p", {},
      "Published by ",
      authorEl(selected.publisher, ctx.profiles),
      " at ",
      timeEl(selected.createdAt, ctx.now())
    ),
    el("p", { class: "muted-text", text: `${branches.length} branch${branches.length === 1 ? "" : "es"} · ${tags.length} tag${tags.length === 1 ? "" : "s"}` })
  ));
  if (selected.defaultBranch) {
    panel.appendChild(el("p", { class: "muted-text" },
      "Default branch: ",
      el("code", { text: selected.defaultBranch.name })
    ));
  }
  if (shell.state.refChanges.length > 0) {
    const changes = el("ul", { class: "change-list" });
    for (const change of shell.state.refChanges) {
      changes.appendChild(el("li", { class: "change-row" },
        badge(change.status, `change-${change.status}`),
        el("code", { text: change.name }),
        change.from ? ` ${shortCommit(change.from)} → ` : " → ",
        change.to ? el("code", { text: shortCommit(change.to) }) : ""
      ));
    }
    panel.appendChild(el("div", { class: "ref-changes" }, el("h4", { text: "Changes from previous state" }), changes));
  }
  const renderRefList = (title: string, refs: typeof selected.refs): HTMLElement | undefined => {
    if (refs.length === 0) return undefined;
    const block = el("section", { class: "ref-section" }, el("h4", { text: title }));
    const list = el("ul", { class: "ref-list" });
    for (const ref of refs) {
      const row = el("li", { class: "ref-row" });
      const isDefault = selected.defaultBranch?.name === ref.name;
      row.appendChild(el("div", { class: "ref-name-row" },
        el("code", { class: "ref-name", text: ref.name }),
        isDefault ? badge("Default", "badge-default") : null,
        ref.peeled ? badge("Peeled tag", "badge-tag") : null
      ));
      row.appendChild(el("div", { class: "ref-commit-row" },
        el("span", { class: "muted-text", text: "Commit " }),
        el("code", { title: ref.commit, text: shortCommit(ref.commit, 12) }),
        el("code", { class: "secondary", title: ref.commit, text: ref.commit }),
        copyButton(ref.commit, "commit hash", ctx)
      ));
      if (ref.peeled) {
        row.appendChild(el("div", { class: "ref-commit-row" },
          el("span", { class: "muted-text", text: "Peeled " }),
          el("code", { title: ref.peeled, text: ref.peeled })
        ));
      }
      if (ref.parents.length > 0) {
        row.appendChild(el("div", { class: "ref-parents secondary" },
          el("span", { class: "muted-text", text: "Parent hints: " }),
          ...ref.parents.map((parent, index) => [index > 0 ? ", " : "", el("code", { title: parent, text: shortCommit(parent) })]).flat() as Array<string | HTMLElement>
        ));
      }
      row.appendChild(el("div", { class: "ref-footer muted-text" },
        "Published by ",
        authorEl(selected.publisher, ctx.profiles),
        " at ",
        timeEl(selected.createdAt, ctx.now())
      ));
      list.appendChild(row);
    }
    block.appendChild(list);
    return block;
  };
  const branchBlock = renderRefList("Branches (refs/heads/*)", branches);
  if (branchBlock) panel.appendChild(branchBlock);
  const tagBlock = renderRefList("Tags (refs/tags/*)", tags);
  if (tagBlock) panel.appendChild(tagBlock);
  if (branches.length === 0 && tags.length === 0) panel.appendChild(el("p", { class: "muted-text", text: "The winning state contains no branch or tag refs." }));
  return panel;
}

function itemLabelsEl(item: { labels: string[] }): HTMLElement {
  return chipList(item.labels, "chips item-labels") ?? el("div", { class: "chips item-labels" });
}

function renderThreadNodes(nodes: readonly ThreadComment[], ctx: SectionContext): HTMLElement {
  const list = el("ul", { class: "comment-list", role: "list" });
  for (const node of nodes) {
    const header = el("div", { class: "comment-head" },
      authorEl(node.author, ctx.profiles),
      timeEl(node.createdAt, ctx.now()),
      node.legacy ? badge("Legacy reply", "badge-legacy") : null,
      node.deleted ? badge("Deleted", "badge-danger") : null
    );
    const body = node.deleted
      ? el("p", { class: "deleted-comment", text: "Comment deleted by its author." })
      : el("p", { class: "comment-body", text: node.content || "(empty comment)" });
    const li = el("li", { class: "comment", "data-comment-id": node.id }, el("div", { class: "comment-card" }, header, body));
    if (node.children.length > 0) li.appendChild(renderThreadNodes(node.children, ctx));
    list.appendChild(li);
  }
  return list;
}

function renderStatusSection(item: RepoItem, ctx: SectionContext): HTMLElement {
  const status = statusForItem(item, ctx.activity);
  const section = el("section", { class: "item-section" });
  section.appendChild(el("h4", { text: "Status" }));
  if (!ctx.activity) {
    section.setAttribute("aria-busy", "true");
    section.appendChild(el("p", { class: "sr-only", role: "status", "aria-live": "polite", text: "Loading status events…" }));
    section.appendChild(skeletonCard("skeleton-inline-card", 1));
    return section;
  }
  const statusLine = el("div", { class: "status-line" }, renderStatusBadge(status));
  section.appendChild(statusLine);
  const errors = activityErrorsFor(ctx, ["statuses"]);
  if (errors) section.appendChild(errors);
  if (!status.kind) {
    section.appendChild(el("p", { class: "muted-text", text: "No authorized status events; showing the default Open status." }));
  }
  if (status.history.length > 0) {
    const list = el("ol", { class: "status-history" });
    for (const event of status.history) {
      const kind = event.kind as StatusKind;
      list.appendChild(el("li", {},
        el("span", { class: "status-history-label", text: STATUS_KIND_LABELS[kind] ?? "Status" }),
        " · ",
        authorEl(event.pubkey.toLowerCase(), ctx.profiles),
        " · ",
        timeEl(event.created_at, ctx.now())
      ));
    }
    section.appendChild(list);
  }
  return section;
}

function renderCommentsSection(itemId: string, ctx: SectionContext): HTMLElement {
  const section = el("section", { class: "item-section comments-section" });
  const thread = ctx.activity?.threads.get(itemId);
  section.appendChild(el("h4", { text: `Comments (${thread?.total ?? 0})` }));
  if (ctx.activityLoading && !ctx.activity) {
    section.setAttribute("aria-busy", "true");
    section.appendChild(el("p", { class: "sr-only", role: "status", "aria-live": "polite", text: "Loading comments…" }));
    section.appendChild(skeletonCard("skeleton-comment-card", 2));
    section.appendChild(skeletonCard("skeleton-comment-card", 2));
    return section;
  }
  const errors = activityErrorsFor(ctx, ["comments"]);
  if (errors) section.appendChild(errors);
  if (thread) {
    if (thread.total === 0) section.appendChild(el("p", { class: "muted-text", text: "No comments yet." }));
    else section.appendChild(renderThreadNodes(thread.roots, ctx));
  } else if (!errors) {
    section.appendChild(el("p", { class: "muted-text", text: "No comments loaded." }));
  }
  return section;
}

function renderCoverNote(itemId: string, ctx: SectionContext): HTMLElement | undefined {
  const cover = ctx.activity?.covers.get(itemId);
  const errors = activityErrorsFor(ctx, ["covers"]);
  if (!cover?.note && !errors) return undefined;
  const section = el("section", { class: "item-section cover-note" });
  if (cover?.note) {
    section.appendChild(el("h4", { text: "Cover note" }));
    section.appendChild(el("div", { class: "cover-meta" },
      authorEl(cover.author ?? cover.note.pubkey.toLowerCase(), ctx.profiles),
      timeEl(cover.createdAt ?? cover.note.created_at, ctx.now())
    ));
    section.appendChild(el("p", { class: "cover-body", text: cover.content ?? "" }));
  }
  if (errors) section.appendChild(errors);
  return section;
}

function itemIdRow(item: RepoItem, ctx: SectionContext): HTMLElement {
  return el("div", { class: "item-id-row" },
    el("span", { class: "muted-text", text: "Event ID " }),
    el("code", { title: item.id, text: shortEventId(item.id) }),
    copyButton(item.id, "event ID", ctx)
  );
}

function renderActivityLoadingNote(): HTMLElement {
  return el("p", { class: "sr-only", role: "status", "aria-live": "polite", text: "Loading statuses, cover notes, and comments…" });
}

function renderIssueDetail(issue: IssueItem, ctx: SectionContext): HTMLElement {
  const deleted = ctx.activity?.deletedItemIds.has(issue.id) ?? false;
  const status = statusForItem(issue, ctx.activity);
  const container = el("article", { class: "item-detail", "aria-labelledby": "item-title" });
  container.appendChild(el("h3", { id: "item-title", class: "item-title", text: issue.subject || "Untitled issue" }));
  container.appendChild(el("div", { class: "item-meta" },
    authorEl(issue.pubkey, ctx.profiles),
    timeEl(issue.createdAt, ctx.now()),
    renderStatusBadge(status),
    deleted ? badge("Deleted by author", "badge-danger") : null
  ));
  container.appendChild(itemIdRow(issue, ctx));
  const labels = itemLabelsEl(issue);
  if (issue.labels.length > 0) container.appendChild(labels);
  if (ctx.activityLoading && !ctx.activity) container.appendChild(renderActivityLoadingNote());
  if (deleted) {
    container.appendChild(el("p", { class: "deleted-placeholder", text: "This issue was deleted by its author." }));
    return container;
  }
  const errors = activityErrorsFor(ctx, ["statuses", "covers", "comments", "deletions"]);
  if (errors) container.appendChild(errors);
  const cover = renderCoverNote(issue.id, ctx);
  if (cover) container.appendChild(cover);
  const description = el("section", { class: "item-section" },
    el("h4", { text: "Description" }),
    el("p", { class: "item-description", text: issue.content.trim() || "No description provided." })
  );
  container.appendChild(description);
  container.appendChild(renderStatusSection(issue, ctx));
  container.appendChild(renderCommentsSection(issue.id, ctx));
  return container;
}

function getDiffSummaryFor(key: string, source: string, ctx: SectionContext): DiffSummary {
  const existing = ctx.diffCache.get(key);
  if (existing) return existing;
  const summary = parsePatchDiff(source);
  ctx.diffCache.set(key, summary);
  return summary;
}

function getDiffSummary(patch: PatchItem, ctx: SectionContext): DiffSummary {
  return getDiffSummaryFor(patch.id, patch.diffText ?? patch.content ?? "", ctx);
}

function renderDiffLine(display: DiffDisplayRow): HTMLElement {
  const { row, segments } = display;
  const line = el("span", { class: `diff-line diff-${row.kind}` },
    el("span", { class: "diff-gutter diff-old", "aria-hidden": "true", text: row.oldLine !== undefined ? String(row.oldLine) : "" }),
    el("span", { class: "diff-gutter diff-new", "aria-hidden": "true", text: row.newLine !== undefined ? String(row.newLine) : "" }),
    el("span", { class: "diff-sign", "aria-hidden": "true", text: row.kind === "add" ? "+" : row.kind === "del" ? "-" : row.kind === "context" ? " " : "" })
  );
  const text = el("span", { class: "diff-text" });
  if (segments && segments.length > 0) {
    for (const segment of segments) {
      if (segment.changed) text.appendChild(el("mark", { class: "diff-word", text: segment.text }));
      else text.appendChild(document.createTextNode(segment.text));
    }
  } else {
    text.textContent = row.text;
  }
  line.appendChild(text);
  return line;
}

interface DiffViewerOptions {
  idPrefix: string;
  copyText?: string;
  copyLabel?: string;
}

function renderDiffViewer(summary: DiffSummary, ctx: SectionContext, options: DiffViewerOptions): HTMLElement {
  const viewer = el("div", { class: `diff-viewer${ctx.diffView.wrap ? " diff-wrap" : ""}` });
  const fileViews = diffFileViews(summary);
  const fileElements: HTMLDetailsElement[] = [];
  const fileKeys: string[] = [];
  let currentIndex = 0;
  let prevButton: HTMLButtonElement;
  let nextButton: HTMLButtonElement;
  let jumpSelect: HTMLSelectElement;

  const goToFile = (index: number): void => {
    if (fileElements.length === 0) return;
    const clamped = Math.max(0, Math.min(fileElements.length - 1, index));
    currentIndex = clamped;
    const target = fileElements[clamped]!;
    if (!target.open) {
      target.open = true;
      ctx.onSetFileCollapsed(fileKeys[clamped]!, false);
    }
    jumpSelect.value = String(clamped);
    prevButton.disabled = clamped <= 0;
    nextButton.disabled = clamped >= fileElements.length - 1;
    try {
      target.scrollIntoView({ block: "start" });
    } catch (error) {
      console.warn("[nip34-explorer] scrollIntoView failed for diff file", { error });
    }
  };

  const toolbar = el("div", { class: "diff-toolbar", role: "toolbar", "aria-label": "Diff controls" });
  if (options.copyText && options.copyText.trim()) {
    toolbar.appendChild(button("Copy patch", {
      onClick: () => ctx.onCopy(options.copyText!, options.copyLabel ?? "patch"),
      class: "small-btn"
    }, { icon: "copy", ariaLabel: `Copy ${options.copyLabel ?? "patch"}` }));
  }
  const wrapButton = button("Wrap", {
    class: "small-btn diff-wrap-toggle",
    "aria-pressed": ctx.diffView.wrap ? "true" : "false",
    onClick: () => {
      const next = !viewer.classList.contains("diff-wrap");
      viewer.classList.toggle("diff-wrap", next);
      wrapButton.setAttribute("aria-pressed", next ? "true" : "false");
      ctx.onSetDiffWrap(next);
    }
  }, { ariaLabel: "Toggle line wrapping" });
  toolbar.appendChild(wrapButton);

  prevButton = button("Prev file", { class: "small-btn", onClick: () => goToFile(currentIndex - 1) }, { icon: "back", ariaLabel: "Previous file" });
  nextButton = button("Next file", { class: "small-btn", onClick: () => goToFile(currentIndex + 1) }, { ariaLabel: "Next file" });
  toolbar.appendChild(prevButton);
  toolbar.appendChild(nextButton);

  jumpSelect = el("select", { class: "diff-jump", "aria-label": "Jump to file" });
  jumpSelect.appendChild(el("option", { value: "", text: "Jump to file…" }));
  fileViews.forEach((file) => {
    jumpSelect.appendChild(el("option", { value: String(file.index), text: `${file.index + 1}. ${file.displayName}` }));
  });
  jumpSelect.disabled = fileViews.length === 0;
  jumpSelect.addEventListener("change", () => {
    if (jumpSelect.value === "") return;
    const parsed = Number(jumpSelect.value);
    if (Number.isInteger(parsed)) goToFile(parsed);
  });
  toolbar.appendChild(jumpSelect);

  if (fileViews.length > 1) {
    toolbar.appendChild(button("Expand all", {
      class: "small-btn",
      onClick: () => {
        fileElements.forEach((details, index) => {
          if (!details.open) details.open = true;
          ctx.onSetFileCollapsed(fileKeys[index]!, false);
        });
      }
    }, { ariaLabel: "Expand all files" }));
    toolbar.appendChild(button("Collapse all", {
      class: "small-btn",
      onClick: () => {
        fileElements.forEach((details, index) => {
          if (details.open) details.open = false;
          ctx.onSetFileCollapsed(fileKeys[index]!, true);
        });
      }
    }, { ariaLabel: "Collapse all files" }));
  }

  const stats = el("p", { class: "diff-stats muted-text", text: diffStatText(summary) });
  viewer.appendChild(stats);
  if (summary.warnings.length > 0) {
    const warnings = el("ul", { class: "diff-warnings" });
    for (const warning of summary.warnings) warnings.appendChild(el("li", { text: warning }));
    viewer.appendChild(warnings);
  }
  viewer.appendChild(toolbar);

  const filesContainer = el("div", { class: "diff-files" });
  fileViews.forEach((file) => {
    const key = `${options.idPrefix}:${file.index}:${file.displayName}`;
    fileKeys.push(key);
    const collapsed = ctx.diffView.collapsed.has(key);
    const details = el("details", {
      class: "diff-file",
      "data-diff-file": String(file.index),
      ...(collapsed ? {} : { open: true })
    });
    details.addEventListener("toggle", () => {
      ctx.onSetFileCollapsed(key, !details.open);
    });
    const fileSummary = el("summary", { class: "diff-file-summary" },
      el("code", { class: "diff-file-name", text: file.displayName }),
      badge(file.statusLabel, `diff-status diff-status-${file.status}`),
      badge(`+${file.additions}`, "diff-add-count"),
      badge(`-${file.deletions}`, "diff-del-count"),
      file.binary ? badge("Binary", "diff-binary") : null,
      file.truncated ? badge("Truncated", "diff-truncated") : null
    );
    details.appendChild(fileSummary);
    const body = el("div", { class: "diff-file-body" });
    if (file.binary) body.appendChild(el("p", { class: "muted-text", text: "Binary file diff is not displayed." }));
    for (const hunk of file.hunks) {
      const hunkBlock = el("div", { class: "diff-hunk" });
      hunkBlock.appendChild(el("code", { class: "diff-hunk-header", text: hunk.header }));
      const pre = el("pre", { class: "diff-lines", tabindex: "0", "aria-label": `Unified diff for ${file.displayName}` });
      for (const display of hunk.rows) pre.appendChild(renderDiffLine(display));
      hunkBlock.appendChild(pre);
      if (hunk.truncated) hunkBlock.appendChild(el("p", { class: "muted-text", text: "Hunk truncated at the parser limit." }));
      body.appendChild(hunkBlock);
    }
    if (file.hunks.length === 0 && !file.binary) body.appendChild(el("p", { class: "muted-text", text: "No hunks were parsed for this file." }));
    details.appendChild(body);
    fileElements.push(details);
    filesContainer.appendChild(details);
  });
  viewer.appendChild(filesContainer);

  if (fileViews.length === 0) {
    viewer.appendChild(el("p", { class: "muted-text", text: "No unified diff sections were found in the patch content." }));
  } else {
    prevButton.disabled = true;
    nextButton.disabled = fileElements.length <= 1;
  }
  return viewer;
}

function commitRow(label: string, commit: string | undefined, ctx: SectionContext): HTMLElement | undefined {
  if (!commit) return undefined;
  return el("div", { class: "commit-row" },
    el("span", { class: "muted-text", text: label }),
    el("code", { title: commit, text: shortCommit(commit, 12) }),
    copyButton(commit, `${label} hash`, ctx)
  );
}

function renderPatchDetail(patch: PatchItem, ctx: SectionContext): HTMLElement {
  const container = el("article", { class: "item-detail", "aria-labelledby": "item-title" });
  container.appendChild(el("h3", { id: "item-title", class: "item-title", text: patch.subject || "Untitled patch" }));
  const meta = el("div", { class: "item-meta" },
    authorEl(patch.pubkey, ctx.profiles),
    timeEl(patch.createdAt, ctx.now()),
    patch.isCoverLetter ? badge("Cover letter", "badge-chain") : null,
    patch.isRoot ? badge("Root patch", "badge-chain") : null,
    patch.isRootRevision ? badge("Root revision", "badge-chain") : null,
    ...patch.chainLabels.map((label) => badge(label, "badge-chain"))
  );
  container.appendChild(meta);
  container.appendChild(itemIdRow(patch, ctx));
  if (patch.labels.length > 0) container.appendChild(itemLabelsEl(patch));
  const commits = el("div", { class: "commit-rows" });
  const commitNode = commitRow("Commit", patch.commit, ctx);
  if (commitNode) commits.appendChild(commitNode);
  const parentNode = commitRow("Parent", patch.parentCommit, ctx);
  if (parentNode) commits.appendChild(parentNode);
  if (commits.childNodes.length > 0) container.appendChild(commits);
  if (patch.bodyText.trim()) {
    container.appendChild(el("section", { class: "item-section" },
      el("h4", { text: "Description" }),
      el("p", { class: "item-description", text: patch.bodyText })
    ));
  }
  const source = patch.diffText ?? patch.content ?? "";
  const summary = getDiffSummary(patch, ctx);
  const diffSection = el("section", { class: "item-section diff-section" });
  diffSection.appendChild(el("h4", { text: "Unified diff" }));
  diffSection.appendChild(renderDiffViewer(summary, ctx, {
    idPrefix: `patch-${patch.id}`,
    ...(source.trim() ? { copyText: source, copyLabel: "patch" } : {})
  }));
  container.appendChild(diffSection);
  return container;
}

function signedDelta(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function renderPrVersionTimeline(pr: PrItem, ctx: SectionContext): HTMLElement {
  const versions = prVersions(pr);
  const updates = [...pr.updates].sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id.localeCompare(b.id)));
  const section = el("section", { class: "item-section pr-versions-section" },
    el("h4", { text: `Versions & diffs (${versions.length})` })
  );
  if (updates.length === 0) {
    section.appendChild(el("p", { class: "muted-text", text: "No PR updates (kind 1619) loaded; showing the initial revision only." }));
  }
  const summaries: Array<DiffSummary | undefined> = versions.map((version) => {
    if (!version.diffText) return undefined;
    return getDiffSummaryFor(`pr:${pr.id}:version:${version.index}`, version.diffText, ctx);
  });
  const list = el("ol", { class: "pr-updates pr-version-list" });
  versions.forEach((version, index) => {
    const update = index === 0 ? undefined : updates[index - 1];
    const summary = summaries[index];
    const item = el("li", { class: "pr-update pr-version", "data-pr-version": String(version.index) });
    item.appendChild(el("div", { class: "pr-update-head" },
      el("strong", { text: version.label }),
      authorEl(update?.pubkey ?? pr.pubkey, ctx.profiles),
      timeEl(version.createdAt, ctx.now()),
      el("code", { title: version.id, text: shortEventId(version.id) }),
      copyButton(version.id, "event ID", ctx)
    ));
    const updateMeta = el("div", { class: "commit-rows" });
    const updateTip = commitRow("Tip commit", version.tipCommit, ctx);
    if (updateTip) updateMeta.appendChild(updateTip);
    const updateBase = commitRow("Merge base", version.mergeBase, ctx);
    if (updateBase) updateMeta.appendChild(updateBase);
    if (updateMeta.childNodes.length > 0) item.appendChild(updateMeta);
    if (update) {
      for (const url of update.cloneUrls) item.appendChild(codeWithCopy(url, "update clone URL", ctx));
      if (update.content.trim()) item.appendChild(el("p", { class: "update-content", text: update.content }));
    }
    if (index > 0) {
      const previousSummary = summaries[index - 1];
      if (summary && previousSummary && (summary.files.length > 0 || previousSummary.files.length > 0)) {
        const comparison = compareDiffSummaries(previousSummary, summary);
        const comparisonEl = el("div", { class: "diff-comparison" },
          el("h5", { text: `Compared with ${versions[index - 1]!.label}` }),
          el("p", { class: "muted-text", text: `Δ additions ${signedDelta(comparison.additionsDelta)} · Δ deletions ${signedDelta(comparison.deletionsDelta)}` })
        );
        if (comparison.addedFiles.length > 0) comparisonEl.appendChild(el("p", { text: `Added files: ${comparison.addedFiles.join(", ")}` }));
        if (comparison.removedFiles.length > 0) comparisonEl.appendChild(el("p", { text: `Removed files: ${comparison.removedFiles.join(", ")}` }));
        if (comparison.changedFiles.length > 0) {
          comparisonEl.appendChild(el("p", {
            text: `Changed files: ${comparison.changedFiles.map((file) => `${file.file} (${signedDelta(file.additionsDelta)}/${signedDelta(file.deletionsDelta)})`).join(", ")}`
          }));
        }
        if (comparison.addedFiles.length === 0 && comparison.removedFiles.length === 0 && comparison.changedFiles.length === 0) {
          comparisonEl.appendChild(el("p", { class: "muted-text", text: "No file-level differences were detected between the parsed chunks." }));
        }
        item.appendChild(comparisonEl);
      } else if (summary && previousSummary) {
        item.appendChild(el("p", { class: "muted-text", text: "Predecessor comparison could not be derived from the parsed chunks; showing per-version diffs instead." }));
      }
    }
    if (version.diffText && summary) {
      item.appendChild(renderDiffViewer(summary, ctx, {
        idPrefix: `pr-${pr.id}-v${version.index}`,
        copyText: version.diffText,
        copyLabel: "pull request patch"
      }));
    } else {
      item.appendChild(el("p", { class: "muted-text", text: "No unified diff was provided in this revision." }));
    }
    list.appendChild(item);
  });
  section.appendChild(list);
  return section;
}

function renderPrDetail(pr: PrItem, ctx: SectionContext): HTMLElement {
  const deleted = ctx.activity?.deletedItemIds.has(pr.id) ?? false;
  const status = statusForItem(pr, ctx.activity);
  const container = el("article", { class: "item-detail", "aria-labelledby": "item-title" });
  container.appendChild(el("h3", { id: "item-title", class: "item-title", text: pr.subject || "Untitled pull request" }));
  container.appendChild(el("div", { class: "item-meta" },
    authorEl(pr.pubkey, ctx.profiles),
    timeEl(pr.createdAt, ctx.now()),
    renderStatusBadge(status),
    deleted ? badge("Deleted by author", "badge-danger") : null
  ));
  container.appendChild(itemIdRow(pr, ctx));
  if (pr.labels.length > 0) container.appendChild(itemLabelsEl(pr));
  if (ctx.activityLoading && !ctx.activity) container.appendChild(renderActivityLoadingNote());
  if (deleted) {
    container.appendChild(el("p", { class: "deleted-placeholder", text: "This pull request was deleted by its author." }));
    return container;
  }
  const errors = activityErrorsFor(ctx, ["statuses", "covers", "comments", "deletions"]);
  if (errors) container.appendChild(errors);
  const defaultBranch = ctx.shell.state.selected?.defaultBranch?.name.replace(/^refs\/heads\//, "");
  const targetBranch = pr.targetBranch ?? defaultBranch ?? "unknown";
  const info = el("section", { class: "item-section" },
    el("h4", { text: "Pull request details" })
  );
  const dl = el("dl", { class: "kv" });
  dl.appendChild(el("dt", { text: "Target branch" }));
  dl.appendChild(el("dd", {}, el("code", { text: targetBranch })));
  if (pr.branchName) {
    dl.appendChild(el("dt", { text: "Branch name" }));
    dl.appendChild(el("dd", {}, el("code", { text: pr.branchName })));
  }
  const tipRow = commitRow("Tip commit", pr.tipCommit, ctx);
  if (pr.tipCommit) {
    dl.appendChild(el("dt", { text: "Tip commit" }));
    dl.appendChild(el("dd", {}, tipRow ?? el("code", { text: pr.tipCommit })));
  }
  const baseRow = commitRow("Merge base", pr.mergeBase, ctx);
  if (pr.mergeBase) {
    dl.appendChild(el("dt", { text: "Merge base" }));
    dl.appendChild(el("dd", {}, baseRow ?? el("code", { text: pr.mergeBase })));
  }
  if (pr.rootPatchIds.length > 0) {
    dl.appendChild(el("dt", { text: "Root patches" }));
    dl.appendChild(el("dd", {}, ...pr.rootPatchIds.map((id) => el("code", { class: "wrap-code", title: id, text: shortEventId(id) }))));
  }
  info.appendChild(dl);
  if (pr.cloneUrls.length > 0) {
    info.appendChild(el("h4", { text: "Clone URLs" }));
    info.appendChild(el("p", { class: "muted-text", text: "Shown as selectable text; not fetched in this version." }));
    for (const url of pr.cloneUrls) info.appendChild(codeWithCopy(url, "pull request clone URL", ctx));
  }
  container.appendChild(info);
  const description = el("section", { class: "item-section" },
    el("h4", { text: "Description" }),
    el("p", { class: "item-description", text: pr.content.trim() || "No description provided." })
  );
  container.appendChild(description);
  container.appendChild(renderPrVersionTimeline(pr, ctx));
  container.appendChild(renderStatusSection(pr, ctx));
  container.appendChild(renderCoverNote(pr.id, ctx) ?? el("span", { hidden: true }));
  container.appendChild(renderCommentsSection(pr.id, ctx));
  return container;
}

interface ListRowMeta {
  commentCount: number;
  lastActivityAt: number;
}

interface ListPanelOptions<T extends RepoItem> {
  tab: ItemListTab;
  items: readonly T[];
  total: number;
  hasStatusFilter: boolean;
  emptyAll: string;
  emptyMatch: string;
  renderRow(item: T, meta: ListRowMeta): HTMLElement;
}

function listLabel(tab: ItemListTab): string {
  return tab === "issues" ? "issues" : tab === "patches" ? "patches" : "pull requests";
}

function listNoun(tab: ItemListTab): string {
  return tab === "issues" ? "Issue" : tab === "patches" ? "Patch" : "Pull request";
}

function fieldWrap(labelText: string, control: HTMLElement): HTMLElement {
  const id = control.id;
  const label = el("label", { class: "field", ...(id ? { htmlFor: id } : {}) }, el("span", { text: labelText }), control);
  return label;
}

function buildListPanelBody<T extends RepoItem>(ctx: SectionContext, options: ListPanelOptions<T>): HTMLElement {
  const label = listLabel(options.tab);
  const noun = listNoun(options.tab);
  let state: ListFilterState = ctx.getListFilter(options.tab);
  if (!options.hasStatusFilter && state.status !== "all") {
    state = { ...state, status: "all" };
    ctx.setListFilter(options.tab, state);
  }
  const body = el("div", { class: `triage-panel ${options.tab}-triage` });

  const queryInput = el("input", {
    id: `${options.tab}-filter-query`,
    class: "filter-input",
    type: "search",
    placeholder: `Filter ${label} by text…`,
    autocomplete: "off",
    "aria-label": `Filter ${label} by text`
  });
  queryInput.value = state.query;

  const authorMap = new Map<string, string>();
  for (const item of options.items) {
    if (!authorMap.has(item.pubkey)) authorMap.set(item.pubkey, authorName(item.pubkey, ctx.profiles));
  }
  if (state.author && !authorMap.has(state.author)) authorMap.set(state.author, shortPubkey(state.author));
  const authorSelect = el("select", { id: `${options.tab}-filter-author`, class: "filter-select", "aria-label": `Filter ${label} by author` });
  authorSelect.appendChild(el("option", { value: "", text: "All authors" }));
  for (const [pubkey, name] of [...authorMap.entries()].sort((a, b) => a[1].localeCompare(b[1], undefined, { sensitivity: "base" }))) {
    authorSelect.appendChild(el("option", { value: pubkey, text: name }));
  }
  authorSelect.value = authorMap.has(state.author) ? state.author : "";

  let statusSelect: HTMLSelectElement | undefined;
  if (options.hasStatusFilter) {
    statusSelect = el("select", { id: `${options.tab}-filter-status`, class: "filter-select", "aria-label": `Filter ${label} by status` });
    const statusOptions: Array<{ value: StatusFilterValue; label: string }> = [
      { value: "all", label: "All statuses" },
      { value: "open", label: "Open / default" },
      { value: "resolved", label: "Resolved" },
      { value: "closed", label: "Closed" },
      { value: "draft", label: "Draft" },
      { value: "unspecified", label: "Unspecified" }
    ];
    for (const option of statusOptions) statusSelect.appendChild(el("option", { value: option.value, text: option.label }));
    statusSelect.value = state.status;
  }

  const sortSelect = el("select", { id: `${options.tab}-sort`, class: "filter-select", "aria-label": `Sort ${label}` });
  const sortOptions: Array<{ value: ListSortValue; label: string }> = [
    { value: "newest", label: "Newest" },
    { value: "active", label: "Recently active" },
    { value: "comments", label: "Most commented" }
  ];
  for (const option of sortOptions) sortSelect.appendChild(el("option", { value: option.value, text: option.label }));
  sortSelect.value = state.sort;

  const labels = [...new Set(options.items.flatMap((item) => item.labels))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  if (state.label && !labels.some((candidate) => candidate.toLowerCase() === state.label.toLowerCase())) labels.push(state.label);
  const labelButtons = new Map<string, HTMLButtonElement>();
  let labelGroup: HTMLElement | undefined;
  const updateLabelButtons = (): void => {
    for (const [labelText, control] of labelButtons) {
      control.setAttribute("aria-pressed", state.label.toLowerCase() === labelText.toLowerCase() ? "true" : "false");
    }
  };
  if (labels.length > 0) {
    labelGroup = el("div", { class: "label-filter-group", role: "group", "aria-label": `Filter ${label} by label` });
    for (const labelText of labels.slice(0, 24)) {
      const chip = el("button", {
        type: "button",
        class: "chip-button label-filter-chip",
        "aria-pressed": state.label.toLowerCase() === labelText.toLowerCase() ? "true" : "false",
        title: `Filter by label ${labelText}`,
        onClick: () => {
          state = { ...state, label: state.label.toLowerCase() === labelText.toLowerCase() ? "" : labelText };
          updateLabelButtons();
          ctx.setListFilter(options.tab, state);
          rebuild();
        }
      }, labelText);
      labelButtons.set(labelText, chip);
      labelGroup.appendChild(chip);
    }
  }

  const resetButton = button("Reset filters", { class: "small-btn", onClick: () => {
    state = { ...DEFAULT_LIST_FILTER };
    queryInput.value = "";
    authorSelect.value = "";
    if (statusSelect) statusSelect.value = "all";
    sortSelect.value = "newest";
    updateLabelButtons();
    ctx.setListFilter(options.tab, state);
    rebuild();
  } }, { ariaLabel: `Reset ${label} filters` });

  const countEl = el("p", { class: "muted-text triage-count", role: "status", "aria-live": "polite" });
  const listContainer = el("div", { class: "item-list-container" });
  listContainer.addEventListener("keydown", (rawEvent) => {
    const event = rawEvent as KeyboardEvent;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const rows = Array.from(listContainer.querySelectorAll<HTMLButtonElement>(".item-row"));
    const current = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = nextListIndex(current, event.key, rows.length);
    if (next === undefined) return;
    event.preventDefault();
    rows[next]?.focus();
  });

  const rebuild = (): void => {
    const activeFilters: ListFilterState = options.hasStatusFilter ? state : { ...state, status: "all" };
    const filtered = applyListFilter(options.items, activeFilters, {
      statusFor: (item) => statusForItem(item, ctx.activity),
      commentCountFor: (item) => itemActivitySummary(item, ctx.activity).commentCount,
      lastActivityFor: (item) => itemActivitySummary(item, ctx.activity).lastActivityAt,
      authorName: (pubkey) => ctx.profiles.get(pubkey)?.name
    });
    countEl.textContent = listItemCountText(filtered.length, options.total, options.tab);
    resetButton.disabled = state.query === "" && state.author === "" && state.label === "" && state.status === "all" && state.sort === "newest";
    clearNode(listContainer);
    if (filtered.length === 0) {
      listContainer.appendChild(el("div", { class: "empty-state compact" },
        el("p", { text: options.items.length === 0 ? options.emptyAll : options.emptyMatch })
      ));
      return;
    }
    const list = el("ul", { class: "item-list", "aria-label": `${noun} list` });
    for (const item of filtered) {
      const meta = itemActivitySummary(item, ctx.activity);
      list.appendChild(el("li", {}, options.renderRow(item, meta)));
    }
    listContainer.appendChild(list);
  };

  queryInput.addEventListener("input", () => {
    state = { ...state, query: queryInput.value };
    ctx.setListFilter(options.tab, state);
    ctx.scheduleDebounced("item-filter", rebuild, 250);
  });
  authorSelect.addEventListener("change", () => {
    state = { ...state, author: authorSelect.value };
    ctx.setListFilter(options.tab, state);
    rebuild();
  });
  if (statusSelect) {
    statusSelect.addEventListener("change", () => {
      state = { ...state, status: statusSelect.value as StatusFilterValue };
      ctx.setListFilter(options.tab, state);
      rebuild();
    });
  }
  sortSelect.addEventListener("change", () => {
    state = { ...state, sort: sortSelect.value as ListSortValue };
    ctx.setListFilter(options.tab, state);
    rebuild();
  });

  const toolbar = el("div", { class: "triage-toolbar", role: "group", "aria-label": `${noun} triage filters` },
    fieldWrap("Search", queryInput),
    fieldWrap("Author", authorSelect),
    ...(statusSelect ? [fieldWrap("Status", statusSelect)] : []),
    fieldWrap("Sort", sortSelect),
    ...(labelGroup ? [labelGroup] : [])
  );
  const countRow = el("div", { class: "triage-count-row" }, countEl, resetButton);
  body.appendChild(toolbar);
  body.appendChild(countRow);
  body.appendChild(listContainer);
  rebuild();
  return body;
}

function rowMetaSpan(meta: ListRowMeta, item: RepoItem, ctx: SectionContext, extra: Child[] = []): HTMLElement {
  return el("span", { class: "item-row-meta" },
    authorEl(item.pubkey, ctx.profiles),
    timeEl(item.createdAt, ctx.now()),
    ...extra,
    el("span", { class: "item-row-activity muted-text" }, "Active ", timeEl(meta.lastActivityAt, ctx.now())),
    el("span", { class: "item-row-comments muted-text", text: `${meta.commentCount} comment${meta.commentCount === 1 ? "" : "s"}` }),
    ...item.labels.map((label) => el("span", { class: "chip", text: label }))
  );
}

function rowDescription(text: string): string | null {
  const trimmed = text.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  return trimmed.length > 220 ? `${trimmed.slice(0, 217).trimEnd()}…` : trimmed;
}

function renderIssuesPanel(ctx: SectionContext): HTMLElement {
  const shell = ctx.shell;
  const panel = el("div", { class: "issues-panel" });
  const errorNode = renderPaneError(shell.issues.error, "Retry issues", ctx.onRetryRepo);
  if (errorNode) panel.appendChild(errorNode);
  if (shell.repoDeleted) {
    panel.appendChild(el("p", { class: "muted-text", text: "Repository data is unavailable because the announcement was deleted." }));
    return panel;
  }
  const existing = ctx.selectedItemId ? shell.issues.items.find((item) => item.id === ctx.selectedItemId) : undefined;
  if (existing) {
    panel.appendChild(renderIssueDetail(existing, ctx));
    return panel;
  }
  panel.appendChild(buildListPanelBody(ctx, {
    tab: "issues",
    items: shell.issues.items,
    total: shell.issues.total,
    hasStatusFilter: true,
    emptyAll: "No issues found for this repository.",
    emptyMatch: "No issues match these filters.",
    renderRow: (issue, meta) => {
      const status = statusForItem(issue, ctx.activity);
      const deleted = ctx.activity?.deletedItemIds.has(issue.id) ?? false;
      const cover = ctx.activity?.covers.get(issue.id)?.note;
      const description = rowDescription(issue.content);
      const extra: Child[] = [];
      if (deleted) extra.push(badge("Deleted", "badge-danger"));
      if (cover) extra.push(badge("Cover note", "badge-cover"));
      return el("button", { type: "button", class: "item-row", "data-item-id": issue.id, onClick: () => ctx.onSelectItem(issue.id) },
        el("span", { class: "item-row-main" },
          el("strong", { class: "item-subject", text: issue.subject || "Untitled" }),
          renderStatusBadge(status)
        ),
        rowMetaSpan(meta, issue, ctx, extra),
        description ? el("span", { class: "item-row-desc secondary-prose", text: description }) : null
      );
    }
  }));
  return panel;
}

function renderPatchesPanel(ctx: SectionContext): HTMLElement {
  const shell = ctx.shell;
  const panel = el("div", { class: "patches-panel" });
  const errorNode = renderPaneError(shell.patches.error, "Retry patches", ctx.onRetryRepo);
  if (errorNode) panel.appendChild(errorNode);
  const existing = ctx.selectedItemId ? shell.patches.items.find((item) => item.id === ctx.selectedItemId) : undefined;
  if (existing) {
    panel.appendChild(renderPatchDetail(existing, ctx));
    return panel;
  }
  panel.appendChild(buildListPanelBody(ctx, {
    tab: "patches",
    items: shell.patches.items,
    total: shell.patches.total,
    hasStatusFilter: false,
    emptyAll: "No patches found for this repository.",
    emptyMatch: "No patches match these filters.",
    renderRow: (patch, meta) => {
      const summary = getDiffSummary(patch, ctx);
      const extra: Child[] = [];
      if (patch.isCoverLetter) extra.push(badge("Cover letter", "badge-chain"));
      for (const label of patch.chainLabels.filter((value) => value.toLowerCase() !== "cover-letter")) extra.push(badge(label, "badge-chain"));
      if (patch.commit) extra.push(el("code", { title: patch.commit, text: shortCommit(patch.commit) }));
      if (patch.parentCommit) extra.push(el("span", { class: "secondary muted-text", text: `parent ${shortCommit(patch.parentCommit)}` }));
      return el("button", { type: "button", class: "item-row", "data-item-id": patch.id, onClick: () => ctx.onSelectItem(patch.id) },
        el("span", { class: "item-row-main" },
          el("strong", { class: "item-subject", text: patch.subject || "Untitled patch" }),
          ...extra
        ),
        rowMetaSpan(meta, patch, ctx),
        el("span", { class: "item-row-meta secondary" }, el("span", { class: "muted-text", text: diffStatText(summary) }))
      );
    }
  }));
  return panel;
}

function renderPrsPanel(ctx: SectionContext): HTMLElement {
  const shell = ctx.shell;
  const panel = el("div", { class: "prs-panel" });
  const errorNode = renderPaneError(shell.prs.error, "Retry pull requests", ctx.onRetryRepo);
  if (errorNode) panel.appendChild(errorNode);
  const existing = ctx.selectedItemId ? shell.prs.items.find((item) => item.id === ctx.selectedItemId) : undefined;
  if (existing) {
    panel.appendChild(renderPrDetail(existing, ctx));
    return panel;
  }
  const defaultBranch = shell.state.selected?.defaultBranch?.name.replace(/^refs\/heads\//, "");
  panel.appendChild(buildListPanelBody(ctx, {
    tab: "pull-requests",
    items: shell.prs.items,
    total: shell.prs.total,
    hasStatusFilter: true,
    emptyAll: "No pull requests found for this repository.",
    emptyMatch: "No pull requests match these filters.",
    renderRow: (pr, meta) => {
      const status = statusForItem(pr, ctx.activity);
      const deleted = ctx.activity?.deletedItemIds.has(pr.id) ?? false;
      const target = pr.targetBranch ?? defaultBranch;
      const extra: Child[] = [];
      if (deleted) extra.push(badge("Deleted", "badge-danger"));
      if (target) extra.push(el("span", { class: "muted-text", text: `→ ${target}` }));
      if (pr.tipCommit) extra.push(el("code", { title: pr.tipCommit, text: shortCommit(pr.tipCommit) }));
      return el("button", { type: "button", class: "item-row", "data-item-id": pr.id, onClick: () => ctx.onSelectItem(pr.id) },
        el("span", { class: "item-row-main" },
          el("strong", { class: "item-subject", text: pr.subject || "Untitled pull request" }),
          renderStatusBadge(status)
        ),
        rowMetaSpan(meta, pr, ctx, extra)
      );
    }
  }));
  return panel;
}

function renderOverviewPanel(ctx: SectionContext): HTMLElement {
  const shell = ctx.shell;
  const panel = el("div", { class: "overview-panel" });
  const grid = el("div", { class: "overview-grid" });
  const summaryCard = el("section", { class: "card" }, el("h3", { text: "Repository" }));
  const dl = el("dl", { class: "kv" });
  dl.appendChild(el("dt", { text: "Identifier" }));
  dl.appendChild(el("dd", {}, el("code", { text: shell.identifier })));
  dl.appendChild(el("dt", { text: "Coordinate" }));
  dl.appendChild(el("dd", {}, el("code", { class: "wrap-code", text: shell.coordinate })));
  dl.appendChild(el("dt", { text: "Privacy" }));
  dl.appendChild(el("dd", { text: shell.fields.isPrivate ? (shell.fields.hasBuzzChannel ? "Private · Buzz channel" : "Private") : "Public" }));
  dl.appendChild(el("dt", { text: "Announcements" }));
  dl.appendChild(el("dd", { text: `${shell.group.confirmedMaintainers.length + shell.group.confirmedModerators.length} confirmed member${shell.group.confirmedMaintainers.length + shell.group.confirmedModerators.length === 1 ? "" : "s"} · ${shell.group.unconfirmedAnnouncements.length} unconfirmed` }));
  summaryCard.appendChild(dl);
  grid.appendChild(summaryCard);

  const refsCard = el("section", { class: "card" }, el("h3", { text: "Refs summary" }));
  const selectedState = shell.state.selected;
  if (selectedState) {
    const branches = selectedState.refs.filter((ref) => ref.type === "branch").length;
    const tags = selectedState.refs.filter((ref) => ref.type === "tag").length;
    refsCard.appendChild(el("dl", { class: "kv" },
      el("dt", { text: "HEAD branch" }),
      el("dd", {}, selectedState.defaultBranch ? el("code", { text: selectedState.defaultBranch.name }) : el("span", { class: "muted-text", text: "None" })),
      el("dt", { text: "Branches" }),
      el("dd", { text: String(branches) }),
      el("dt", { text: "Tags" }),
      el("dd", { text: String(tags) }),
      el("dt", { text: "Published" }),
      el("dd", {}, timeEl(selectedState.createdAt, ctx.now()))
    ));
    refsCard.appendChild(button("View refs", { onClick: () => ctx.onSetTab("refs", true), class: "small-btn" }, { ariaLabel: "View repository refs" }));
  } else {
    refsCard.appendChild(el("p", { class: "warning-text", text: "No authorized repository state available." }));
  }
  grid.appendChild(refsCard);

  const maintainersCard = el("section", { class: "card" }, el("h3", { text: "Maintainers" }));
  const members = [...shell.group.maintainers, ...shell.group.moderators];
  if (members.length === 0) {
    maintainersCard.appendChild(el("p", { class: "muted-text", text: "No confirmed maintainers." }));
  } else {
    const list = el("ul", { class: "compact-member-list" });
    for (const entry of members) {
      list.appendChild(el("li", {},
        authorEl(entry.pubkey, ctx.profiles),
        " ",
        ...entry.roles.map((role) => badge(ROLE_LABELS[role] ?? role, "role-chip"))
      ));
    }
    maintainersCard.appendChild(list);
  }
  grid.appendChild(maintainersCard);

  const activityCard = el("section", { class: "card" }, el("h3", { text: "Activity" }));
  const actDl = el("dl", { class: "kv" });
  actDl.appendChild(el("dt", { text: "Issues" }));
  actDl.appendChild(el("dd", { text: `${shell.issues.items.length} shown of ${shell.issues.total}` }));
  actDl.appendChild(el("dt", { text: "Patches" }));
  actDl.appendChild(el("dd", { text: `${shell.patches.items.length} shown of ${shell.patches.total}` }));
  actDl.appendChild(el("dt", { text: "Pull requests" }));
  actDl.appendChild(el("dd", { text: `${shell.prs.items.length} shown of ${shell.prs.total}` }));
  if (ctx.activity) {
    const allItems = [...shell.issues.items, ...shell.patches.items, ...shell.prs.items];
    let openCount = 0;
    let closedCount = 0;
    for (const item of allItems) {
      const status = statusForItem(item, ctx.activity);
      if (status.status === "open" || status.status === "unspecified") openCount += 1;
      else closedCount += 1;
    }
    let commentCount = 0;
    for (const thread of ctx.activity.threads.values()) commentCount += thread.total;
    actDl.appendChild(el("dt", { text: "Statuses" }));
    actDl.appendChild(el("dd", { text: `${openCount} open/default · ${closedCount} resolved/closed/draft` }));
    actDl.appendChild(el("dt", { text: "Comments" }));
    actDl.appendChild(el("dd", { text: String(commentCount) }));
    if (ctx.activity.errors.length > 0) {
      actDl.appendChild(el("dt", { text: "Activity errors" }));
      actDl.appendChild(el("dd", { text: `${ctx.activity.errors.length} query error${ctx.activity.errors.length === 1 ? "" : "s"}` }));
    }
  } else if (ctx.activityLoading) {
    activityCard.setAttribute("aria-busy", "true");
    activityCard.appendChild(el("p", { class: "sr-only", role: "status", "aria-live": "polite", text: "Loading activity…" }));
    activityCard.appendChild(skeletonLines(3));
  }
  activityCard.appendChild(actDl);
  grid.appendChild(activityCard);

  const linksCard = el("section", { class: "card" }, el("h3", { text: "Open links" }));
  const hasLinks = shell.fields.web.length > 0 || shell.fields.clone.length > 0;
  if (!hasLinks) {
    linksCard.appendChild(el("p", { class: "muted-text", text: "No web or clone links provided." }));
  } else {
    for (const url of shell.fields.web) linksCard.appendChild(linkRow(url, "repository website", ctx));
    for (const url of shell.fields.clone) linksCard.appendChild(cloneRow(url, ctx, "clone URL"));
  }
  linksCard.appendChild(el("p", {
    class: "muted-text inline-hint",
    text: hasLinks
      ? "Read-only: file and README browsing needs git transport (Gap G1); use the links above to view files."
      : "Read-only: file and README browsing needs git transport (Gap G1)."
  }));
  grid.appendChild(linksCard);
  panel.appendChild(grid);
  return panel;
}

function findShellItem(shell: RepoShell, itemId: string | undefined): RepoItem | undefined {
  if (!itemId) return undefined;
  return [...shell.issues.items, ...shell.patches.items, ...shell.prs.items].find((item) => item.id === itemId);
}

export function renderRepoDetail(ctx: SectionContext): HTMLElement {
  const container = el("div", { class: "repo-detail" });
  const shell = ctx.shell;
  const repoName = displayRepoName(shell.fields.name, shell.identifier);
  const selectedItem = findShellItem(shell, ctx.selectedItemId);
  const crumbs: BreadcrumbCrumb[] = [{ label: "Repositories", onClick: ctx.onBackToRepos, title: "Back to repositories" }];
  if (shell.repoDeleted) {
    crumbs.push({ label: repoName, current: true });
    container.appendChild(renderBreadcrumbTrail(crumbs));
    container.appendChild(el("section", { class: "repo-header-card" },
      el("h2", { class: "repo-title", text: repoName }),
      el("p", { class: "deleted-placeholder", text: "This repository announcement was deleted by its author. Its details are hidden." })
    ));
    const failures = renderFailures(ctx);
    if (failures) container.appendChild(failures);
    const diagnostics = renderDiagnostics(ctx);
    if (diagnostics) container.appendChild(diagnostics);
    return container;
  }
  if (selectedItem) {
    crumbs.push({ label: repoName, onClick: ctx.onBackItem, title: "Back to repository" });
    crumbs.push({ label: selectedItem.subject || "Untitled", current: true, title: selectedItem.subject || "Untitled" });
  } else {
    crumbs.push({ label: repoName, current: true });
  }
  container.appendChild(renderBreadcrumbTrail(crumbs));
  container.appendChild(renderHeaderCard(ctx));
  const failures = renderFailures(ctx);
  if (failures) container.appendChild(failures);
  const diagnostics = renderDiagnostics(ctx);
  if (diagnostics) container.appendChild(diagnostics);
  const cards = el("div", { class: "meta-grid" });
  cards.appendChild(renderMaintainersCard(ctx));
  cards.appendChild(renderStateCard(ctx));
  cards.appendChild(renderLinksCard(ctx));
  container.appendChild(cards);
  container.appendChild(renderTabs(ctx));
  let panelContent: HTMLElement;
  if (ctx.activeTab === "overview") panelContent = renderOverviewPanel(ctx);
  else if (ctx.activeTab === "refs") panelContent = renderRefsPanel(ctx);
  else if (ctx.activeTab === "issues") panelContent = renderIssuesPanel(ctx);
  else if (ctx.activeTab === "patches") panelContent = renderPatchesPanel(ctx);
  else panelContent = renderPrsPanel(ctx);
  container.appendChild(el("section", {
    class: "tab-panel",
    role: "tabpanel",
    id: `panel-${ctx.activeTab}`,
    "aria-labelledby": `tab-${ctx.activeTab}`,
    tabindex: "0"
  }, panelContent));
  return container;
}

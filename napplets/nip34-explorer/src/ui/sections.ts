import {
  formatUtc,
  relativeTime,
  shortCommit,
  shortEventId,
  shortPubkey,
  validateLinkUrl
} from "../domain/format";
import { diffStatText, parsePatchDiff, type DiffSummary } from "../domain/diff";
import { STATUS_KIND_LABELS, type StatusKind } from "../domain/kinds";
import { filterItemsByStatus, type ExplorerConfig, type ExplorerTab, type StatusFilterValue } from "../domain/selectors";
import type { ItemStatusResult, IssueItem, PatchItem, PrItem, RepoItem, ThreadComment } from "../domain/items";
import type { RepoShell } from "../data/repository-loader";
import type { RepoActivity } from "../data/thread-loader";
import type { AuthorProfile } from "../data/profiles-loader";
import type { RuntimeCapabilities } from "../data/capabilities";
import { linkControlModel } from "../data/view-model";
import type { PaneError } from "../domain/types";
import { appendChildren, button, el, icon, safeIsoTime, type Child } from "./dom";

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
  getIssueFilter(): { status: StatusFilterValue; query: string };
  setIssueFilter(status: StatusFilterValue, query: string): void;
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

function badge(text: string, className = "", title?: string): HTMLElement {
  return el("span", { class: ["badge", className].filter(Boolean).join(" "), ...(title ? { title } : {}) }, text);
}

function authorName(pubkey: string, profiles: ReadonlyMap<string, AuthorProfile>): string {
  return profiles.get(pubkey)?.name ?? shortPubkey(pubkey);
}

function avatarEl(pubkey: string, profiles: ReadonlyMap<string, AuthorProfile>): HTMLElement {
  const profile = profiles.get(pubkey);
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

function authorEl(pubkey: string, profiles: ReadonlyMap<string, AuthorProfile>): HTMLElement {
  return el("span", { class: "author", title: pubkey },
    avatarEl(pubkey, profiles),
    el("span", { class: "author-name", text: authorName(pubkey, profiles) })
  );
}

function timeEl(timestampSec: number, now: number): HTMLElement {
  const iso = safeIsoTime(timestampSec);
  const attrs: Record<string, unknown> = { class: "time", title: formatUtc(timestampSec) };
  if (iso) attrs.datetime = iso;
  return el("time", attrs, relativeTime(timestampSec, now));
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

function renderWarningsAndNotices(ctx: SectionContext): HTMLElement | undefined {
  const entries: Array<{ tone: string; text: string }> = [];
  for (const warning of ctx.shell.warnings) {
    const tone = warning.code.includes("deleted") ? "danger" : "warn";
    entries.push({ tone, text: warning.message });
  }
  for (const error of ctx.shell.errors) entries.push({ tone: "error", text: error.message });
  if (ctx.detailError) entries.push({ tone: "error", text: ctx.detailError.message });
  for (const error of ctx.liveErrors) entries.push({ tone: "error", text: error.message });
  if (ctx.liveMessage) entries.push({ tone: "warn", text: ctx.liveMessage });
  if (entries.length === 0) return undefined;
  const stack = el("div", { class: "notice-stack", role: "note", "aria-label": "Repository warnings and notices" });
  const list = el("ul", { class: "notice-list" });
  for (const entry of entries) {
    list.appendChild(el("li", { class: `notice notice-${entry.tone}`, text: entry.text }));
  }
  stack.appendChild(list);
  const hasError = entries.some((entry) => entry.tone === "error");
  if (hasError) {
    stack.appendChild(button("Retry", { onClick: ctx.onRetryRepo, class: "retry-btn" }, { icon: "refresh", ariaLabel: "Retry repository load" }));
  }
  return stack;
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
            el("code", { class: "short-key", title: entry.pubkey, text: shortPubkey(entry.pubkey) }),
            roleChips
          ),
          meta
        )
      ));
    }
    card.appendChild(list);
  }
  if (group.legacyFallback) {
    card.appendChild(el("p", { class: "muted-text", text: "Some membership is inferred through legacy maintainers or sole-announcement fallback." }));
  }
  if (group.unconfirmedAnnouncements.length > 0) {
    const details = el("details", { class: "diagnostics" });
    details.appendChild(el("summary", { text: `Unconfirmed announcements (${group.unconfirmedAnnouncements.length})` }));
    details.appendChild(el("p", { class: "muted-text", text: "These announcements did not satisfy reciprocal role confirmation and are not shown as maintainers." }));
    const list = el("ul", { class: "diagnostic-list" });
    for (const announcement of group.unconfirmedAnnouncements) {
      const related = group.warnings.filter((warning) => warning.eventId === announcement.id || warning.pubkey === announcement.pubkey);
      const reasons = related.length > 0 ? related.map((warning) => warning.message).join(" ") : "Not confirmed by reciprocal role records.";
      list.appendChild(el("li", {},
        el("code", { title: announcement.pubkey, text: shortPubkey(announcement.pubkey) }),
        " · announcement ",
        el("code", { title: announcement.id, text: shortEventId(announcement.id) }),
        " · ",
        el("span", { class: "muted-text", text: reasons })
      ));
    }
    details.appendChild(list);
    card.appendChild(details);
  }
  if (group.warnings.length > 0) {
    const details = el("details", { class: "diagnostics" });
    details.appendChild(el("summary", { text: `Authority diagnostics (${group.warnings.length})` }));
    const list = el("ul", { class: "diagnostic-list" });
    for (const warning of group.warnings) list.appendChild(el("li", { text: warning.message }));
    details.appendChild(list);
    card.appendChild(details);
  }
  const help = el("details", { class: "authority-help" });
  help.appendChild(el("summary", { text: "How authority works" }));
  help.appendChild(el("p", {
    text: "Maintainers are confirmed only through reciprocal M/m role records, or legacy/sole fallback from the repository announcement. Only confirmed maintainers may publish repository state (kind 30618). This browser reports what the announcement graph confirms and does not claim a repository is verified or official."
  }));
  card.appendChild(help);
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
  if (shell.state.ignored.length > 0) {
    const details = el("details", { class: "diagnostics" });
    details.appendChild(el("summary", { text: `Ignored state events (${shell.state.ignored.length})` }));
    const list = el("ul", { class: "diagnostic-list" });
    for (const ignored of shell.state.ignored) {
      const reason = ignored.reason === "non-maintainer"
        ? "non-maintainer"
        : ignored.reason === "not-active-at-time"
          ? "maintainer inactive at publication time"
          : ignored.reason === "wrong-identifier"
            ? "different repository identifier"
            : "malformed state event";
      list.appendChild(el("li", {},
        el("code", { title: ignored.event.pubkey, text: shortPubkey(ignored.event.pubkey) }),
        " · ",
        el("code", { title: ignored.event.id, text: shortEventId(ignored.event.id) }),
        " · ",
        timeEl(ignored.event.created_at, ctx.now()),
        " · ",
        el("span", { text: ignored.reason === "non-maintainer" ? "Ignored state from non-maintainer" : `Ignored state: ${reason}` }),
        ignored.newerThanSelected ? " (newer than selected state)" : ""
      ));
    }
    details.appendChild(list);
    card.appendChild(details);
  }
  return card;
}

function renderLinksCard(ctx: SectionContext): HTMLElement {
  const fields = ctx.shell.fields;
  const card = el("section", { class: "card", "aria-labelledby": "links-heading" });
  card.appendChild(el("h3", { id: "links-heading", text: "Links & hints" }));
  card.appendChild(renderValueList("Clone URLs", fields.clone.map((url) => cloneRow(url, ctx, "clone URL")), "No clone URLs provided."));
  card.appendChild(renderValueList("Web", fields.web.map((url) => linkRow(url, "repository website", ctx)), "No web URLs provided."));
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

function renderHeaderCard(ctx: SectionContext): HTMLElement {
  const shell = ctx.shell;
  const card = el("section", { class: "repo-header-card", "aria-labelledby": "repo-title" });
  const titleRow = el("div", { class: "repo-title-row" });
  const titleBlock = el("div", { class: "repo-title-block" },
    el("h2", { id: "repo-title", class: "repo-title", text: shell.fields.name }),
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
  card.appendChild(el("div", { class: "coordinate-row" },
    el("span", { class: "eyebrow", text: "Repository coordinate" }),
    codeWithCopy(shell.coordinate, "repository coordinate", ctx)
  ));
  const description = shell.fields.description.trim();
  card.appendChild(el("p", { class: "repo-description secondary-prose", text: description || "No description provided." }));
  if (shell.state.selected) {
    card.appendChild(el("div", { class: "state-summary-line" },
      el("span", { text: "State published by " }),
      authorEl(shell.state.selected.publisher, ctx.profiles),
      el("span", { text: " at " }),
      timeEl(shell.state.selected.createdAt, ctx.now())
    ));
  } else {
    card.appendChild(el("p", { class: "state-summary-line warning-text", text: "No authorized state published yet." }));
  }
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
  if (shell.state.ignored.length > 0) {
    const details = el("details", { class: "diagnostics", open: true });
    details.appendChild(el("summary", { text: `Ignored state events (${shell.state.ignored.length})` }));
    const list = el("ul", { class: "diagnostic-list" });
    for (const ignored of shell.state.ignored) {
      list.appendChild(el("li", {},
        el("span", { text: ignored.reason === "non-maintainer" ? "Ignored state from non-maintainer: " : `Ignored state (${ignored.reason}): ` }),
        el("code", { title: ignored.event.id, text: shortEventId(ignored.event.id) }),
        " from ",
        el("code", { title: ignored.event.pubkey, text: shortPubkey(ignored.event.pubkey) }),
        " at ",
        timeEl(ignored.event.created_at, ctx.now()),
        ignored.newerThanSelected ? " (newer than the selected state)" : ""
      ));
    }
    details.appendChild(list);
    panel.appendChild(details);
  }
  const selected = shell.state.selected;
  if (!selected) {
    panel.appendChild(el("div", { class: "empty-state compact" },
      el("p", { text: "No repository state (kind 30618) is available from confirmed maintainers." })
    ));
    if (shell.state.warnings.length > 0) {
      const list = el("ul", { class: "notice-list" });
      for (const warning of shell.state.warnings) list.appendChild(el("li", { class: "notice notice-warn", text: warning.message }));
      panel.appendChild(list);
    }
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
  const statusLine = el("div", { class: "status-line" }, renderStatusBadge(status));
  if (!ctx.activity) section.appendChild(el("p", { class: "muted-text", text: "Loading status events..." }));
  section.appendChild(statusLine);
  const errors = activityErrorsFor(ctx, ["statuses"]);
  if (errors) section.appendChild(errors);
  if (!status.kind && ctx.activity) {
    section.appendChild(el("p", { class: "muted-text", text: "No authorized status events; showing the default Open status." }));
  }
  if (status.ignored > 0) {
    section.appendChild(el("p", { class: "muted-text", text: `Ignored ${status.ignored} status event${status.ignored === 1 ? "" : "s"} from unauthorized authors or unrelated items.` }));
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
    section.appendChild(el("p", { class: "muted-text", text: "Loading comments..." }));
    return section;
  }
  const errors = activityErrorsFor(ctx, ["comments"]);
  if (errors) section.appendChild(errors);
  if (thread) {
    for (const notice of ctx.activity?.notices ?? []) {
      if (notice.pane === "comments" || notice.code === "comments-clamped" || notice.code === "thread-warning") {
        section.appendChild(el("p", { class: "muted-text", text: notice.message }));
      }
    }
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

function renderIssueDetail(issue: IssueItem, ctx: SectionContext): HTMLElement {
  const deleted = ctx.activity?.deletedItemIds.has(issue.id) ?? false;
  const status = statusForItem(issue, ctx.activity);
  const container = el("article", { class: "item-detail", "aria-labelledby": "item-title" });
  container.appendChild(button("Back to issues", { onClick: ctx.onBackItem, class: "item-back" }, { icon: "back", ariaLabel: "Back to issues list" }));
  container.appendChild(el("h3", { id: "item-title", class: "item-title", text: issue.subject || "Untitled issue" }));
  container.appendChild(el("div", { class: "item-meta" },
    authorEl(issue.pubkey, ctx.profiles),
    timeEl(issue.createdAt, ctx.now()),
    renderStatusBadge(status),
    deleted ? badge("Deleted by author", "badge-danger") : null
  ));
  const labels = itemLabelsEl(issue);
  if (issue.labels.length > 0) container.appendChild(labels);
  if (ctx.activityLoading && !ctx.activity) {
    container.appendChild(el("p", { class: "muted-text", role: "status", text: "Loading statuses, cover notes, and comments..." }));
  }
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

function getDiffSummary(patch: PatchItem, ctx: SectionContext): DiffSummary {
  const existing = ctx.diffCache.get(patch.id);
  if (existing) return existing;
  const source = patch.diffText ?? patch.content ?? "";
  const summary = parsePatchDiff(source);
  ctx.diffCache.set(patch.id, summary);
  return summary;
}

function diffSummaryText(summary: DiffSummary): string {
  if (summary.fileCount === 0 && summary.additions === 0 && summary.deletions === 0) return "No unified diff";
  return diffStatText(summary);
}

function renderDiffSummary(summary: DiffSummary, ctx: SectionContext): HTMLElement {
  const container = el("div", { class: "diff-summary" });
  if (summary.warnings.length > 0) {
    const warnings = el("ul", { class: "diff-warnings" });
    for (const warning of summary.warnings) warnings.appendChild(el("li", { text: warning }));
    container.appendChild(warnings);
  }
  for (const file of summary.files) {
    const fileBlock = el("section", { class: "diff-file" });
    const header = el("div", { class: "diff-file-header" },
      el("code", { class: "diff-file-name", text: file.displayName || "(unknown file)" }),
      badge(`+${file.additions}`, "diff-add-count"),
      badge(`-${file.deletions}`, "diff-del-count"),
      file.binary ? badge("Binary", "diff-binary") : null,
      file.truncated ? badge("Truncated", "diff-truncated") : null
    );
    fileBlock.appendChild(header);
    if (file.binary) {
      fileBlock.appendChild(el("p", { class: "muted-text", text: "Binary file diff is not displayed." }));
    }
    for (const hunk of file.hunks) {
      const hunkBlock = el("div", { class: "diff-hunk" });
      hunkBlock.appendChild(el("code", { class: "diff-hunk-header", text: hunk.header }));
      const pre = el("pre", { class: "diff-lines", tabindex: "0", "aria-label": `Unified diff for ${file.displayName || "file"}` });
      for (const line of hunk.lines) {
        const prefix = line.kind === "add" ? "+" : line.kind === "del" ? "-" : line.kind === "context" ? " " : "";
        pre.appendChild(el("span", { class: `diff-line diff-${line.kind}`, text: `${prefix}${line.text}` }));
      }
      hunkBlock.appendChild(pre);
      fileBlock.appendChild(hunkBlock);
    }
    container.appendChild(fileBlock);
  }
  if (summary.files.length === 0 && summary.warnings.length === 0) {
    container.appendChild(el("p", { class: "muted-text", text: "No unified diff sections were found in the patch content." }));
  }
  return container;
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
  container.appendChild(button("Back to patches", { onClick: ctx.onBackItem, class: "item-back" }, { icon: "back", ariaLabel: "Back to patches list" }));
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
  const summary = getDiffSummary(patch, ctx);
  const diffSection = el("section", { class: "item-section diff-section" });
  diffSection.appendChild(el("h4", { text: "Unified diff" }));
  diffSection.appendChild(el("p", { class: "muted-text", text: diffSummaryText(summary) }));
  if (summary.fileCount > 0) {
    const disclosure = el("details", { class: "diff-disclosure" });
    const initiallyOpen = summary.fileCount <= 3 && summary.storedLineCount <= 120 && summary.storedLineCount > 0;
    if (initiallyOpen) disclosure.setAttribute("open", "");
    disclosure.appendChild(el("summary", { text: `Show unified diff · ${diffStatText(summary)}` }));
    disclosure.appendChild(renderDiffSummary(summary, ctx));
    diffSection.appendChild(disclosure);
  } else {
    diffSection.appendChild(renderDiffSummary(summary, ctx));
  }
  container.appendChild(diffSection);
  return container;
}

function renderPrDetail(pr: PrItem, ctx: SectionContext): HTMLElement {
  const deleted = ctx.activity?.deletedItemIds.has(pr.id) ?? false;
  const status = statusForItem(pr, ctx.activity);
  const container = el("article", { class: "item-detail", "aria-labelledby": "item-title" });
  container.appendChild(button("Back to pull requests", { onClick: ctx.onBackItem, class: "item-back" }, { icon: "back", ariaLabel: "Back to pull requests list" }));
  container.appendChild(el("h3", { id: "item-title", class: "item-title", text: pr.subject || "Untitled pull request" }));
  container.appendChild(el("div", { class: "item-meta" },
    authorEl(pr.pubkey, ctx.profiles),
    timeEl(pr.createdAt, ctx.now()),
    renderStatusBadge(status),
    deleted ? badge("Deleted by author", "badge-danger") : null
  ));
  if (pr.labels.length > 0) container.appendChild(itemLabelsEl(pr));
  if (ctx.activityLoading && !ctx.activity) {
    container.appendChild(el("p", { class: "muted-text", role: "status", text: "Loading statuses and comments..." }));
  }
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
  const updatesSection = el("section", { class: "item-section" }, el("h4", { text: `Updates (${pr.updates.length})` }));
  if (pr.updates.length === 0) {
    updatesSection.appendChild(el("p", { class: "muted-text", text: "No PR updates (kind 1619) loaded." }));
  } else {
    const list = el("ol", { class: "pr-updates" });
    for (const update of pr.updates) {
      const item = el("li", { class: "pr-update" },
        el("div", { class: "pr-update-head" },
          authorEl(update.pubkey, ctx.profiles),
          timeEl(update.createdAt, ctx.now()),
          el("code", { title: update.id, text: shortEventId(update.id) })
        )
      );
      const updateMeta = el("div", { class: "commit-rows" });
      const updateTip = commitRow("Tip commit", update.tipCommit, ctx);
      if (updateTip) updateMeta.appendChild(updateTip);
      const updateBase = commitRow("Merge base", update.mergeBase, ctx);
      if (updateBase) updateMeta.appendChild(updateBase);
      if (updateMeta.childNodes.length > 0) item.appendChild(updateMeta);
      for (const url of update.cloneUrls) item.appendChild(codeWithCopy(url, "update clone URL", ctx));
      if (update.content.trim()) item.appendChild(el("p", { class: "update-content", text: update.content }));
      list.appendChild(item);
    }
    updatesSection.appendChild(list);
  }
  container.appendChild(updatesSection);
  container.appendChild(renderStatusSection(pr, ctx));
  container.appendChild(renderCoverNote(pr.id, ctx) ?? el("span", { hidden: true }));
  container.appendChild(renderCommentsSection(pr.id, ctx));
  return container;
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
  const initialFilter = ctx.getIssueFilter();
  const statusSelect = el("select", { id: "issue-status-filter", "aria-label": "Filter issues by status" });
  const statusOptions: Array<{ value: StatusFilterValue; label: string }> = [
    { value: "all", label: "All statuses" },
    { value: "open", label: "Open / default" },
    { value: "resolved", label: "Resolved" },
    { value: "closed", label: "Closed" },
    { value: "draft", label: "Draft" },
    { value: "unspecified", label: "Unspecified" }
  ];
  for (const option of statusOptions) statusSelect.appendChild(el("option", { value: option.value, text: option.label }));
  statusSelect.value = initialFilter.status;
  const queryInput = el("input", {
    id: "issue-filter-query",
    type: "search",
    placeholder: "Filter issues...",
    autocomplete: "off",
    "aria-label": "Filter issues by text"
  });
  queryInput.value = initialFilter.query;
  const countEl = el("p", { class: "muted-text", "aria-live": "polite" });
  const listContainer = el("div", { class: "issues-list-container" });
  const rebuild = (): void => {
    const status = statusSelect.value as StatusFilterValue;
    const query = queryInput.value;
    ctx.setIssueFilter(status, query);
    const filtered = filterItemsByStatus(shell.issues.items, (item) => statusForItem(item, ctx.activity), { status, query });
    countEl.textContent = `Showing ${filtered.length} of ${shell.issues.total} issue${shell.issues.total === 1 ? "" : "s"}`;
    listContainer.replaceChildren();
    if (filtered.length === 0) {
      listContainer.appendChild(el("div", { class: "empty-state compact" },
        el("p", { text: shell.issues.items.length === 0 ? "No issues found for this repository." : "No issues match these filters." })
      ));
      return;
    }
    const list = el("ul", { class: "item-list" });
    for (const issue of filtered) {
      const status = statusForItem(issue, ctx.activity);
      const deleted = ctx.activity?.deletedItemIds.has(issue.id) ?? false;
      const cover = ctx.activity?.covers.get(issue.id)?.note;
      const row = el("button", { type: "button", class: "item-row", onClick: () => ctx.onSelectItem(issue.id) },
        el("span", { class: "item-row-main" },
          el("strong", { class: "item-subject", text: issue.subject || "Untitled" }),
          renderStatusBadge(status),
          deleted ? badge("Deleted", "badge-danger") : null,
          cover ? badge("Cover note", "badge-cover") : null
        ),
        el("span", { class: "item-row-meta" },
          authorEl(issue.pubkey, ctx.profiles),
          timeEl(issue.createdAt, ctx.now()),
          ...issue.labels.map((label) => el("span", { class: "chip", text: label }))
        ),
        issue.content.trim() ? el("span", { class: "item-row-desc secondary-prose", text: issue.content.trim() }) : null
      );
      list.appendChild(el("li", {}, row));
    }
    listContainer.appendChild(list);
  };
  statusSelect.addEventListener("change", () => rebuild());
  queryInput.addEventListener("input", () => {
    ctx.setIssueFilter(statusSelect.value as StatusFilterValue, queryInput.value);
    ctx.scheduleDebounced("issue-filter", rebuild, 250);
  });
  panel.appendChild(el("div", { class: "list-controls" },
    el("label", { class: "field", htmlFor: "issue-status-filter" }, el("span", { text: "Status" }), statusSelect),
    el("label", { class: "field grow", htmlFor: "issue-filter-query" }, el("span", { text: "Search" }), queryInput)
  ));
  panel.appendChild(countEl);
  panel.appendChild(listContainer);
  rebuild();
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
  if (shell.patches.items.length === 0) {
    panel.appendChild(el("div", { class: "empty-state compact" }, el("p", { text: "No patches found for this repository." })));
    return panel;
  }
  const list = el("ul", { class: "item-list" });
  for (const patch of shell.patches.items) {
    const summary = getDiffSummary(patch, ctx);
    const row = el("button", { type: "button", class: "item-row", onClick: () => ctx.onSelectItem(patch.id) },
      el("span", { class: "item-row-main" },
        el("strong", { class: "item-subject", text: patch.subject || "Untitled patch" }),
        patch.isCoverLetter ? badge("Cover letter", "badge-chain") : null,
        ...patch.chainLabels.filter((label) => label.toLowerCase() !== "cover-letter").map((label) => badge(label, "badge-chain"))
      ),
      el("span", { class: "item-row-meta" },
        authorEl(patch.pubkey, ctx.profiles),
        timeEl(patch.createdAt, ctx.now()),
        patch.commit ? el("code", { title: patch.commit, text: shortCommit(patch.commit) }) : null,
        patch.parentCommit ? el("span", { class: "secondary muted-text", text: `parent ${shortCommit(patch.parentCommit)}` }) : null
      ),
      el("span", { class: "item-row-meta secondary" }, el("span", { class: "muted-text", text: diffSummaryText(summary) })),
      ...patch.labels.map((label) => el("span", { class: "chip", text: label }))
    );
    list.appendChild(el("li", {}, row));
  }
  panel.appendChild(list);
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
  if (shell.prs.items.length === 0) {
    panel.appendChild(el("div", { class: "empty-state compact" }, el("p", { text: "No pull requests found for this repository." })));
    return panel;
  }
  const defaultBranch = shell.state.selected?.defaultBranch?.name.replace(/^refs\/heads\//, "");
  const list = el("ul", { class: "item-list" });
  for (const pr of shell.prs.items) {
    const status = statusForItem(pr, ctx.activity);
    const deleted = ctx.activity?.deletedItemIds.has(pr.id) ?? false;
    const target = pr.targetBranch ?? defaultBranch;
    const row = el("button", { type: "button", class: "item-row", onClick: () => ctx.onSelectItem(pr.id) },
      el("span", { class: "item-row-main" },
        el("strong", { class: "item-subject", text: pr.subject || "Untitled pull request" }),
        renderStatusBadge(status),
        deleted ? badge("Deleted", "badge-danger") : null
      ),
      el("span", { class: "item-row-meta" },
        authorEl(pr.pubkey, ctx.profiles),
        timeEl(pr.createdAt, ctx.now()),
        target ? el("span", { class: "muted-text", text: `→ ${target}` }) : null,
        pr.tipCommit ? el("code", { title: pr.tipCommit, text: shortCommit(pr.tipCommit) }) : null
      ),
      ...pr.labels.map((label) => el("span", { class: "chip", text: label }))
    );
    list.appendChild(el("li", {}, row));
  }
  panel.appendChild(list);
  return panel;
}

function renderOverviewPanel(ctx: SectionContext): HTMLElement {
  const shell = ctx.shell;
  const panel = el("div", { class: "overview-panel" });
  panel.appendChild(el("div", { class: "notice notice-info", role: "note" },
    el("p", { text: "README and file browsing are not available in this read-only version without git transport (Gap G1). Use the web or clone links above to view files elsewhere." })
  ));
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
    actDl.appendChild(el("dt", { text: "Statuses" }));
    actDl.appendChild(el("dd", { text: "Loading..." }));
  }
  activityCard.appendChild(actDl);
  grid.appendChild(activityCard);

  const linksCard = el("section", { class: "card" }, el("h3", { text: "Open links" }));
  if (shell.fields.web.length === 0 && shell.fields.clone.length === 0) {
    linksCard.appendChild(el("p", { class: "muted-text", text: "No web or clone links provided." }));
  } else {
    for (const url of shell.fields.web) linksCard.appendChild(linkRow(url, "repository website", ctx));
    for (const url of shell.fields.clone) linksCard.appendChild(cloneRow(url, ctx, "clone URL"));
  }
  grid.appendChild(linksCard);
  panel.appendChild(grid);
  return panel;
}

export function renderRepoDetail(ctx: SectionContext): HTMLElement {
  const container = el("div", { class: "repo-detail" });
  container.appendChild(button("Back", { onClick: ctx.onBackToRepos, class: "back-button" }, { icon: "back", ariaLabel: "Back to repositories" }));
  if (ctx.shell.repoDeleted) {
    container.appendChild(el("section", { class: "repo-header-card" },
      el("h2", { class: "repo-title", text: ctx.shell.fields.name }),
      el("p", { class: "deleted-placeholder", text: "This repository announcement was deleted by its author. Its details are hidden." })
    ));
    const notices = renderWarningsAndNotices(ctx);
    if (notices) container.appendChild(notices);
    return container;
  }
  container.appendChild(renderHeaderCard(ctx));
  const notices = renderWarningsAndNotices(ctx);
  if (notices) container.appendChild(notices);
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

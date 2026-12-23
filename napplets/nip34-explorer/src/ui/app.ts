import { gsap } from "gsap";
import { detectCapabilities, type RuntimeCapabilities } from "../data/capabilities";
import { ExplorerSession, type Closable } from "../data/session";
import { QueryRunner, type QueryLogger } from "../data/query-runner";
import {
  ConfigController,
  StorageController,
  createIdentityController,
  createIntentController,
  createThemeController,
  openExternalLink,
  type IdentityController,
  type IntentController,
  type ThemeController
} from "../data/optional-services";
import { createRepositoryLoader, type LoadNotice, type RepoShell, type RepositoryLoader } from "../data/repository-loader";
import { loadRepoActivity, type RepoActivity } from "../data/thread-loader";
import { loadRepoList, searchReposByIdentifier, type RepoListLoadResult } from "../data/list-loader";
import { MAX_PROFILE_AUTHORS, loadAuthorProfiles, type AuthorProfile } from "../data/profiles-loader";
import { startRepoLive } from "../data/live";
import {
  configSourceModel,
  describeFallbacks,
  identityBadgeModel,
  storageModeModel
} from "../data/view-model";
import {
  DEFAULT_CONFIG,
  EXPLORER_TABS,
  MAX_PINS,
  MAX_RECENT_SEARCHES,
  STORAGE_KEYS,
  getListFilterForRepo,
  parseStoredFlag,
  parseStoredLastTab,
  parseStoredListFilters,
  parseStoredPins,
  parseStoredRecentSearches,
  parseStoredScrollPositions,
  parseStoredSelectedItem,
  parseStoredSelectedRepo,
  normalizePinList,
  applyFollowedAuthors,
  filterRepos,
  isSparseRepo,
  isUnnamedRepo,
  setListFilterForRepo,
  setScrollPositionForRepo,
  type ExplorerConfig,
  type ExplorerTab,
  type ItemListTab,
  type ListFilterState,
  type RepoListItem,
  type StoredSelectedItem
} from "../domain/selectors";
import { displayRepoName, normalizePubkey, parseRepoCoordinate, relativeTime, shortIdentifier, shortPubkey } from "../domain/format";
import { KINDS } from "../domain/kinds";
import type { DiffSummary } from "../domain/diff";
import type { RepoItem } from "../domain/items";
import type { NostrEvent, PaneError } from "../domain/types";
import { renderBreadcrumbTrail, renderRepoDetail, renderRepositorySkeleton, skeletonListItems, type SectionContext } from "./sections";
import { authorName, avatarEl } from "./author";
import { button, clearNode, el, icon, replaceChildren, type Child } from "./dom";
import {
  buildOpenSuggestions,
  describeOpenInput,
  planOpenSubmit,
  reduceSuggestionKey,
  validatedRecentSearches,
  type OpenSuggestion
} from "./open-command";
import { isEditableTarget, nextListIndex, resolveShortcut } from "./nav";

export interface ExplorerInstance {
  teardown(): void;
  ready: Promise<void>;
  element: HTMLElement;
}

interface ExplorerElements {
  root: HTMLElement;
  wrapper: HTMLElement;
  openInput: HTMLInputElement;
  openButton: HTMLButtonElement;
  openFeedback: HTMLElement;
  openSuggestions: HTMLElement;
  openInputWrap: HTMLElement;
  identityBadge: HTMLElement;
  signedOutCallout: HTMLElement;
  liveBanner: HTMLElement;
  refreshButton: HTMLButtonElement;
  settingsButton: HTMLButtonElement;
  status: HTMLElement;
  repoList: HTMLUListElement;
  listCount: HTMLElement;
  repoFilter: HTMLInputElement;
  listModeBanner: HTMLElement;
  listMessages: HTMLElement;
  listStatus: HTMLElement;
  detailPane: HTMLElement;
  detailContent: HTMLElement;
  fallbackList: HTMLElement;
}

type ListMode = "main" | "search";

const SOURCE_LABELS: Record<string, string> = {
  pinned: "Pinned",
  "10018": "Repo follow",
  followed: "Following",
  searched: "Searched",
  discovered: "Discovered"
};

const logger: QueryLogger = {
  warn: (message, context) => console.warn(message, context),
  error: (message, context) => console.error(message, context)
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shortCoordinate(coordinate: string): string {
  const parts = coordinate.split(":");
  if (parts.length < 3) return coordinate;
  const pubkey = parts[1] ?? "";
  return `${parts[0]}:${pubkey.slice(0, 8)}…${pubkey.slice(-6)}:${parts.slice(2).join(":")}`;
}

export class ExplorerApp {
  private readonly root: HTMLElement;
  private readonly caps: RuntimeCapabilities;
  private readonly fatal: boolean;
  private elements?: ExplorerElements;

  private session!: ExplorerSession;
  private theme!: ThemeController;
  private storage!: StorageController;
  private configController!: ConfigController;
  private identityController!: IdentityController;
  private intentController!: IntentController;
  private runner!: QueryRunner;
  private loader!: RepositoryLoader;

  private config: ExplorerConfig = { ...DEFAULT_CONFIG };
  private viewerPubkey = "";
  private pins: string[] = [];
  private recentSearches: string[] = [];
  private activeTab: ExplorerTab = "overview";
  private selectedCoordinate?: string;
  private shell?: RepoShell;
  private activity?: RepoActivity;
  private activityLoading = false;
  private profiles = new Map<string, AuthorProfile>();
  private profileRequested = new Set<string>();
  private profileInFlight = new Set<string>();
  private profileGeneration = 0;
  private followedAuthors = new Set<string>();
  private followsError?: string;
  private followsGeneration = 0;
  private readonly diffCache = new Map<string, DiffSummary>();
  private repos: RepoListItem[] = [];
  private listMode: ListMode = "main";
  private searchIdentifier?: string;
  private listLoading = false;
  private listErrors: PaneError[] = [];
  private listNotices: LoadNotice[] = [];
  private detailLoading = false;
  private detailError?: PaneError;
  private detailNotices: LoadNotice[] = [];
  private liveHandles: Closable[] = [];
  private liveErrors: PaneError[] = [];
  private liveMessage?: string;
  private livePendingItemIds = new Set<string>();
  private livePendingOther = false;
  private liveKnownIds = new Set<string>();
  private repositoryLoadedAt = 0;
  private selectedItemId?: string;
  private restoreSelectedItem?: StoredSelectedItem;
  private listFiltersByRepo: Record<string, Partial<Record<ItemListTab, ListFilterState>>> = {};
  private scrollPositions: Record<string, number> = {};
  private signedOutDismissed = false;
  private diffWrap = false;
  private readonly diffCollapsed = new Set<string>();
  private openSuggestions: OpenSuggestion[] = [];
  private openSuggestionIndex = -1;
  private openSuggestionsOpen = false;
  private skeletonTween?: { kill(): void };
  private repoFilterText = "";
  private bootError?: string;
  private readonly debouncedTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private listRequest = 0;
  private detailRequest = 0;
  private activityRequest = 0;
  private booted = false;
  private tornDown = false;

  readonly ready: Promise<void>;

  constructor(root: HTMLElement) {
    this.root = root;
    this.caps = detectCapabilities(typeof window !== "undefined" ? window : undefined);
    if (!this.caps.shell || !this.caps.outbox) {
      this.fatal = true;
      this.renderFatal();
      this.ready = Promise.resolve();
      return;
    }
    this.fatal = false;
    this.session = new ExplorerSession({ logger });
    this.theme = createThemeController(document, this.caps, logger);
    this.storage = new StorageController(this.caps, logger);
    this.configController = new ConfigController(this.caps, logger);
    this.identityController = createIdentityController(this.caps, (pubkey) => this.handleIdentityChange(pubkey), logger);
    this.intentController = createIntentController(
      this.caps,
      (coordinate, sender) => this.handleIntentOpen(coordinate, sender),
      (message) => this.handleIntentError(message),
      logger
    );
    this.runner = new QueryRunner({ logger });
    this.loader = createRepositoryLoader({ runner: this.runner, logger });
    this.buildSkeleton();
    this.attachSkeletonListeners();
    this.session.addListener(window, "pagehide", () => { this.teardown(); });
    this.session.addListener(window, "unload", () => { this.teardown(); });
    this.renderChrome();
    this.renderList();
    this.renderDetail();
    this.ready = this.boot();
  }

  private renderFatal(): void {
    const missingOutboxOnly = this.caps.shell && !this.caps.outbox;
    const title = missingOutboxOnly ? "Outbox domain unavailable" : "A NIP-5D shell is required";
    const message = missingOutboxOnly
      ? "This shell did not provide the required outbox domain, so NIP-34 repositories cannot be loaded."
      : "This napplet must run inside a compatible NIP-5D shell that injects the \"napplet\" namespace and its NAP domains. Open it through the shell rather than directly in a browser.";
    logger.error("[nip34-explorer] fatal boot: required shell or outbox domain is missing", {
      shell: this.caps.shell,
      outbox: this.caps.outbox,
      missingOptional: this.caps.missingOptional
    });
    replaceChildren(this.root,
      el("div", { class: "error-state", role: "alert", "aria-live": "assertive" },
        el("span", { class: "eyebrow", text: "NIP-34 Explorer" }),
        el("h1", { text: title }),
        el("p", { text: message }),
        el("p", { class: "muted-text", text: "No data was loaded and no network or storage access was attempted." })
      )
    );
  }

  private buildSkeleton(): void {
    const root = this.root;
    const wrapper = el("div", { class: "explorer" });
    const skip = el("a", { class: "skip-link", href: "#main-content", text: "Skip to repository details" });

    const identityBadge = el("span", { id: "identity-badge", class: "identity-badge" });
    const refreshButton = button("Refresh", { class: "toolbar-btn" }, { icon: "refresh" });
    const settingsButton = button("Settings", { class: "toolbar-btn" }, { icon: "settings" });
    const header = el("header", { class: "app-header" },
      el("div", { class: "brand" },
        el("span", { class: "eyebrow", text: "Read-only NIP-34 repository browser" }),
        el("h1", { text: "NIP-34 Explorer" })
      ),
      el("div", { class: "header-controls" },
        identityBadge,
        refreshButton,
        settingsButton
      )
    );

    const openInput = el("input", {
      id: "nip34-open-input",
      class: "open-input",
      type: "search",
      name: "repo-open",
      autocomplete: "off",
      spellcheck: "false",
      placeholder: "naddr, 30617:<pubkey>:<identifier>, or identifier",
      role: "combobox",
      "aria-expanded": "false",
      "aria-controls": "nip34-open-suggestions",
      "aria-autocomplete": "list",
      "aria-describedby": "nip34-open-feedback nip34-open-hint"
    });
    const openButton = button("Open / search", { class: "open-btn primary-btn search-btn" }, { icon: "search", ariaLabel: "Open repository or search by identifier" });
    const openFeedback = el("p", { id: "nip34-open-feedback", class: "open-feedback", role: "status", "aria-live": "polite" });
    const openSuggestions = el("div", {
      id: "nip34-open-suggestions",
      class: "suggestion-popover",
      role: "listbox",
      "aria-label": "Repository suggestions",
      hidden: true
    });
    const openInputWrap = el("div", { class: "open-input-wrap" }, openInput, openSuggestions);
    const openBar = el("div", { class: "open-bar", role: "search", "aria-label": "Open or search repositories" },
      el("label", { class: "open-label", htmlFor: "nip34-open-input" },
        el("span", { class: "eyebrow", text: "Open or search repository" })
      ),
      el("div", { class: "open-controls" }, openInputWrap, openButton),
      openFeedback,
      el("p", { id: "nip34-open-hint", class: "open-hint secondary-prose", text: "Paste an naddr or 30617:<pubkey>:<identifier> to open directly, or enter a bare identifier to search. Press Ctrl/Cmd+K to focus." })
    );
    const signedOutCallout = el("div", { id: "nip34-signed-out-callout", class: "signed-out-callout" });

    const status = el("p", { id: "nip34-status", class: "status-line", role: "status", "aria-live": "polite" });
    const liveBanner = el("div", { id: "nip34-live-banner", class: "live-banner", role: "status", "aria-live": "polite", hidden: true });

    const listCount = el("span", { id: "list-count", class: "list-count muted-text" });
    const repoFilter = el("input", {
      id: "repo-filter",
      class: "filter-input",
      type: "search",
      name: "repo-filter",
      autocomplete: "off",
      placeholder: "Filter by name, identifier, pubkey…"
    });
    const listModeBanner = el("div", { id: "list-mode-banner", class: "list-mode-banner" });
    const listMessages = el("div", { id: "list-messages", class: "list-messages" });
    const listStatus = el("p", { id: "list-status", class: "list-status muted-text", role: "status", "aria-live": "polite" });
    const repoList = el("ul", { id: "repo-list", class: "repo-list", "aria-labelledby": "repo-list-heading" });
    const aside = el("aside", { class: "repo-pane", "aria-label": "Repository list" },
      el("div", { class: "pane-head" },
        el("h2", { id: "repo-list-heading", text: "Repositories" }),
        listCount
      ),
      el("label", { class: "filter-label", htmlFor: "repo-filter" },
        el("span", { class: "eyebrow", text: "Filter list" })
      ),
      repoFilter,
      listModeBanner,
      listMessages,
      listStatus,
      repoList
    );

    const detailContent = el("div", { id: "detail-content", class: "detail-content" });
    const detailPane = el("main", { id: "main-content", class: "detail-pane", tabindex: "-1" }, detailContent);

    const fallbackList = el("ul", { id: "fallback-list", class: "fallback-list" });
    const footer = el("footer", { class: "app-footer" },
      el("details", { class: "system-details" },
        el("summary", { text: "Runtime & fallbacks" }),
        fallbackList
      )
    );

    const layout = el("div", { class: "layout" }, aside, detailPane);
    wrapper.appendChild(skip);
    wrapper.appendChild(header);
    wrapper.appendChild(openBar);
    wrapper.appendChild(signedOutCallout);
    wrapper.appendChild(status);
    wrapper.appendChild(liveBanner);
    wrapper.appendChild(layout);
    wrapper.appendChild(footer);
    replaceChildren(root, wrapper);

    this.elements = {
      root,
      wrapper,
      openInput,
      openButton,
      openFeedback,
      openSuggestions,
      openInputWrap,
      identityBadge,
      signedOutCallout,
      liveBanner,
      refreshButton,
      settingsButton,
      status,
      repoList,
      listCount,
      repoFilter,
      listModeBanner,
      listMessages,
      listStatus,
      detailPane,
      detailContent,
      fallbackList
    };
  }

  private attachSkeletonListeners(): void {
    if (!this.elements) return;
    const elements = this.elements;
    this.session.addListener(elements.openInput, "input", () => {
      this.updateOpenFeedback();
      this.openSuggestionsOpen = true;
      this.openSuggestionIndex = -1;
      this.refreshOpenSuggestions();
    });
    this.session.addListener(elements.openInput, "focus", () => {
      this.updateOpenFeedback();
      this.openSuggestionsOpen = true;
      this.openSuggestionIndex = -1;
      this.refreshOpenSuggestions();
    });
    this.session.addListener(elements.openInput, "click", () => {
      this.openSuggestionsOpen = true;
      this.openSuggestionIndex = -1;
      this.refreshOpenSuggestions();
    });
    this.session.addListener(elements.openInput, "keydown", (rawEvent) => {
      const event = rawEvent as KeyboardEvent;
      const outcome = reduceSuggestionKey(event.key, {
        open: this.openSuggestionsOpen,
        activeIndex: this.openSuggestionIndex,
        count: this.openSuggestions.length
      });
      if (outcome.handled) {
        event.preventDefault();
        this.openSuggestionsOpen = outcome.state.open;
        this.openSuggestionIndex = outcome.state.activeIndex;
        if (outcome.commit === "active") {
          const suggestion = this.openSuggestions[this.openSuggestionIndex];
          if (suggestion) {
            this.selectOpenSuggestion(suggestion);
            return;
          }
        }
        this.renderOpenSuggestions();
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        this.handleOpenSubmit();
      }
    });
    this.session.addListener(elements.openInputWrap, "focusout", (rawEvent) => {
      const event = rawEvent as FocusEvent;
      const next = event.relatedTarget as Node | null;
      if (next && elements.openInputWrap.contains(next)) return;
      this.openSuggestionsOpen = false;
      this.openSuggestionIndex = -1;
      this.renderOpenSuggestions();
    });
    this.session.addListener(elements.openButton, "click", () => this.handleOpenSubmit());
    this.session.addListener(elements.refreshButton, "click", () => this.handleRefresh());
    this.session.addListener(elements.settingsButton, "click", () => this.handleSettings());
    this.session.addListener(elements.repoFilter, "input", () => {
      this.repoFilterText = elements.repoFilter.value;
      this.renderList();
    });
    this.session.addListener(elements.repoList, "keydown", (rawEvent) => {
      const event = rawEvent as KeyboardEvent;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const rows = Array.from(elements.repoList.querySelectorAll<HTMLButtonElement>(".repo-row"));
      const current = rows.indexOf(document.activeElement as HTMLButtonElement);
      const next = nextListIndex(current, event.key, rows.length);
      if (next === undefined) return;
      event.preventDefault();
      rows[next]?.focus();
    });
    this.session.addListener(window, "keydown", (rawEvent) => {
      this.handleGlobalKeydown(rawEvent as KeyboardEvent);
    });
    this.session.addListener(window, "scroll", () => {
      if (!this.selectedCoordinate) return;
      this.scheduleDebounced("scroll-save", () => this.saveScrollPosition(), 150);
    });
  }

  private handleGlobalKeydown(event: KeyboardEvent): void {
    if (this.tornDown || !this.elements) return;
    const shortcut = resolveShortcut({
      key: event.key,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      editable: isEditableTarget(event.target)
    });
    if (!shortcut) return;
    if (shortcut === "focus-open") {
      event.preventDefault();
      this.elements.openInput.focus();
      this.elements.openInput.select();
      return;
    }
    if (shortcut === "focus-filter") {
      const elements = this.elements;
      let target: HTMLInputElement | null = null;
      if (this.selectedCoordinate && this.shell && !this.selectedItemId && (this.activeTab === "issues" || this.activeTab === "patches" || this.activeTab === "pull-requests")) {
        target = elements.detailContent.querySelector<HTMLInputElement>(`#${this.activeTab}-filter-query`);
      }
      if (!target) target = elements.repoFilter;
      if (target) {
        event.preventDefault();
        target.focus();
        target.select();
      }
      return;
    }
    if (shortcut === "up") {
      if (this.selectedItemId) {
        event.preventDefault();
        this.backItem();
      } else if (this.selectedCoordinate) {
        event.preventDefault();
        this.backToRepos();
      }
    }
  }

  private async boot(): Promise<void> {
    try {
      await Promise.all([
        this.theme.ready,
        this.configController.init((config) => this.handleConfigChange(config)),
        this.identityController.ready
      ]);
      if (this.tornDown) return;
      this.config = this.configController.config;
      this.viewerPubkey = this.identityController.pubkey;
      await this.restorePreferences();
      if (this.tornDown) return;
      this.booted = true;
      if (this.selectedCoordinate && this.elements) this.elements.wrapper.classList.add("has-selection");
      this.renderChrome();
      this.renderList();
      this.renderDetail();
      void this.loadFollows();
      await this.reloadList();
      if (this.tornDown) return;
      if (this.selectedCoordinate) await this.loadRepository(this.selectedCoordinate, { refresh: false });
    } catch (error) {
      logger.error("[nip34-explorer] bootstrap failed", { error: errorMessage(error) });
      if (this.tornDown) return;
      this.bootError = `Startup completed with errors: ${errorMessage(error)}`;
      this.renderDetail();
      this.setStatus(this.bootError, true);
    }
  }

  private async restorePreferences(): Promise<void> {
    try {
      const selectedRaw = await this.storage.getInstance(STORAGE_KEYS.selectedRepo);
      const selected = parseStoredSelectedRepo(selectedRaw);
      if (selectedRaw !== null && !selected) {
        logger.warn("[nip34-explorer] invalid stored selectedRepo; clearing key", { key: STORAGE_KEYS.selectedRepo });
        await this.storage.removeInstance(STORAGE_KEYS.selectedRepo);
      }
      this.selectedCoordinate = selected;

      const tabRaw = await this.storage.getInstance(STORAGE_KEYS.lastTab);
      const tab = parseStoredLastTab(tabRaw);
      if (tabRaw !== null && !tab) {
        logger.warn("[nip34-explorer] invalid stored lastTab; clearing key", { key: STORAGE_KEYS.lastTab, value: tabRaw.slice(0, 40) });
        await this.storage.removeInstance(STORAGE_KEYS.lastTab);
      }
      this.activeTab = tab ?? this.config.defaultView;

      const selectedItemRaw = await this.storage.getInstance(STORAGE_KEYS.selectedItem);
      const storedItem = parseStoredSelectedItem(selectedItemRaw);
      if (selectedItemRaw !== null && !storedItem) {
        logger.warn("[nip34-explorer] invalid stored selectedItem; clearing key", { key: STORAGE_KEYS.selectedItem });
        await this.storage.removeInstance(STORAGE_KEYS.selectedItem);
      }
      this.restoreSelectedItem = storedItem;

      const filtersRaw = await this.storage.getInstance(STORAGE_KEYS.listFilters);
      const filtersResult = parseStoredListFilters(filtersRaw);
      for (const warning of filtersResult.warnings) logger.warn(`[nip34-explorer] ${warning}`, { key: STORAGE_KEYS.listFilters });
      this.listFiltersByRepo = filtersResult.repos;
      if (filtersResult.warnings.length > 0 && filtersRaw !== null) {
        if (Object.keys(filtersResult.repos).length > 0) this.persistInstance(STORAGE_KEYS.listFilters, JSON.stringify(filtersResult.repos));
        else this.removeInstance(STORAGE_KEYS.listFilters);
      }

      const scrollRaw = await this.storage.getInstance(STORAGE_KEYS.scrollPositions);
      const scrollResult = parseStoredScrollPositions(scrollRaw);
      for (const warning of scrollResult.warnings) logger.warn(`[nip34-explorer] ${warning}`, { key: STORAGE_KEYS.scrollPositions });
      this.scrollPositions = scrollResult.positions;

      const dismissedRaw = await this.storage.getInstance(STORAGE_KEYS.signedOutDismissed);
      const dismissed = parseStoredFlag(dismissedRaw);
      if (dismissed.warning) {
        logger.warn(`[nip34-explorer] ${dismissed.warning}`, { key: STORAGE_KEYS.signedOutDismissed });
        await this.storage.removeInstance(STORAGE_KEYS.signedOutDismissed);
      }
      this.signedOutDismissed = dismissed.value;

      const pinsRaw = await this.storage.getApp(STORAGE_KEYS.pinnedRepos);
      const pinsResult = parseStoredPins(pinsRaw);
      if (pinsResult.value === null || pinsResult.warning) {
        logger.warn(`[nip34-explorer] ${pinsResult.warning ?? "stored pins were invalid; resetting"}`, { key: STORAGE_KEYS.pinnedRepos });
        await this.storage.removeApp(STORAGE_KEYS.pinnedRepos);
        this.pins = [];
      } else {
        this.pins = pinsResult.value;
      }

      const recentRaw = await this.storage.getApp(STORAGE_KEYS.recentSearches);
      this.recentSearches = parseStoredRecentSearches(recentRaw);
    } catch (error) {
      logger.warn("[nip34-explorer] restoring stored preferences failed; using defaults", { error: errorMessage(error) });
    }
  }

  private persistInstance(key: string, value: string): void {
    this.storage.setInstance(key, value).catch((error: unknown) => {
      logger.warn("[nip34-explorer] failed to persist instance preference", { key, error });
    });
  }

  private removeInstance(key: string): void {
    this.storage.removeInstance(key).catch((error: unknown) => {
      logger.warn("[nip34-explorer] failed to clear instance preference", { key, error });
    });
  }

  private persistApp(key: string, value: string): void {
    this.storage.setApp(key, value).catch((error: unknown) => {
      logger.warn("[nip34-explorer] failed to persist app preference", { key, error });
    });
  }

  private removeApp(key: string): void {
    this.storage.removeApp(key).catch((error: unknown) => {
      logger.warn("[nip34-explorer] failed to clear app preference", { key, error });
    });
  }

  private handleIdentityChange(pubkey: string): void {
    this.viewerPubkey = pubkey;
    if (!this.booted || this.tornDown) return;
    this.renderChrome();
    this.setStatus(pubkey ? "Identity changed; repository list refreshed." : "Signed out; repository list refreshed.");
    void this.loadFollows();
    void this.reloadList();
  }

  private handleConfigChange(config: ExplorerConfig): void {
    const previous = this.config;
    this.config = config;
    if (!this.booted || this.tornDown || !this.elements) return;
    this.renderChrome();
    if (previous.defaultView !== config.defaultView) {
      this.activeTab = config.defaultView;
      this.selectedItemId = undefined;
      this.removeInstance(STORAGE_KEYS.selectedItem);
      this.persistInstance(STORAGE_KEYS.lastTab, this.activeTab);
    }
    const reloadNeeded = previous.maxItems !== config.maxItems || previous.showLegacyReplies !== config.showLegacyReplies;
    if (reloadNeeded && this.selectedCoordinate) {
      void this.loadRepository(this.selectedCoordinate, { refresh: true, clearCache: true });
    } else if (this.shell) {
      this.renderDetail();
    }
    this.setStatus("Configuration updated.");
  }

  private handleIntentOpen(coordinate: string, sender: string): void {
    if (this.tornDown || !this.elements) return;
    const parsed = parseRepoCoordinate(coordinate);
    if (!parsed) {
      logger.warn("[nip34-explorer] intent delivered invalid repository coordinate", { coordinate });
      this.setStatus("Received an invalid repository open intent.", true);
      return;
    }
    this.elements.openInput.value = "";
    this.closeOpenSuggestions();
    this.updateOpenFeedback();
    const senderText = sender ? ` from ${shortPubkey(sender.toLowerCase())}` : "";
    this.openRepository(parsed.raw);
    this.setStatus(`Opened repository from napplet:repo/open intent${senderText}.`);
  }

  private handleIntentError(message: string): void {
    if (this.tornDown) return;
    this.setStatus(message, true);
  }

  private updateOpenFeedback(): void {
    if (!this.elements) return;
    const status = describeOpenInput(this.elements.openInput.value);
    const feedback = this.elements.openFeedback;
    feedback.textContent = status.message;
    feedback.classList.toggle("open-feedback-error", status.kind === "invalid");
    feedback.classList.toggle("open-feedback-detected", status.kind === "naddr" || status.kind === "coordinate" || status.kind === "identifier");
    feedback.setAttribute("role", status.kind === "invalid" ? "alert" : "status");
    this.elements.openInput.setAttribute("aria-invalid", status.kind === "invalid" ? "true" : "false");
  }

  private refreshOpenSuggestions(): void {
    if (!this.elements) return;
    this.openSuggestions = buildOpenSuggestions({
      raw: this.elements.openInput.value,
      recentSearches: validatedRecentSearches(this.recentSearches),
      pins: this.pins,
      repos: this.repos,
      authorName: (pubkey) => this.profiles.get(pubkey)?.name
    });
    if (this.openSuggestionIndex >= this.openSuggestions.length) this.openSuggestionIndex = -1;
    this.renderOpenSuggestions();
  }

  private renderOpenSuggestions(): void {
    if (!this.elements) return;
    const elements = this.elements;
    const popover = elements.openSuggestions;
    const show = this.openSuggestionsOpen && this.openSuggestions.length > 0;
    const wasHidden = popover.hidden;
    clearNode(popover);
    if (!show) {
      popover.hidden = true;
      elements.openInput.setAttribute("aria-expanded", "false");
      elements.openInput.removeAttribute("aria-activedescendant");
      return;
    }
    popover.hidden = false;
    elements.openInput.setAttribute("aria-expanded", "true");
    this.openSuggestions.forEach((suggestion, index) => {
      const active = index === this.openSuggestionIndex;
      const option = el("button", {
        type: "button",
        id: `nip34-open-suggestion-${index}`,
        role: "option",
        class: `suggestion-option${active ? " active" : ""}`,
        "aria-selected": active ? "true" : "false",
        title: suggestion.detail,
        onMousedown: (rawEvent: Event) => rawEvent.preventDefault(),
        onClick: () => this.selectOpenSuggestion(suggestion)
      },
      el("span", { class: `suggestion-kind suggestion-kind-${suggestion.kind}`, text: suggestion.kind === "recent" ? "Recent" : suggestion.kind === "pinned" ? "Pinned" : "Repo" }),
      el("span", { class: "suggestion-label", text: suggestion.label }),
      el("span", { class: "suggestion-detail muted-text", text: suggestion.detail })
      );
      popover.appendChild(option);
    });
    if (this.openSuggestionIndex >= 0) {
      elements.openInput.setAttribute("aria-activedescendant", `nip34-open-suggestion-${this.openSuggestionIndex}`);
      const activeOption = popover.querySelector<HTMLElement>(`.suggestion-option.active`);
      activeOption?.scrollIntoView?.({ block: "nearest" });
    } else {
      elements.openInput.removeAttribute("aria-activedescendant");
    }
    if (wasHidden && !this.prefersReducedMotion()) {
      try {
        const tween = gsap.fromTo(popover, { opacity: 0, y: -4 }, { opacity: 1, y: 0, duration: 0.14, ease: "power2.out", clearProps: "opacity,transform" });
        this.session.trackTween(tween);
      } catch (error) {
        logger.warn("[nip34-explorer] suggestion popover animation failed", { error: errorMessage(error) });
      }
    }
  }

  private closeOpenSuggestions(): void {
    this.openSuggestionsOpen = false;
    this.openSuggestionIndex = -1;
    this.openSuggestions = [];
    this.renderOpenSuggestions();
  }

  private selectOpenSuggestion(suggestion: OpenSuggestion): void {
    if (!this.elements) return;
    this.closeOpenSuggestions();
    if (suggestion.action.type === "open") {
      this.elements.openInput.value = "";
      this.updateOpenFeedback();
      this.openRepository(suggestion.action.coordinate);
      return;
    }
    this.elements.openInput.value = "";
    this.updateOpenFeedback();
    void this.searchByIdentifier(suggestion.action.identifier, false);
  }

  private handleOpenSubmit(): void {
    if (!this.elements) return;
    const raw = this.elements.openInput.value;
    const plan = planOpenSubmit(raw);
    if (plan.action === "invalid") {
      this.updateOpenFeedback();
      this.setStatus(plan.error, true);
      this.elements.openInput.focus();
      return;
    }
    this.closeOpenSuggestions();
    if (plan.action === "open") {
      this.elements.openInput.value = "";
      this.updateOpenFeedback();
      this.openRepository(plan.coordinate);
      return;
    }
    this.elements.openInput.value = "";
    this.updateOpenFeedback();
    void this.searchByIdentifier(plan.identifier, false);
  }

  private handleRefresh(): void {
    if (this.tornDown || !this.elements) return;
    this.runner.clearCache();
    this.profileRequested.clear();
    this.livePendingItemIds.clear();
    this.livePendingOther = false;
    this.renderLiveBanner();
    this.setStatus("Refreshing repository list and active repository...");
    void this.reloadList();
    if (this.selectedCoordinate) void this.loadRepository(this.selectedCoordinate, { refresh: true });
  }

  private handleSettings(): void {
    if (this.tornDown) return;
    if (!this.caps.config) {
      this.setStatus(configSourceModel(this.caps).label, true);
      return;
    }
    this.configController.openSettings();
    this.setStatus("Requested shell settings for NIP-34 Explorer.");
  }

  private openRepository(coordinateRaw: string): void {
    if (this.tornDown || !this.elements) return;
    const coordinate = parseRepoCoordinate(coordinateRaw);
    if (!coordinate) {
      this.setStatus("Invalid repository coordinate; expected 30617:<64-hex-pubkey>:<identifier>.", true);
      return;
    }
    this.closeLive();
    this.clearDebounced("item-filter");
    this.selectedCoordinate = coordinate.raw;
    this.selectedItemId = undefined;
    this.restoreSelectedItem = undefined;
    this.removeInstance(STORAGE_KEYS.selectedItem);
    this.diffCache.clear();
    this.diffCollapsed.clear();
    this.shell = undefined;
    this.activity = undefined;
    this.detailError = undefined;
    this.detailNotices = [];
    this.detailLoading = true;
    this.liveMessage = undefined;
    this.liveErrors = [];
    this.livePendingItemIds.clear();
    this.livePendingOther = false;
    this.renderLiveBanner();
    this.elements.wrapper.classList.add("has-selection");
    this.scrollWindowToTop();
    this.persistInstance(STORAGE_KEYS.selectedRepo, coordinate.raw);
    this.renderList();
    this.renderDetail();
    void this.loadRepository(coordinate.raw, { refresh: false });
  }

  private async loadRepository(coordinate: string, options: { refresh?: boolean; clearCache?: boolean } = {}): Promise<void> {
    if (this.tornDown || !this.elements) return;
    const token = ++this.detailRequest;
    this.closeLive();
    if (options.clearCache) this.runner.clearCache();
    if (!options.refresh) {
      this.shell = undefined;
      this.activity = undefined;
      this.detailNotices = [];
    }
    this.detailError = undefined;
    this.detailLoading = true;
    this.liveMessage = undefined;
    this.liveErrors = [];
    this.renderDetail();
    let outcome;
    try {
      outcome = await this.loader.loadShell(coordinate, { maxItems: this.config.maxItems });
    } catch (error) {
      logger.error("[nip34-explorer] repository load threw unexpectedly", { coordinate, error: errorMessage(error) });
      outcome = {
        ok: false as const,
        error: { pane: "discovery", operation: "repository load", message: `Repository load failed: ${errorMessage(error)}` },
        warnings: [] as LoadNotice[]
      };
    }
    if (this.tornDown || token !== this.detailRequest || !this.elements) return;
    this.detailLoading = false;
    if (!outcome.ok) {
      logger.warn("[nip34-explorer] repository load failed", { coordinate, error: outcome.error.message });
      this.detailError = outcome.error;
      if (!options.refresh || !this.shell) {
        this.shell = undefined;
        this.activity = undefined;
        this.detailNotices = outcome.warnings;
      }
      this.renderDetail();
      this.setStatus(`Repository load failed: ${outcome.error.message}`, true);
      return;
    }
    this.shell = outcome.shell;
    this.selectedCoordinate = outcome.shell.coordinate;
    this.detailNotices = [];
    this.applyRestoredSelection(outcome.shell);
    this.pruneSelection();
    if (this.elements) this.elements.wrapper.classList.add("has-selection");
    this.renderList();
    this.setStatus(`Loaded ${displayRepoName(outcome.shell.fields.name, outcome.shell.identifier)}.`);
    this.renderDetail();
    if (!options.refresh && !this.restoreScrollPosition(outcome.shell.coordinate)) {
      this.scrollWindowToTop();
    }
    void this.loadActivity(outcome.shell, token);
    this.ensureProfiles(this.collectAuthors(outcome.shell));
    this.startLive(outcome.shell, token);
  }

  private applyRestoredSelection(shell: RepoShell): void {
    const pending = this.restoreSelectedItem;
    this.restoreSelectedItem = undefined;
    if (!pending) return;
    if (pending.coordinate !== shell.coordinate) {
      logger.warn("[nip34-explorer] stored selected item belongs to a different repository; clearing", { key: STORAGE_KEYS.selectedItem });
      this.removeInstance(STORAGE_KEYS.selectedItem);
      return;
    }
    const all: Array<{ item: RepoItem; tab: ItemListTab }> = [
      ...shell.issues.items.map((item) => ({ item, tab: "issues" as ItemListTab })),
      ...shell.patches.items.map((item) => ({ item, tab: "patches" as ItemListTab })),
      ...shell.prs.items.map((item) => ({ item, tab: "pull-requests" as ItemListTab }))
    ];
    const found = all.find((entry) => entry.item.id.toLowerCase() === pending.itemId.toLowerCase());
    if (!found) {
      logger.warn("[nip34-explorer] stored selected item was not found in the repository; clearing", { key: STORAGE_KEYS.selectedItem, itemId: pending.itemId });
      this.removeInstance(STORAGE_KEYS.selectedItem);
      return;
    }
    this.selectedItemId = found.item.id;
    if (this.activeTab !== found.tab) {
      this.activeTab = found.tab;
      this.persistInstance(STORAGE_KEYS.lastTab, this.activeTab);
    }
  }

  private restoreScrollPosition(coordinate: string): boolean {
    if (coordinate !== this.selectedCoordinate) return false;
    const scrollY = this.scrollPositions[coordinate];
    if (typeof scrollY !== "number" || !Number.isFinite(scrollY) || scrollY <= 0) return false;
    try {
      window.scrollTo(0, scrollY);
      return true;
    } catch (error) {
      logger.warn("[nip34-explorer] scroll position restoration failed", { error: errorMessage(error) });
      return false;
    }
  }

  private scrollWindowToTop(): void {
    try {
      window.scrollTo(0, 0);
    } catch (error) {
      logger.warn("[nip34-explorer] scroll to top failed", { error: errorMessage(error) });
    }
  }

  private saveScrollPosition(): void {
    if (!this.selectedCoordinate || this.tornDown) return;
    const scrollY = typeof window !== "undefined" ? (window.scrollY || window.pageYOffset || 0) : 0;
    const next = setScrollPositionForRepo(this.scrollPositions, this.selectedCoordinate, scrollY);
    if (next[this.selectedCoordinate] === this.scrollPositions[this.selectedCoordinate]) return;
    this.scrollPositions = next;
    this.persistInstance(STORAGE_KEYS.scrollPositions, JSON.stringify(next));
  }

  private async loadActivity(shell: RepoShell, token: number): Promise<void> {
    const activityToken = ++this.activityRequest;
    this.activityLoading = true;
    this.activity = undefined;
    this.renderDetail();
    let activity: RepoActivity;
    try {
      activity = await loadRepoActivity(shell, this.runner, { showLegacyReplies: this.config.showLegacyReplies });
    } catch (error) {
      logger.error("[nip34-explorer] activity load threw unexpectedly", { coordinate: shell.coordinate, error: errorMessage(error) });
      activity = {
        statuses: new Map(),
        covers: new Map(),
        threads: new Map(),
        deletedItemIds: new Set(),
        deletedCommentIds: new Set(),
        errors: [{ pane: "activity", operation: "activity load", message: `Activity load failed: ${errorMessage(error)}` }],
        notices: [],
        partial: true
      };
    }
    if (this.tornDown || token !== this.detailRequest || activityToken !== this.activityRequest) return;
    this.activityLoading = false;
    this.activity = activity;
    this.renderDetail();
  }

  private collectAuthors(shell: RepoShell): string[] {
    const authors = new Set<string>();
    for (const maintainer of shell.group.maintainers) authors.add(maintainer.pubkey);
    for (const moderator of shell.group.moderators) authors.add(moderator.pubkey);
    for (const pubkey of shell.group.confirmedMaintainers) authors.add(pubkey);
    for (const pubkey of shell.group.confirmedModerators) authors.add(pubkey);
    for (const event of shell.announcements) authors.add(event.pubkey);
    if (shell.state.selected) authors.add(shell.state.selected.publisher);
    for (const ignored of shell.state.ignored) authors.add(ignored.event.pubkey);
    for (const item of shell.issues.items) authors.add(item.pubkey);
    for (const item of shell.patches.items) authors.add(item.pubkey);
    for (const item of shell.prs.items) authors.add(item.pubkey);
    return [...authors].filter((pubkey) => /^[0-9a-f]{64}$/i.test(pubkey)).map((pubkey) => pubkey.toLowerCase()).slice(0, 50);
  }

  private collectListAuthors(): string[] {
    const authors = new Set<string>();
    for (const repo of this.repos) {
      const pubkey = normalizePubkey(repo.pubkey);
      if (pubkey) authors.add(pubkey);
    }
    return [...authors];
  }

  private ensureProfiles(authorsRaw: readonly string[]): void {
    if (this.tornDown) return;
    const candidates = [...new Set(authorsRaw.map((value) => normalizePubkey(value)).filter((value): value is string => Boolean(value)))]
      .filter((pubkey) => !this.profileRequested.has(pubkey) && !this.profileInFlight.has(pubkey));
    if (candidates.length === 0) return;
    const batches: string[][] = [];
    for (let index = 0; index < candidates.length && batches.length < 4; index += MAX_PROFILE_AUTHORS) {
      batches.push(candidates.slice(index, index + MAX_PROFILE_AUTHORS));
    }
    for (const batch of batches) {
      for (const pubkey of batch) this.profileInFlight.add(pubkey);
    }
    const generation = this.profileGeneration;
    void (async () => {
      for (const batch of batches) {
        if (this.tornDown || generation !== this.profileGeneration) return;
        let result;
        try {
          result = await loadAuthorProfiles(this.runner, batch, this.caps, logger, this.session, {
            onPartial: (partial) => {
              if (this.tornDown || generation !== this.profileGeneration) return;
              this.mergeProfiles(partial);
            }
          });
        } catch (error) {
          logger.warn("[nip34-explorer] author profiles load threw; using initials", { error: errorMessage(error) });
          for (const pubkey of batch) this.profileInFlight.delete(pubkey);
          continue;
        }
        for (const pubkey of batch) this.profileInFlight.delete(pubkey);
        if (this.tornDown || generation !== this.profileGeneration) return;
        if (result.error) continue;
        for (const pubkey of batch) this.profileRequested.add(pubkey);
        if (result.profiles.size > 0) this.mergeProfiles(result.profiles);
      }
    })();
  }

  private mergeProfiles(incoming: ReadonlyMap<string, AuthorProfile>): void {
    let changed = false;
    for (const [rawPubkey, profile] of incoming) {
      const pubkey = rawPubkey.toLowerCase();
      const existing = this.profiles.get(pubkey);
      const next: AuthorProfile = {
        ...(existing ?? {}),
        ...(profile.name ? { name: profile.name } : {}),
        ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {})
      };
      if (!existing || existing.name !== next.name || existing.avatarUrl !== next.avatarUrl) {
        this.profiles.set(pubkey, next);
        changed = true;
      }
    }
    if (!changed) return;
    this.renderList();
    if (this.shell) this.renderDetail();
  }

  private async loadFollows(): Promise<void> {
    const generation = ++this.followsGeneration;
    if (!this.viewerPubkey) {
      this.followedAuthors = new Set();
      this.followsError = undefined;
      if (!this.tornDown) this.refreshFollowRanking();
      return;
    }
    let result;
    try {
      result = await this.identityController.getFollows();
    } catch (error) {
      result = { follows: [], error: errorMessage(error) };
    }
    if (this.tornDown || generation !== this.followsGeneration) return;
    if (result.error) {
      this.followsError = result.error;
      this.followedAuthors = new Set();
      logger.warn("[nip34-explorer] follow list unavailable; ranking without followed authors", { error: result.error });
    } else {
      this.followsError = undefined;
      this.followedAuthors = new Set(result.follows);
    }
    this.refreshFollowRanking();
  }

  private refreshFollowRanking(): void {
    if (this.tornDown || !this.elements) return;
    this.repos = applyFollowedAuthors(this.repos, this.followedAuthors);
    this.renderList();
    this.ensureProfiles(this.collectListAuthors());
  }

  private startLive(shell: RepoShell, token: number): void {
    this.liveKnownIds = new Set([
      ...shell.announcementIds,
      ...shell.issues.items.map((item) => item.id),
      ...shell.patches.items.map((item) => item.id),
      ...shell.prs.items.map((item) => item.id),
      ...shell.prs.items.flatMap((item) => item.updates.map((update) => update.id))
    ]);
    this.repositoryLoadedAt = Math.floor(Date.now() / 1000);
    const itemIds = [
      ...shell.issues.items.map((item) => item.id),
      ...shell.patches.items.map((item) => item.id),
      ...shell.prs.items.map((item) => item.id)
    ];
    const coords = [...new Set([shell.coordinate, ...shell.group.confirmedCoordinates])];
    const limit = Math.min(200, Math.max(10, this.config.maxItems));
    let result;
    try {
      result = startRepoLive({
        coords,
        identifier: shell.identifier,
        maintainers: shell.group.confirmedMaintainers,
        itemIds,
        announcementIds: shell.announcementIds,
        ...(shell.relaysHints.length > 0 ? { relays: shell.relaysHints } : {}),
        limit,
        onEvent: (event) => this.handleLiveEvent(event, token),
        onClosed: (reason) => this.handleLiveClosed(reason, token),
        logger
      });
    } catch (error) {
      logger.warn("[nip34-explorer] live subscriptions could not start", { error: errorMessage(error) });
      this.liveErrors = [{ pane: "live", operation: "live subscriptions", message: `Live updates unavailable: ${errorMessage(error)}` }];
      this.renderDetail();
      return;
    }
    this.liveErrors = result.errors;
    for (const handle of result.handles) {
      this.session.trackSubscription(handle);
      this.liveHandles.push(handle);
    }
    if (result.errors.length > 0) this.renderDetail();
  }

  private closeLive(): void {
    this.clearDebounced("live-refresh");
    const handles = this.liveHandles;
    this.liveHandles = [];
    for (const handle of handles) this.session.releaseSubscription(handle);
    this.liveMessage = undefined;
    this.liveErrors = [];
    this.livePendingItemIds.clear();
    this.livePendingOther = false;
    this.renderLiveBanner();
  }

  private renderLiveBanner(): void {
    if (!this.elements) return;
    const banner = this.elements.liveBanner;
    clearNode(banner);
    const count = this.livePendingItemIds.size;
    if (count === 0 && !this.livePendingOther) {
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    const label = count > 0 ? `${count} new item${count === 1 ? "" : "s"}` : "New repository activity";
    banner.appendChild(el("span", { class: "live-banner-text", text: `${label} — refresh to update` }));
    banner.appendChild(button("Refresh", {
      class: "small-btn retry-btn",
      onClick: () => this.applyLiveRefresh()
    }, { icon: "refresh", ariaLabel: "Refresh repository for new activity" }));
  }

  private applyLiveRefresh(): void {
    if (this.tornDown || !this.elements || !this.selectedCoordinate) return;
    this.livePendingItemIds.clear();
    this.livePendingOther = false;
    this.renderLiveBanner();
    this.setStatus("Refreshing repository for new activity...");
    void this.loadRepository(this.selectedCoordinate, { refresh: true, clearCache: true });
  }

  private handleLiveEvent(event: NostrEvent, token: number): void {
    if (this.tornDown || token !== this.detailRequest || !this.selectedCoordinate || !this.elements) return;
    if (this.liveKnownIds.has(event.id)) return;
    if (event.created_at < this.repositoryLoadedAt) return;
    if (event.kind === KINDS.ISSUE || event.kind === KINDS.PATCH || event.kind === KINDS.PR) {
      if (this.livePendingItemIds.size < 100) this.livePendingItemIds.add(event.id);
      else this.livePendingOther = true;
    } else {
      this.livePendingOther = true;
    }
    this.renderLiveBanner();
    const count = this.livePendingItemIds.size;
    this.setStatus(count > 0
      ? `${count} new item${count === 1 ? "" : "s"} received — use Refresh to update.`
      : "New repository activity received — use Refresh to update.");
  }

  private handleLiveClosed(reason: string, token: number): void {
    if (this.tornDown || token !== this.detailRequest) return;
    this.liveMessage = `Live updates stopped: ${reason}. Use Refresh to reload.`;
    this.setStatus(this.liveMessage, true);
    this.renderDetail();
  }

  private pruneSelection(): void {
    if (!this.shell || !this.selectedItemId) return;
    const all = [...this.shell.issues.items, ...this.shell.patches.items, ...this.shell.prs.items];
    if (!all.some((item) => item.id === this.selectedItemId)) this.selectedItemId = undefined;
  }

  private async reloadList(): Promise<void> {
    if (this.tornDown || !this.elements) return;
    const token = ++this.listRequest;
    this.listMode = "main";
    this.searchIdentifier = undefined;
    this.listLoading = true;
    this.listErrors = [];
    this.listNotices = [];
    this.renderList();
    let result: RepoListLoadResult;
    try {
      result = await loadRepoList(this.runner, { viewerPubkey: this.viewerPubkey, pins: this.pins });
    } catch (error) {
      logger.error("[nip34-explorer] repository list load threw unexpectedly", { error: errorMessage(error) });
      result = {
        items: [],
        errors: [{ pane: "list", operation: "repository list load", message: `Repository list failed: ${errorMessage(error)}` }],
        notices: []
      };
    }
    if (this.tornDown || token !== this.listRequest || !this.elements) return;
    this.listLoading = false;
    this.repos = applyFollowedAuthors(result.items, this.followedAuthors);
    this.listErrors = result.errors;
    this.listNotices = result.notices;
    this.renderList();
    this.ensureProfiles(this.collectListAuthors());
    if (result.errors.length > 0) {
      this.setStatus(`Repository list loaded with ${result.errors.length} error${result.errors.length === 1 ? "" : "s"}; see the repository pane.`, true);
    }
  }

  private async searchByIdentifier(rawIdentifier: string, clearCache: boolean): Promise<void> {
    if (this.tornDown || !this.elements) return;
    const identifier = rawIdentifier.trim();
    if (!identifier) {
      this.setStatus("Enter a repository identifier to search for.", true);
      return;
    }
    const token = ++this.listRequest;
    if (clearCache) this.runner.clearCache();
    this.listMode = "search";
    this.searchIdentifier = identifier;
    this.listLoading = true;
    this.listErrors = [];
    this.listNotices = [];
    this.renderList();
    let result;
    try {
      result = await searchReposByIdentifier(this.runner, identifier);
    } catch (error) {
      logger.error("[nip34-explorer] identifier search threw unexpectedly", { identifier, error: errorMessage(error) });
      result = {
        items: [],
        error: { pane: "search", operation: "identifier search", message: `Identifier search failed: ${errorMessage(error)}` },
        notices: [] as LoadNotice[]
      };
    }
    if (this.tornDown || token !== this.listRequest || !this.elements) return;
    this.listLoading = false;
    this.repos = applyFollowedAuthors(result.items, this.followedAuthors);
    this.listErrors = result.error ? [result.error] : [];
    this.listNotices = result.notices;
    this.rememberSearch(identifier);
    this.renderList();
    this.ensureProfiles(this.collectListAuthors());
    if (result.error) {
      this.setStatus(result.error.message, true);
    } else if (result.items.length === 0) {
      this.setStatus(`No repositories found for identifier "${identifier}".`);
    } else {
      this.setStatus(`Found ${result.items.length} repositor${result.items.length === 1 ? "y" : "ies"} for "${identifier}".`);
    }
  }

  private rememberSearch(identifier: string): void {
    const next = [identifier, ...this.recentSearches.filter((item) => item !== identifier)].slice(0, MAX_RECENT_SEARCHES);
    this.recentSearches = next;
    this.persistApp(STORAGE_KEYS.recentSearches, JSON.stringify(next));
  }

  private retryList(): void {
    if (this.listMode === "search" && this.searchIdentifier) {
      void this.searchByIdentifier(this.searchIdentifier, true);
    } else {
      void this.reloadList();
    }
  }

  private retryRepo(): void {
    if (!this.selectedCoordinate) return;
    void this.loadRepository(this.selectedCoordinate, { refresh: false, clearCache: true });
  }

  private retryActivity(): void {
    if (!this.shell) return;
    this.runner.clearCache();
    void this.loadActivity(this.shell, this.detailRequest);
  }

  private isPinned(coordinate: string): boolean {
    return this.pins.includes(coordinate);
  }

  private togglePin(): void {
    if (!this.shell) return;
    const coordinate = this.shell.coordinate;
    const wasPinned = this.isPinned(coordinate);
    const next = wasPinned
      ? this.pins.filter((pin) => pin !== coordinate)
      : normalizePinList([...this.pins, coordinate]);
    if (!wasPinned && !next.includes(coordinate)) {
      this.setStatus(`Pin limit reached (${MAX_PINS} repositories). Unpin another repository first.`, true);
      return;
    }
    this.pins = next;
    this.persistApp(STORAGE_KEYS.pinnedRepos, JSON.stringify(next));
    this.renderDetail();
    this.setStatus(wasPinned ? "Repository unpinned." : "Repository pinned.");
    if (this.listMode === "main") void this.reloadList();
  }

  private setTab(tab: ExplorerTab, focusTab = false): void {
    if (!this.elements || !this.shell) return;
    this.activeTab = EXPLORER_TABS.includes(tab) ? tab : "overview";
    this.selectedItemId = undefined;
    this.removeInstance(STORAGE_KEYS.selectedItem);
    this.clearDebounced("item-filter");
    this.persistInstance(STORAGE_KEYS.lastTab, this.activeTab);
    this.renderDetail();
    if (focusTab) {
      const tabButton = this.elements.detailContent.querySelector<HTMLElement>(`#tab-${this.activeTab}`);
      tabButton?.focus();
    }
    this.animatePanel();
  }

  private selectItem(id: string): void {
    this.selectedItemId = id;
    const coordinate = this.shell?.coordinate ?? this.selectedCoordinate;
    if (coordinate) {
      this.persistInstance(STORAGE_KEYS.selectedItem, JSON.stringify({ coordinate, itemId: id }));
    }
    this.renderDetail();
    const title = this.elements?.detailContent.querySelector<HTMLElement>("#item-title");
    if (title) {
      title.setAttribute("tabindex", "-1");
      title.focus();
    }
  }

  private backItem(): void {
    this.selectedItemId = undefined;
    this.removeInstance(STORAGE_KEYS.selectedItem);
    this.clearDebounced("item-filter");
    this.renderDetail();
    const panel = this.elements?.detailContent.querySelector<HTMLElement>(`#panel-${this.activeTab}`);
    panel?.focus();
  }

  private backToRepos(): void {
    if (!this.elements) return;
    this.saveScrollPosition();
    this.closeLive();
    this.clearDebounced("item-filter");
    this.detailRequest += 1;
    this.activityRequest += 1;
    this.selectedCoordinate = undefined;
    this.shell = undefined;
    this.activity = undefined;
    this.activityLoading = false;
    this.detailError = undefined;
    this.detailNotices = [];
    this.detailLoading = false;
    this.selectedItemId = undefined;
    this.restoreSelectedItem = undefined;
    this.liveMessage = undefined;
    this.liveErrors = [];
    this.diffCache.clear();
    this.diffCollapsed.clear();
    this.elements.wrapper.classList.remove("has-selection");
    this.removeInstance(STORAGE_KEYS.selectedRepo);
    this.removeInstance(STORAGE_KEYS.selectedItem);
    this.renderList();
    this.renderDetail();
    this.elements.repoFilter.focus();
  }

  private animateSkeletons(): void {
    this.skeletonTween?.kill();
    this.skeletonTween = undefined;
    if (!this.elements || this.prefersReducedMotion()) return;
    const nodes = Array.from(this.elements.root.querySelectorAll<HTMLElement>(".skeleton-line, .skeleton-circle, .skeleton-tab, .skeleton-panel"));
    if (nodes.length === 0) return;
    try {
      const tween = gsap.to(nodes, { opacity: 0.45, duration: 0.85, repeat: -1, yoyo: true, ease: "sine.inOut", stagger: 0.04 });
      this.skeletonTween = tween;
      this.session.trackTween(tween);
    } catch (error) {
      logger.warn("[nip34-explorer] skeleton animation failed", { error: errorMessage(error) });
    }
  }

  private animatePanel(): void {
    if (this.prefersReducedMotion()) return;
    const panel = this.elements?.detailContent.querySelector<HTMLElement>(".tab-panel");
    if (!panel) return;
    try {
      const tween = gsap.fromTo(panel, { opacity: 0, y: 4 }, { opacity: 1, y: 0, duration: 0.18, ease: "power2.out", clearProps: "opacity,transform" });
      this.session.trackTween(tween);
    } catch (error) {
      logger.warn("[nip34-explorer] panel animation failed", { error: errorMessage(error) });
    }
  }

  private prefersReducedMotion(): boolean {
    try {
      return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  }

  private scheduleDebounced(key: string, callback: () => void, ms: number): void {
    const existing = this.debouncedTimers.get(key);
    if (existing !== undefined) this.session.clearTimeout(existing);
    const timer = this.session.setTimeout(() => {
      this.debouncedTimers.delete(key);
      if (this.tornDown) return;
      callback();
    }, ms);
    this.debouncedTimers.set(key, timer);
  }

  private clearDebounced(key: string): void {
    const timer = this.debouncedTimers.get(key);
    if (timer !== undefined) {
      this.session.clearTimeout(timer);
      this.debouncedTimers.delete(key);
    }
  }

  private clearAllDebounced(): void {
    for (const timer of this.debouncedTimers.values()) this.session.clearTimeout(timer);
    this.debouncedTimers.clear();
  }

  private async copyText(text: string, label: string): Promise<void> {
    try {
      const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        this.setStatus(`Clipboard unavailable; select and copy the ${label} manually.`, true);
        return;
      }
      await clipboard.writeText(text);
      if (!this.tornDown) this.setStatus(`Copied ${label}.`);
    } catch (error) {
      logger.warn("[nip34-explorer] clipboard write failed", { label, error: errorMessage(error) });
      if (!this.tornDown) this.setStatus(`Copy failed; select and copy the ${label} manually.`, true);
    }
  }

  private async handleOpenLink(url: string, label: string): Promise<void> {
    const outcome = await openExternalLink(url, label, this.caps, logger);
    if (this.tornDown) return;
    if (outcome.ok) {
      this.setStatus(`Opened ${label}.`);
    } else {
      logger.warn("[nip34-explorer] external link could not be opened", { label, url, error: outcome.error });
      this.setStatus(outcome.error ?? `Could not open ${label}.`, true);
    }
  }

  private setStatus(message: string, isError = false): void {
    if (!this.elements) return;
    this.elements.status.textContent = message;
    this.elements.status.classList.toggle("status-error", isError);
  }

  private renderChrome(): void {
    if (!this.elements) return;
    const elements = this.elements;
    const badge = identityBadgeModel(this.caps, this.viewerPubkey);
    elements.identityBadge.textContent = badge.text;
    elements.identityBadge.title = badge.detail;
    elements.identityBadge.classList.toggle("signed-in", badge.signedIn);
    elements.identityBadge.classList.toggle("unavailable", !this.caps.identity);
    const configModel = configSourceModel(this.caps);
    elements.settingsButton.disabled = !this.caps.config;
    elements.settingsButton.title = configModel.label;
    const fallbackItems = [
      ...describeFallbacks(this.caps, this.viewerPubkey),
      storageModeModel(this.caps, this.storage.degraded).hint,
      `Active theme: ${this.theme.source === "shell" ? "shell tokens" : "fallback dark palette"}.`,
      ...this.configController.warnings.map((warning) => `Config: ${warning}`)
    ];
    clearNode(elements.fallbackList);
    for (const text of [...new Set(fallbackItems)]) {
      elements.fallbackList.appendChild(el("li", { text }));
    }
    this.renderSignedOutCallout();
    this.renderLiveBanner();
  }

  private renderSignedOutCallout(): void {
    if (!this.elements) return;
    const host = this.elements.signedOutCallout;
    clearNode(host);
    const visible = this.booted && !this.viewerPubkey && !this.signedOutDismissed;
    host.hidden = !visible;
    if (!visible) return;
    const text = this.caps.identity
      ? "Signed out — sign in to unlock kind 10018 repo follows and kind 3 following-based ranking."
      : "Identity unavailable — kind 10018 repo follows and kind 3 following-based ranking need a shell with the identity domain.";
    host.appendChild(el("p", { class: "signed-out-text", text }));
    host.appendChild(button("Dismiss", {
      class: "small-btn",
      onClick: () => {
        this.signedOutDismissed = true;
        this.persistInstance(STORAGE_KEYS.signedOutDismissed, JSON.stringify(true));
        this.renderChrome();
        this.setStatus("Dismissed signed-out notice.");
      }
    }, { ariaLabel: "Dismiss signed-out notice" }));
  }

  private renderList(): void {
    if (this.fatal || !this.elements) return;
    const elements = this.elements;
    const visible = filterRepos(this.repos, this.repoFilterText, { authorName: (pubkey) => this.profiles.get(pubkey)?.name });
    elements.listCount.textContent = this.listMode === "search" && this.searchIdentifier
      ? `${visible.length} result${visible.length === 1 ? "" : "s"} for "${this.searchIdentifier}"`
      : `${visible.length} of ${this.repos.length} repositor${this.repos.length === 1 ? "y" : "ies"}`;
    elements.repoList.setAttribute("aria-busy", this.listLoading ? "true" : "false");
    elements.listStatus.textContent = this.listLoading ? "Loading repositories..." : "";
    elements.listStatus.classList.toggle("loading", this.listLoading);

    clearNode(elements.listModeBanner);
    if (this.listMode === "search" && this.searchIdentifier) {
      elements.listModeBanner.appendChild(el("span", { class: "search-mode-label" },
        "Search: ",
        el("code", { text: this.searchIdentifier })
      ));
      elements.listModeBanner.appendChild(button("Clear search", { onClick: () => void this.reloadList(), class: "small-btn" }, { icon: "back", ariaLabel: "Clear search and show the repository list" }));
    }

    clearNode(elements.listMessages);
    if (this.listErrors.length > 0) {
      const errorBox = el("div", { class: "pane-error", role: "alert" });
      for (const error of this.listErrors) errorBox.appendChild(el("p", { text: error.message }));
      errorBox.appendChild(button("Retry", { onClick: () => this.retryList(), class: "small-btn retry-btn" }, { icon: "refresh", ariaLabel: "Retry repository list" }));
      elements.listMessages.appendChild(errorBox);
    }
    if (this.listNotices.length > 0) {
      const noticeList = el("ul", { class: "notice-list" });
      for (const notice of this.listNotices) noticeList.appendChild(el("li", { class: "notice notice-warn", text: notice.message }));
      elements.listMessages.appendChild(noticeList);
    }
    if (this.followsError) {
      elements.listMessages.appendChild(el("p", {
        class: "notice notice-warn",
        text: `Follow list unavailable (${this.followsError}); repositories by people you follow are not prioritized.`
      }));
    }

    clearNode(elements.repoList);
    if (visible.length === 0) {
      if (this.listLoading) {
        for (const skeleton of skeletonListItems(4)) elements.repoList.appendChild(skeleton);
        this.animateSkeletons();
        return;
      }
      elements.repoList.appendChild(el("li", { class: "empty-state compact" },
        el("p", { text: this.emptyListMessage(visible.length) })
      ));
      this.animateSkeletons();
      return;
    }
    for (const item of visible) elements.repoList.appendChild(this.renderRepoRow(item));
    this.animateSkeletons();
  }

  private emptyListMessage(visibleCount: number): string {
    if (this.listLoading) return "Loading repositories...";
    if (this.listMode === "search" && this.searchIdentifier) return `No repositories found for identifier "${this.searchIdentifier}".`;
    if (this.repos.length > 0 && visibleCount === 0) return "No repositories match the current filter.";
    if (this.listErrors.length > 0) return "Repository list is unavailable; check the errors above and retry.";
    if (this.viewerPubkey) return "No followed, pinned, or discovered repositories yet. Open a repository above, search by identifier, or pin one from its detail view.";
    return "No repositories discovered on the network yet. Paste an naddr or 30617:<pubkey>:<identifier> above to open one, search by identifier, or sign in to load your kind 10018 follow list.";
  }

  private renderRepoRow(item: RepoListItem): HTMLElement {
    const selected = this.selectedCoordinate === item.coordinate;
    const displayName = displayRepoName(item.name, item.identifier);
    const unnamed = isUnnamedRepo(item);
    const sparse = isSparseRepo(item);
    const badges = el("span", { class: "repo-row-badges" });
    if (item.isPrivate) badges.appendChild(el("span", { class: "badge badge-private", text: "Private" }));
    for (const source of item.sources) {
      if (source === "searched" || source === "discovered") continue;
      badges.appendChild(el("span", { class: `badge badge-source badge-source-${source}`, text: SOURCE_LABELS[source] ?? source }));
    }
    const headChildren: Child[] = [
      el("span", { class: "repo-row-name", text: displayName })
    ];
    if (badges.childElementCount > 0) headChildren.push(badges);
    const metaChildren: Child[] = [
      el("span", { class: "repo-row-author", title: item.pubkey, text: authorName(item.pubkey, this.profiles) })
    ];
    if (item.identifier !== displayName) {
      metaChildren.push(el("code", { class: "repo-row-d", title: `Repository identifier: ${item.identifier}`, text: shortIdentifier(item.identifier) }));
    }
    const bodyChildren: Child[] = [
      el("span", { class: "repo-row-head" }, ...headChildren),
      el("span", { class: "repo-row-meta" }, ...metaChildren)
    ];
    const fullDescription = item.description.trim().replace(/\s+/g, " ");
    if (fullDescription) {
      const description = fullDescription.length > 160 ? `${fullDescription.slice(0, 157).trimEnd()}…` : fullDescription;
      bodyChildren.push(el("span", { class: "repo-row-desc muted-text", text: description }));
    }
    if (item.lastStateAt !== undefined) {
      bodyChildren.push(el("span", { class: "repo-row-state muted-text", text: `State ${relativeTime(item.lastStateAt, Math.floor(Date.now() / 1000))}` }));
    }
    const content: Child[] = [
      avatarEl(item.pubkey, this.profiles),
      el("span", { class: "repo-row-body" }, ...bodyChildren)
    ];
    const rowButton = button(content, {
      onClick: () => this.openRepository(item.coordinate),
      class: `repo-row${selected ? " selected" : ""}${sparse ? " sparse" : ""}${unnamed ? " unnamed" : ""}`,
      title: item.coordinate,
      "aria-current": selected ? "true" : undefined
    });
    return el("li", { class: "repo-row-item" }, rowButton);
  }

  private renderDetail(): void {
    if (this.fatal || !this.elements) return;
    const container = this.elements.detailContent;
    if (!this.booted) {
      if (this.bootError) {
        replaceChildren(container, el("section", { class: "card detail-pending", role: "alert" }, el("p", { text: this.bootError })));
        container.removeAttribute("aria-busy");
      } else {
        replaceChildren(container, renderRepositorySkeleton("Starting NIP-34 Explorer…"));
        container.setAttribute("aria-busy", "true");
      }
      this.animateSkeletons();
      return;
    }
    if (!this.selectedCoordinate) {
      replaceChildren(container, this.renderWelcome());
      container.removeAttribute("aria-busy");
      this.animateSkeletons();
      return;
    }
    if (!this.shell) {
      const coordinate = this.selectedCoordinate;
      const breadcrumb = renderBreadcrumbTrail([
        { label: "Repositories", onClick: () => this.backToRepos(), title: "Back to repositories" },
        { label: shortCoordinate(coordinate), current: true, title: coordinate }
      ]);
      if (this.detailError) {
        const card = el("section", { class: "error-card", role: "alert" },
          breadcrumb,
          el("h2", { text: "Could not load repository" }),
          el("p", {}, "Coordinate ", el("code", { class: "wrap-code", text: coordinate })),
          el("p", { text: this.detailError.message }),
          button("Retry", { onClick: () => this.retryRepo(), class: "primary-btn retry-btn" }, { icon: "refresh", ariaLabel: "Retry repository load" })
        );
        if (this.detailNotices.length > 0) {
          const noticeList = el("ul", { class: "notice-list" });
          for (const notice of this.detailNotices) noticeList.appendChild(el("li", { class: "notice notice-warn", text: notice.message }));
          card.appendChild(noticeList);
        }
        replaceChildren(container, card);
        container.removeAttribute("aria-busy");
      } else {
        replaceChildren(container, el("div", { class: "repo-detail-wrap" }, breadcrumb, renderRepositorySkeleton("Loading repository metadata…")));
        container.setAttribute("aria-busy", "true");
      }
      this.animateSkeletons();
      return;
    }
    const content: Child[] = [];
    if (this.detailLoading) {
      content.push(el("p", { class: "sr-only", role: "status", "aria-live": "polite", text: "Refreshing repository…" }));
    }
    content.push(renderRepoDetail(this.buildSectionContext()));
    replaceChildren(container, ...content);
    if (this.detailLoading) container.setAttribute("aria-busy", "true");
    else container.removeAttribute("aria-busy");
    this.animateSkeletons();
  }

  private buildSectionContext(): SectionContext {
    const shell = this.shell!;
    return {
      shell,
      activity: this.activity,
      activityLoading: this.activityLoading,
      profiles: this.profiles,
      caps: this.caps,
      config: this.config,
      now: () => Math.floor(Date.now() / 1000),
      activeTab: this.activeTab,
      selectedItemId: this.selectedItemId,
      pinned: this.isPinned(shell.coordinate),
      liveMessage: this.liveMessage,
      liveErrors: this.liveErrors,
      detailError: this.detailError,
      diffCache: this.diffCache,
      diffView: { wrap: this.diffWrap, collapsed: this.diffCollapsed },
      getListFilter: (tab) => getListFilterForRepo(this.listFiltersByRepo, shell.coordinate, tab),
      setListFilter: (tab, filters) => {
        this.listFiltersByRepo = setListFilterForRepo(this.listFiltersByRepo, shell.coordinate, tab, filters);
        this.persistInstance(STORAGE_KEYS.listFilters, JSON.stringify(this.listFiltersByRepo));
      },
      scheduleDebounced: (key, callback, ms) => this.scheduleDebounced(key, callback, ms),
      onCopy: (text, label) => void this.copyText(text, label),
      onOpenLink: (url, label) => void this.handleOpenLink(url, label),
      onSetTab: (tab, focusTab) => this.setTab(tab, focusTab),
      onSelectItem: (id) => this.selectItem(id),
      onBackItem: () => this.backItem(),
      onTogglePin: () => this.togglePin(),
      onRetryRepo: () => this.retryRepo(),
      onRetryActivity: () => this.retryActivity(),
      onBackToRepos: () => this.backToRepos(),
      onSetDiffWrap: (wrap) => {
        this.diffWrap = wrap;
      },
      onSetFileCollapsed: (key, collapsed) => {
        if (collapsed) this.diffCollapsed.add(key);
        else this.diffCollapsed.delete(key);
      }
    };
  }

  private renderWelcome(): HTMLElement {
    const card = el("section", { class: "welcome-card card" });
    card.appendChild(el("span", { class: "eyebrow", text: "Read-only · outbox only" }));
    card.appendChild(el("h2", { class: "welcome-title", text: "Browse NIP-34 repositories" }));
    card.appendChild(el("p", { class: "welcome-lead secondary-prose", text: "Browse discovered repositories in the list, open one with its naddr or 30617:<pubkey>:<identifier> coordinate, search by a bare repository identifier, or choose a pinned repository below. All event reads go through the shell's outbox." }));
    if (this.bootError) {
      card.appendChild(el("div", { class: "pane-error", role: "alert" },
        el("p", { text: this.bootError }),
        button("Retry list", { onClick: () => void this.reloadList(), class: "small-btn retry-btn" }, { icon: "refresh", ariaLabel: "Retry loading repository list" })
      ));
    }
    const included = el("div", { class: "welcome-grid" });
    included.appendChild(el("section", { class: "card welcome-section" },
      el("h3", { text: "Included in this browser" }),
      el("ul", { class: "feature-list" },
        el("li", { text: "Repository announcements, metadata, clone/web/upstream links, hashtags, relay and Blossom hints." }),
        el("li", { text: "Confirmed maintainers with roles and active windows, plus warnings for unconfirmed announcements and ignored state." }),
        el("li", { text: "Refs from kind 30618 state: branches, tags, commit IDs, parent hints, and ref changes." }),
        el("li", { text: "Issues (1621), patches (1617) with parsed unified diffs, and pull requests (1618/1619) with updates and threads." }),
        el("li", { text: "Authorized statuses, cover notes, NIP-22 and legacy comments, same-author deletions, and search/filters." })
      )
    ));
    included.appendChild(el("section", { class: "card welcome-section" },
      el("h3", { text: "Not in v1" }),
      el("ul", { class: "feature-list" },
        el("li", { text: "Git tree, blob, and commit browsing, and private GRASP-08 access, are blocked until the shell provides binary/POST transport (Gap G1)." }),
        el("li", { text: "No write actions: creating issues or patches, changing status, commenting, or merging pull requests." }),
        el("li", { text: "No code signing or key access; identity is read-only and links open through the shell link domain." })
      )
    ));
    card.appendChild(included);
    if (this.pins.length > 0) {
      const pinBlock = el("div", { class: "welcome-shortcuts" }, el("h3", { text: "Pinned repositories" }));
      const pinList = el("div", { class: "shortcut-buttons" });
      for (const pin of this.pins.slice(0, 20)) {
        pinList.appendChild(button(shortCoordinate(pin), {
          onClick: () => this.openRepository(pin),
          class: "chip-button",
          title: pin
        }, { icon: "pin", ariaLabel: `Open pinned repository ${pin}` }));
      }
      pinBlock.appendChild(pinList);
      card.appendChild(pinBlock);
    }
    if (this.recentSearches.length > 0) {
      const searchBlock = el("div", { class: "welcome-shortcuts" }, el("h3", { text: "Recent identifier searches" }));
      const searchList = el("div", { class: "shortcut-buttons" });
      for (const search of this.recentSearches) {
        searchList.appendChild(button(search, {
          onClick: () => void this.searchByIdentifier(search, false),
          class: "chip-button",
          title: `Search for identifier ${search}`
        }, { icon: "search", ariaLabel: `Search for identifier ${search}` }));
      }
      searchBlock.appendChild(searchList);
      card.appendChild(searchBlock);
    }
    return card;
  }

  teardown(): void {
    if (this.tornDown) return;
    this.tornDown = true;
    if (this.fatal) {
      this.root.replaceChildren();
      return;
    }
    this.detailRequest += 1;
    this.listRequest += 1;
    this.activityRequest += 1;
    this.profileGeneration += 1;
    this.followsGeneration += 1;
    try { this.closeLive(); } catch (error) { logger.warn("[nip34-explorer] closing live subscriptions during teardown failed", { error }); }
    try { this.clearAllDebounced(); } catch (error) { logger.warn("[nip34-explorer] clearing timers during teardown failed", { error }); }
    try { this.configController.teardown(); } catch (error) { logger.warn("[nip34-explorer] config teardown failed", { error }); }
    try { this.identityController.teardown(); } catch (error) { logger.warn("[nip34-explorer] identity teardown failed", { error }); }
    try { this.intentController.teardown(); } catch (error) { logger.warn("[nip34-explorer] intent teardown failed", { error }); }
    try { this.theme.teardown(); } catch (error) { logger.warn("[nip34-explorer] theme teardown failed", { error }); }
    try { this.session.teardown(); } catch (error) { logger.warn("[nip34-explorer] session teardown failed", { error }); }
    this.skeletonTween?.kill();
    this.skeletonTween = undefined;
    this.liveHandles = [];
    this.repos = [];
    this.pins = [];
    this.recentSearches = [];
    this.profiles = new Map();
    this.profileRequested.clear();
    this.profileInFlight.clear();
    this.followedAuthors = new Set();
    this.followsError = undefined;
    this.diffCache.clear();
    this.diffCollapsed.clear();
    this.shell = undefined;
    this.activity = undefined;
    this.selectedCoordinate = undefined;
    this.listErrors = [];
    this.listNotices = [];
    this.detailError = undefined;
    this.detailNotices = [];
    this.selectedItemId = undefined;
    this.restoreSelectedItem = undefined;
    this.listFiltersByRepo = {};
    this.scrollPositions = {};
    this.livePendingItemIds.clear();
    this.livePendingOther = false;
    this.liveKnownIds.clear();
    this.openSuggestions = [];
    this.openSuggestionIndex = -1;
    this.openSuggestionsOpen = false;
    this.elements = undefined;
    this.root.replaceChildren();
  }
}

export function mountNip34Explorer(root: HTMLElement): ExplorerInstance {
  const app = new ExplorerApp(root);
  return {
    teardown: () => app.teardown(),
    ready: app.ready,
    element: root
  };
}

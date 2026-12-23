import { parseRepoCoordinate } from "../domain/format";
import { parseRepoOpenInput, parseStoredRecentSearches, type ParsedRepoInput } from "../domain/selectors";

export type OpenInputKind = "empty" | "naddr" | "coordinate" | "identifier" | "invalid";

export interface OpenInputStatus {
  kind: OpenInputKind;
  label: string;
  message: string;
  error?: string;
  parsed?: ParsedRepoInput;
}

/** Classify the smart open/search input and produce inline accessible feedback. */
export function describeOpenInput(raw: string): OpenInputStatus {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      kind: "empty",
      label: "Ready",
      message: "Enter an naddr, 30617:<pubkey>:<identifier>, or a bare repository identifier."
    };
  }
  const parsed = parseRepoOpenInput(trimmed);
  if (parsed.kind === "naddr") {
    return {
      kind: "naddr",
      label: "Repository address (naddr)",
      message: `Detected naddr for ${parsed.identifier ?? "repository"} — Enter opens it directly.`,
      parsed
    };
  }
  if (parsed.kind === "coordinate") {
    return {
      kind: "coordinate",
      label: "Repository coordinate",
      message: `Detected repository coordinate for ${parsed.identifier ?? "repository"} — Enter opens it directly.`,
      parsed
    };
  }
  if (parsed.kind === "identifier") {
    return {
      kind: "identifier",
      label: "Bare identifier",
      message: `Detected bare identifier "${parsed.identifier ?? trimmed}" — Enter searches repositories by identifier.`,
      parsed
    };
  }
  return {
    kind: "invalid",
    label: "Invalid input",
    message: parsed.error ?? "Invalid repository input.",
    error: parsed.error ?? "Invalid repository input.",
    parsed
  };
}

export type OpenSubmitPlan =
  | { action: "open"; coordinate: string }
  | { action: "search"; identifier: string }
  | { action: "invalid"; error: string };

/** Map one smart-input submission to its open/search/invalid result. */
export function planOpenSubmit(raw: string): OpenSubmitPlan {
  const trimmed = raw.trim();
  if (!trimmed) return { action: "invalid", error: "Enter an naddr, repository coordinate, or identifier." };
  const parsed = parseRepoOpenInput(trimmed);
  if (parsed.kind === "coordinate" || parsed.kind === "naddr") {
    if (!parsed.coordinate) return { action: "invalid", error: parsed.error ?? "Invalid repository address." };
    return { action: "open", coordinate: parsed.coordinate };
  }
  if (parsed.kind === "identifier") {
    return { action: "search", identifier: parsed.identifier ?? trimmed };
  }
  return { action: "invalid", error: parsed.error ?? "Invalid repository input." };
}

export type SuggestionKind = "recent" | "pinned" | "repo";
export type SuggestionAction =
  | { type: "open"; coordinate: string }
  | { type: "search"; identifier: string };

export interface OpenSuggestion {
  id: string;
  kind: SuggestionKind;
  label: string;
  detail: string;
  action: SuggestionAction;
}

export interface SuggestionInput {
  raw: string;
  recentSearches: readonly string[];
  pins: readonly string[];
  repos: readonly { coordinate: string; identifier: string; name: string; pubkey: string; description?: string }[];
  authorName?: (pubkey: string) => string | undefined;
  limit?: number;
}

export const MAX_OPEN_SUGGESTIONS = 8;

/** Validate recent identifier searches through existing storage and smart-input parsing. */
export function validatedRecentSearches(values: readonly string[]): string[] {
  return parseStoredRecentSearches(JSON.stringify(values)).filter((value) => parseRepoOpenInput(value).kind === "identifier");
}

function shortCoordinate(coordinate: string): string {
  const parsed = parseRepoCoordinate(coordinate);
  if (!parsed) return coordinate;
  return `${parsed.pubkey.slice(0, 8)}…${parsed.pubkey.slice(-6)}:${parsed.identifier}`;
}

/** Build the bounded open/search suggestion combobox model. */
export function buildOpenSuggestions(input: SuggestionInput): OpenSuggestion[] {
  const limit = Math.min(MAX_OPEN_SUGGESTIONS, Math.max(1, Math.trunc(input.limit ?? MAX_OPEN_SUGGESTIONS)));
  const raw = input.raw.trim();
  const needle = raw.toLowerCase();
  const suggestions: OpenSuggestion[] = [];
  const seen = new Set<string>();
  const push = (suggestion: OpenSuggestion): void => {
    if (suggestions.length >= limit) return;
    const key = `${suggestion.kind}:${suggestion.label}:${suggestion.action.type === "open" ? suggestion.action.coordinate : suggestion.action.identifier}`;
    if (seen.has(key)) return;
    seen.add(key);
    suggestions.push(suggestion);
  };

  for (const search of validatedRecentSearches(input.recentSearches)) {
    if (needle && !search.toLowerCase().includes(needle)) continue;
    push({
      id: `recent-${search}`,
      kind: "recent",
      label: search,
      detail: "Recent identifier search",
      action: { type: "search", identifier: search }
    });
  }

  for (const pinRaw of input.pins) {
    const parsed = parseRepoCoordinate(pinRaw);
    if (!parsed) continue;
    if (needle && !`${parsed.identifier} ${parsed.pubkey} ${parsed.raw}`.toLowerCase().includes(needle)) continue;
    push({
      id: `pin-${parsed.raw}`,
      kind: "pinned",
      label: parsed.identifier,
      detail: `Pinned · ${shortCoordinate(parsed.raw)}`,
      action: { type: "open", coordinate: parsed.raw }
    });
  }

  if (needle) {
    for (const repo of input.repos) {
      if (suggestions.length >= limit) break;
      const haystack = [repo.name, repo.identifier, repo.pubkey, repo.coordinate, repo.description ?? "", input.authorName?.(repo.pubkey) ?? ""].join("\n").toLowerCase();
      if (!haystack.includes(needle)) continue;
      push({
        id: `repo-${repo.coordinate}`,
        kind: "repo",
        label: repo.name.trim() || repo.identifier,
        detail: `Repository · ${input.authorName?.(repo.pubkey) ?? shortCoordinate(repo.coordinate)}`,
        action: { type: "open", coordinate: repo.coordinate }
      });
    }
  }
  return suggestions;
}

export interface SuggestionKeyState {
  open: boolean;
  activeIndex: number;
  count: number;
}

export interface SuggestionKeyOutcome {
  handled: boolean;
  state: SuggestionKeyState;
  commit?: "active";
  close?: boolean;
}

export function nextSuggestionIndex(current: number, delta: number, count: number): number {
  if (count <= 0) return -1;
  if (current < 0) return delta > 0 ? 0 : count - 1;
  return ((current + delta) % count + count) % count;
}

/**
 * Pure keyboard reducer for the suggestion combobox. Arrow keys move the active
 * option, Escape closes it, and Enter commits the active option when one is
 * selected (otherwise it is left unhandled so the input submits normally).
 */
export function reduceSuggestionKey(key: string, state: SuggestionKeyState): SuggestionKeyOutcome {
  if (key === "ArrowDown") {
    if (state.count <= 0) return { handled: true, state: { ...state, open: false, activeIndex: -1 } };
    return { handled: true, state: { ...state, open: true, activeIndex: nextSuggestionIndex(state.activeIndex, 1, state.count) } };
  }
  if (key === "ArrowUp") {
    if (state.count <= 0) return { handled: true, state: { ...state, open: false, activeIndex: -1 } };
    return { handled: true, state: { ...state, open: true, activeIndex: nextSuggestionIndex(state.activeIndex, -1, state.count) } };
  }
  if (key === "Enter") {
    if (state.open && state.activeIndex >= 0 && state.activeIndex < state.count) {
      return { handled: true, state, commit: "active" };
    }
    return { handled: false, state };
  }
  if (key === "Escape") {
    if (!state.open && state.activeIndex < 0) return { handled: false, state };
    return { handled: true, state: { ...state, open: false, activeIndex: -1 }, close: true };
  }
  return { handled: false, state };
}

import type { PaletteGroupId, PaletteItem } from "./palette-model.js";
import { paletteOptionId } from "./palette-model.js";

export interface PaletteGroupRender {
  readonly id: PaletteGroupId;
  readonly label: string;
  readonly items: readonly PaletteItem[];
  readonly action?: { readonly label: string; readonly ariaLabel: string; readonly onActivate: () => void };
}

export interface PaletteViewElements {
  readonly form: HTMLFormElement;
  readonly input: HTMLInputElement;
  readonly listbox: HTMLElement;
  readonly live: HTMLElement;
}

export interface PaletteViewOptions {
  readonly elements: PaletteViewElements;
  readonly onActivate: (item: PaletteItem) => void;
  readonly onSubmitCoordinate: () => void;
}

export interface PaletteView {
  update(groups: readonly PaletteGroupRender[], error?: string): void;
  setExpanded(expanded: boolean): void;
  adjustedGroups(groups: readonly PaletteGroupRender[]): readonly PaletteGroupRender[];
  moveActive(delta: number): void;
  activateActive(): boolean;
  getActiveItem(): PaletteItem | undefined;
  announce(message: string): void;
  reset(): void;
  refreshRoving(): void;
}

const makeIcon = (item: PaletteItem): HTMLElement => {
  const icon = document.createElement("span");
  icon.className = "palette-option-icon";
  icon.setAttribute("aria-hidden", "true");
  if (item.iconUrl && /^data:image\//i.test(item.iconUrl)) {
    const image = document.createElement("img");
    image.alt = "";
    image.src = item.iconUrl;
    image.addEventListener("error", () => {
      image.remove();
      icon.textContent = item.initial ?? item.label.slice(0, 1).toUpperCase();
    });
    icon.append(image);
  } else {
    icon.textContent = item.initial ?? item.label.slice(0, 1).toUpperCase();
  }
  return icon;
};

export const createPaletteView = (options: PaletteViewOptions): PaletteView => {
  const { input, listbox, live } = options.elements;
  let groups: readonly PaletteGroupRender[] = [];
  let optionsById = new Map<string, HTMLElement>();
  let activeItemId: string | undefined;
  let errorMessage: string | undefined;
  let expanded = false;

  const flatItems = (): readonly PaletteItem[] => groups.flatMap((group) => group.items);

  const setActiveById = (id: string | undefined, scroll = false): void => {
    activeItemId = id;
    for (const [optionId, element] of optionsById) {
      const selected = optionId === id;
      element.setAttribute("aria-selected", String(selected));
      element.classList.toggle("is-active", selected);
      if (selected && scroll) element.scrollIntoView({ block: "nearest" });
    }
    if (id) input.setAttribute("aria-activedescendant", id);
    else input.removeAttribute("aria-activedescendant");
  };

  const activateById = (id: string): boolean => {
    const item = flatItems().find((candidate) => paletteOptionId(candidate.id) === id);
    if (!item) return false;
    setActiveById(id);
    options.onActivate(item);
    return true;
  };

  const render = (): void => {
    optionsById = new Map();
    const previousId = activeItemId;
    listbox.replaceChildren();
    if (errorMessage) {
      const error = document.createElement("p");
      error.className = "palette-error";
      error.setAttribute("role", "alert");
      error.textContent = errorMessage;
      listbox.append(error);
    }
    if (groups.length === 0 && !errorMessage) {
      const empty = document.createElement("p");
      empty.className = "palette-empty";
      empty.textContent = input.value.trim().length > 0
        ? "No matching windows, apps, or actions. Press Enter to open as a Napplet coordinate."
        : "No open windows, installed apps, or actions available yet.";
      listbox.append(empty);
    }
    for (const group of groups) {
      const groupElement = document.createElement("div");
      groupElement.className = "palette-group";
      groupElement.setAttribute("role", "group");
      const headingId = "palette-group-" + group.id;
      groupElement.setAttribute("aria-labelledby", headingId);
      const header = document.createElement("div");
      header.className = "palette-group-header";
      const heading = document.createElement("span");
      heading.id = headingId;
      heading.className = "palette-group-label";
      heading.textContent = group.label;
      header.append(heading);
      if (group.action) {
        const action = document.createElement("button");
        action.type = "button";
        action.className = "palette-group-action";
        action.textContent = group.action.label;
        action.setAttribute("aria-label", group.action.ariaLabel);
        action.addEventListener("click", (event) => {
          event.stopPropagation();
          group.action?.onActivate();
        });
        header.append(action);
      }
      groupElement.append(header);
      const itemsContainer = document.createElement("div");
      itemsContainer.className = "palette-group-items";
      itemsContainer.setAttribute("role", "presentation");
      for (const item of group.items) {
        const id = paletteOptionId(item.id);
        const option = document.createElement("div");
        option.id = id;
        option.className = "palette-option";
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        option.tabIndex = -1;
        option.append(makeIcon(item));
        const text = document.createElement("span");
        text.className = "palette-option-text";
        const label = document.createElement("span");
        label.className = "palette-option-label";
        label.textContent = item.label;
        text.append(label);
        if (item.description) {
          const description = document.createElement("span");
          description.className = "palette-option-description";
          description.textContent = item.description;
          text.append(description);
        }
        option.append(text);
        if (item.hint) {
          const hint = document.createElement("span");
          hint.className = "palette-option-hint";
          hint.textContent = item.hint;
          option.append(hint);
        }
        option.addEventListener("pointerenter", () => setActiveById(id));
        option.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          activateById(id);
        });
        optionsById.set(id, option);
        itemsContainer.append(option);
      }
      groupElement.append(itemsContainer);
      listbox.append(groupElement);
    }
    const flat = flatItems();
    const current = flat.find((item) => paletteOptionId(item.id) === previousId);
    setActiveById(current ? paletteOptionId(current.id) : flat[0] ? paletteOptionId(flat[0].id) : undefined);
    if (expanded) {
      const count = flat.length;
      const message = errorMessage
        ?? (count === 0 ? "No results." : count + " result" + (count === 1 ? "" : "s") + " available.");
      live.textContent = message;
    }
  };

  const inputKeydown = (event: KeyboardEvent): void => {
    if (!expanded) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
      return;
    }
    if (event.key === "Enter") {
      if (activeItemId) {
        event.preventDefault();
        event.stopPropagation();
        activateById(activeItemId);
        return;
      }
      if (input.value.trim().length > 0) {
        event.preventDefault();
        event.stopPropagation();
        options.onSubmitCoordinate();
      }
    }
  };

  const moveActive = (delta: number): void => {
    const flat = flatItems();
    if (flat.length === 0) {
      setActiveById(undefined);
      return;
    }
    const currentIndex = flat.findIndex((item) => paletteOptionId(item.id) === activeItemId);
    const nextIndex = currentIndex === -1
      ? (delta >= 0 ? 0 : flat.length - 1)
      : (currentIndex + delta + flat.length) % flat.length;
    const next = flat[nextIndex];
    if (next) setActiveById(paletteOptionId(next.id), true);
  };

  listbox.addEventListener("mousedown", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(".palette-option")) event.preventDefault();
  });
  input.addEventListener("keydown", inputKeydown);

  return {
    update(nextGroups, error) {
      groups = nextGroups;
      errorMessage = error;
      render();
    },
    setExpanded(nextExpanded) {
      expanded = nextExpanded;
      input.setAttribute("aria-expanded", String(expanded));
      listbox.hidden = !expanded;
      if (!expanded) setActiveById(undefined);
    },
    adjustedGroups(nextGroups) {
      groups = nextGroups;
      return groups;
    },
    moveActive,
    activateActive() {
      if (!activeItemId) return false;
      return activateById(activeItemId);
    },
    getActiveItem() {
      return flatItems().find((item) => paletteOptionId(item.id) === activeItemId);
    },
    announce(message) {
      live.textContent = message;
    },
    reset() {
      groups = [];
      errorMessage = undefined;
      setActiveById(undefined);
      listbox.replaceChildren();
    },
    refreshRoving() {
      setActiveById(activeItemId);
    }
  };
};

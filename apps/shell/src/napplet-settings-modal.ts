import { gsap } from "gsap";
import type { ConfigValues } from "@napplet/nap/config/types";

export interface NappletSettingsModalOptions {
  readonly title: string;
  readonly schema: Record<string, unknown>;
  readonly values: ConfigValues;
  readonly section?: string;
  readonly commit: (values: ConfigValues) => ConfigValues;
  readonly reducedMotion?: boolean;
}

export type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const propertySchema = (schema: JsonRecord, key: string): JsonRecord => {
  const properties = schema.properties;
  if (!isRecord(properties) || !isRecord(properties[key])) return {};
  return properties[key] as JsonRecord;
};

const sectionName = (schema: JsonRecord): string =>
  typeof schema["x-napplet-section"] === "string" ? schema["x-napplet-section"] as string : "";

const orderValue = (schema: JsonRecord): number | undefined => {
  const value = schema["x-napplet-order"];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
};

export const sortedPropertyKeys = (schema: JsonRecord): string[] => {
  const properties = schema.properties;
  if (!isRecord(properties)) return [];
  return Object.keys(properties).sort((left, right) => {
    const a = orderValue(propertySchema(schema, left));
    const b = orderValue(propertySchema(schema, right));
    if (a !== undefined && b !== undefined && a !== b) return a - b;
    if (a !== undefined && b === undefined) return -1;
    if (a === undefined && b !== undefined) return 1;
    return left.localeCompare(right);
  });
};

const schemaType = (schema: JsonRecord): string =>
  typeof schema.type === "string" ? schema.type : Array.isArray(schema.type) ? String(schema.type[0]) : "string";

export type SettingsControlKind = "group" | "select" | "checkbox" | "number" | "textarea" | "text";

export const isSecretSetting = (schema: JsonRecord): boolean => schema["x-napplet-secret"] === true;

export const settingsControlKind = (schema: JsonRecord): SettingsControlKind => {
  const type = schemaType(schema);
  if (type === "object") return "group";
  if (Array.isArray(schema.enum)) return "select";
  if (type === "boolean") return "checkbox";
  if (type === "number" || type === "integer") return "number";
  if (type === "array") return "textarea";
  return "text";
};

export const settingsTextInputType = (schema: JsonRecord): string => {
  if (isSecretSetting(schema)) return "password";
  if (typeof schema.format === "string") {
    if (schema.format === "email") return "email";
    if (schema.format === "uri") return "url";
    if (schema.format === "date") return "date";
    if (schema.format === "date-time") return "datetime-local";
    if (schema.format === "color") return "color";
  }
  return "text";
};

export const settingsInitialTextValue = (schema: JsonRecord, current: unknown): string =>
  !isSecretSetting(schema) && typeof current === "string" ? current : "";

export const nappletSettingsSections = (
  schema: JsonRecord,
  requestedSection?: string
): Array<{ section: string; keys: string[] }> => {
  const sections = new Map<string, string[]>();
  for (const key of sortedPropertyKeys(schema)) {
    const section = sectionName(propertySchema(schema, key));
    const list = sections.get(section) ?? [];
    list.push(key);
    sections.set(section, list);
  }
  const entries = [...sections.entries()].map(([section, keys]) => ({ section, keys }));
  if (requestedSection === undefined) return entries;
  const match = entries.find((entry) => entry.section === requestedSection);
  return match ? [match] : entries;
};

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const cloneValues = (values: ConfigValues): JsonRecord => JSON.parse(JSON.stringify(values ?? {})) as JsonRecord;

const deleteAt = (root: JsonRecord, path: readonly string[], key: string): void => {
  let target = root;
  for (const part of path) {
    if (!isRecord(target[part])) return;
    target = target[part] as JsonRecord;
  }
  delete target[key];
};

const setAt = (root: JsonRecord, path: readonly string[], key: string, value: unknown): void => {
  let target = root;
  for (const part of path) {
    if (!isRecord(target[part])) target[part] = {};
    target = target[part] as JsonRecord;
  }
  if (value === undefined) delete target[key];
  else target[key] = value;
};

const getAt = (root: JsonRecord, path: readonly string[], key: string): unknown => {
  let target: unknown = root;
  for (const part of path) {
    if (!isRecord(target)) return undefined;
    target = target[part];
  }
  return isRecord(target) ? target[key] : undefined;
};

export function openNappletSettingsModal(options: NappletSettingsModalOptions): () => void {
  const reducedMotion = options.reducedMotion ?? window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const overlay = element("div", "napplet-settings-overlay");
  const dialog = element("div", "napplet-settings-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-label", `${options.title} settings`);
  const header = element("header", "napplet-settings-header");
  header.append(element("h2", undefined, `${options.title} settings`));
  const closeButton = element("button", "napplet-settings-close", "Close");
  closeButton.type = "button";
  header.append(closeButton);
  const body = element("div", "napplet-settings-fields");
  const status = element("p", "napplet-settings-status");
  status.setAttribute("role", "status");
  const footer = element("footer", "napplet-settings-footer");
  const saveButton = element("button", "napplet-settings-save", "Save");
  saveButton.type = "submit";
  const cancelButton = element("button", "napplet-settings-cancel", "Cancel");
  cancelButton.type = "button";
  footer.append(saveButton, cancelButton);
  const form = element("form", "napplet-settings-form");
  form.append(body, status, footer);
  dialog.append(header, form);
  overlay.append(dialog);
  document.body.append(overlay);

  const value = cloneValues(options.values);
  const fieldValidators: Array<() => string | undefined> = [];
  let closed = false;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let lastCommitted = JSON.stringify(value);

  const close = (): void => {
    if (closed) return;
    closed = true;
    if (debounce !== undefined) clearTimeout(debounce);
    document.removeEventListener("keydown", onKeydown);
    if (reducedMotion) { overlay.remove(); return; }
    gsap.to(dialog, {
      autoAlpha: 0, y: 8, duration: 0.14, ease: "power2.in",
      onComplete: () => overlay.remove()
    });
  };
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") { event.preventDefault(); close(); }
  };
  document.addEventListener("keydown", onKeydown);
  closeButton.addEventListener("click", close);
  cancelButton.addEventListener("click", close);
  overlay.addEventListener("click", (event) => { if (event.target === overlay) close(); });

  const commitNow = (): boolean => {
    for (const validate of fieldValidators) {
      const error = validate();
      if (error) { status.textContent = error; status.dataset.state = "error"; return false; }
    }
    try {
      const serialized = JSON.stringify(value);
      if (serialized === lastCommitted) { status.textContent = ""; return true; }
      options.commit(value as ConfigValues);
      lastCommitted = serialized;
      status.textContent = "Saved."; status.dataset.state = "success";
      return true;
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "Settings could not be saved.";
      status.dataset.state = "error";
      return false;
    }
  };
  const scheduleCommit = (): void => {
    if (debounce !== undefined) clearTimeout(debounce);
    debounce = setTimeout(() => { debounce = undefined; commitNow(); }, 100);
  };

  const renderField = (container: HTMLElement, schema: JsonRecord, path: readonly string[], key: string): void => {
    const current = getAt(value, path, key);
    const secret = isSecretSetting(schema);
    const wrapper = element("div", "napplet-settings-field");
    const label = element("label", "napplet-settings-label");
    const labelText = typeof schema.title === "string" ? schema.title : key;
    label.append(document.createTextNode(labelText));
    const inputId = `napplet-setting-${Math.random().toString(36).slice(2)}`;
    const inputHost = element("div", "napplet-settings-control");
    const type = schemaType(schema);
    const control = settingsControlKind(schema);
    const editable = () => { scheduleCommit(); };

    if (control === "group") {
      const group = element("fieldset", "napplet-settings-group");
      group.append(element("legend", undefined, labelText));
      const nested = sortedPropertyKeys(schema);
      for (const childKey of nested) {
        renderField(group, propertySchema(schema, childKey), [...path, key], childKey);
      }
      wrapper.append(group);
      container.append(wrapper);
      return;
    }
    label.htmlFor = inputId;
    let input: HTMLElement;
    if (control === "select") {
      const select = element("select");
      select.id = inputId;
      const enumValues: unknown[] = Array.isArray(schema.enum) ? schema.enum : [];
      enumValues.forEach((entryValue) => {
        const option = element("option", undefined, typeof entryValue === "string" ? entryValue : JSON.stringify(entryValue));
        option.value = JSON.stringify(entryValue);
        select.append(option);
      });
      if (current !== undefined) select.value = JSON.stringify(current);
      select.addEventListener("change", () => {
        try { setAt(value, path, key, JSON.parse(select.value)); } catch { /* keep prior */ }
        editable();
      });
      input = select;
    } else if (control === "checkbox") {
      const checkbox = element("input");
      checkbox.type = "checkbox";
      checkbox.id = inputId;
      checkbox.checked = current === true;
      checkbox.addEventListener("change", () => { setAt(value, path, key, checkbox.checked); editable(); });
      input = checkbox;
    } else if (control === "number") {
      const number = element("input");
      number.type = "number";
      number.id = inputId;
      number.step = type === "integer" ? "1" : "any";
      if (typeof schema.minimum === "number") number.min = String(schema.minimum);
      if (typeof schema.maximum === "number") number.max = String(schema.maximum);
      if (typeof current === "number") number.value = String(current);
      number.addEventListener("input", () => {
        if (number.value.trim() === "") { setAt(value, path, key, undefined); scheduleCommit(); return; }
        const parsed = Number(number.value);
        if (Number.isFinite(parsed)) setAt(value, path, key, parsed);
        editable();
      });
      fieldValidators.push(() => {
        const candidate = getAt(value, path, key);
        if (candidate === undefined) return undefined;
        if (typeof candidate !== "number" || !Number.isFinite(candidate)) return `${labelText} must be a number`;
        if (type === "integer" && !Number.isInteger(candidate)) return `${labelText} must be an integer`;
        if (typeof schema.minimum === "number" && candidate < schema.minimum) return `${labelText} must be at least ${schema.minimum}`;
        if (typeof schema.maximum === "number" && candidate > schema.maximum) return `${labelText} must be at most ${schema.maximum}`;
        return undefined;
      });
      input = number;
    } else if (control === "textarea") {
      const textarea = element("textarea");
      textarea.id = inputId;
      textarea.rows = 3;
      textarea.value = current === undefined ? "" : JSON.stringify(current);
      textarea.addEventListener("input", () => {
        if (textarea.value.trim() === "") { setAt(value, path, key, undefined); scheduleCommit(); return; }
        try {
          const parsed: unknown = JSON.parse(textarea.value);
          if (Array.isArray(parsed)) { setAt(value, path, key, parsed); editable(); }
        } catch { /* keep prior until valid JSON */ }
      });
      fieldValidators.push(() => {
        const raw = textarea.value.trim();
        if (raw === "") return undefined;
        try {
          const parsed: unknown = JSON.parse(raw);
          if (!Array.isArray(parsed)) return `${labelText} must be a JSON array`;
          if (typeof schema.minItems === "number" && parsed.length < schema.minItems) return `${labelText} needs at least ${schema.minItems} items`;
          if (typeof schema.maxItems === "number" && parsed.length > schema.maxItems) return `${labelText} allows at most ${schema.maxItems} items`;
          return undefined;
        } catch { return `${labelText} is not valid JSON`; }
      });
      input = textarea;
    } else {
      const text = element("input");
      text.id = inputId;
      text.type = settingsTextInputType(schema);
      if (secret) text.autocomplete = "off";
      if (typeof schema.minLength === "number") text.minLength = schema.minLength;
      if (typeof schema.maxLength === "number") text.maxLength = schema.maxLength;
      text.value = settingsInitialTextValue(schema, current);
      if (secret && current === undefined) text.placeholder = "Not set - leave blank to omit";
      text.addEventListener("input", () => {
        if (secret) {
          if (text.value === "") setAt(value, path, key, undefined);
          else setAt(value, path, key, text.value);
        } else {
          setAt(value, path, key, text.value === "" ? undefined : text.value);
        }
        editable();
      });
      fieldValidators.push(() => {
        const candidate = getAt(value, path, key);
        if (typeof candidate !== "string") return undefined;
        if (typeof schema.minLength === "number" && candidate.length < schema.minLength) return `${labelText} must be at least ${schema.minLength} characters`;
        if (typeof schema.maxLength === "number" && candidate.length > schema.maxLength) return `${labelText} must be at most ${schema.maxLength} characters`;
        return undefined;
      });
      input = text;
    }
    inputHost.append(input);
    label.append(inputHost);
    wrapper.append(label);
    const description = typeof schema.markdownDescription === "string"
      ? schema.markdownDescription
      : typeof schema.description === "string" ? schema.description : undefined;
    if (description) wrapper.append(element("p", "napplet-settings-description", description));
    if (typeof schema.deprecationMessage === "string" && schema.deprecationMessage) {
      wrapper.append(element("p", "napplet-settings-deprecation", schema.deprecationMessage));
    }
    container.append(wrapper);
  };

  const settingsSections = nappletSettingsSections(options.schema, options.section);
  for (const { section, keys } of settingsSections) {
    if (keys.length === 0) continue;
    const group = element("section", "napplet-settings-section");
    if (section) group.append(element("h3", undefined, section));
    for (const key of keys) {
      renderField(group, propertySchema(options.schema, key), [], key);
    }
    body.append(group);
  }
  if (settingsSections.length === 0) {
    body.append(element("p", "napplet-settings-empty", "This napplet has no configurable settings."));
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (debounce !== undefined) { clearTimeout(debounce); debounce = undefined; }
    if (commitNow()) close();
  });

  if (!reducedMotion) {
    gsap.fromTo(dialog,
      { autoAlpha: 0, y: -12, scale: 0.98 },
      { autoAlpha: 1, y: 0, scale: 1, duration: 0.24, ease: "power3.out" });
  }
  const firstInput = dialog.querySelector<HTMLElement>("input, select, textarea, button");
  firstInput?.focus();
  return close;
}

export type Child = Node | string | number | null | undefined | false;

export type Attrs = Record<string, unknown>;

export function appendChildren(parent: Node, children: readonly Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === "string" || typeof child === "number") {
      parent.appendChild(document.createTextNode(String(child)));
    } else {
      parent.appendChild(child);
    }
  }
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") {
      node.className = String(value);
      continue;
    }
    if (key === "text") {
      node.textContent = String(value);
      continue;
    }
    if (key === "htmlFor") {
      node.setAttribute("for", String(value));
      continue;
    }
    if (key === "value" && "value" in node) {
      (node as HTMLInputElement | HTMLSelectElement).value = String(value);
      node.setAttribute("value", String(value));
      continue;
    }
    if (key.startsWith("on") && key.length > 2 && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
      continue;
    }
    if (value === true) {
      node.setAttribute(key, "");
      continue;
    }
    node.setAttribute(key, String(value));
  }
  appendChildren(node, children);
  return node;
}

export function clearNode(node: Node): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function replaceChildren(node: Node, ...children: Child[]): void {
  clearNode(node);
  appendChildren(node, children);
}

const SVG_NS = "http://www.w3.org/2000/svg";
const ICON_PATHS: Record<string, string> = {
  search: "M7 1.8a5.2 5.2 0 1 0 0 10.4A5.2 5.2 0 0 0 7 1.8ZM11 11l3.2 3.2",
  refresh: "M13 6.2a5.2 5.2 0 1 0 .2 3.1M13 2.4V6.2H9.2",
  settings: "M8 5.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2ZM8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1",
  back: "M9.5 3.5L5 8l4.5 4.5",
  pin: "M6 2.5h4l-.7 3.2 1.7 1.8H5l1.7-1.8L6 2.5ZM8 7.5V14",
  external: "M9 2.5h4.5V7M13.5 2.5L7 9M6 3.5H3.5v9h9V10",
  copy: "M5.5 5.5h7v7h-7zM3.5 10.5v-7h7",
  check: "M3 8.2l3 3 7-7"
};

export function icon(name: keyof typeof ICON_PATHS, className = "icon"): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", ICON_PATHS[name] ?? "");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.6");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  return svg;
}

export function button(label: string | Child[], attrs: Attrs = {}, options: { icon?: keyof typeof ICON_PATHS; className?: string; ariaLabel?: string } = {}): HTMLButtonElement {
  const attrClass = typeof attrs.class === "string" ? attrs.class : "";
  const classes = ["btn", attrClass, options.className].filter(Boolean).join(" ");
  const node = el("button", { type: "button", ...attrs, class: classes });
  if (options.icon) node.appendChild(icon(options.icon));
  if (Array.isArray(label)) appendChildren(node, label);
  else if (label) node.appendChild(el("span", { class: "btn-label", text: String(label) }));
  if (options.ariaLabel) node.setAttribute("aria-label", options.ariaLabel);
  else if (typeof label === "string" && options.icon) node.setAttribute("aria-label", label);
  return node;
}

export function safeIsoTime(timestampSec: number): string | undefined {
  if (!Number.isFinite(timestampSec) || timestampSec < 0) return undefined;
  const date = new Date(timestampSec * 1000);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

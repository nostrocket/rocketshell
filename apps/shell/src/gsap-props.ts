import { gsap } from "gsap";

interface ClearTarget {
  hidden?: boolean;
  isConnected?: boolean;
  getClientRects?: () => ArrayLike<unknown>;
  style: { removeProperty?: (property: string) => void };
  _gsap?: { uncache?: boolean | number };
}

const TRANSFORM_PROPERTIES = new Set([
  "transform", "translate", "rotate", "scale",
  "x", "y", "scaleX", "scaleY", "rotation", "rotationX", "rotationY", "skewX", "skewY"
]);

const canUseGsapClear = (element: ClearTarget): boolean => {
  if (element.hidden) return false;
  if (element.isConnected === false) return false;
  if (typeof element.getClientRects === "function" && element.getClientRects().length === 0) return false;
  return true;
};

const toCssProperty = (name: string): string =>
  name.replace(/[A-Z]/g, (character) => `-${character.toLowerCase()}`);

const clearWithoutMeasurement = (element: ClearTarget, names: readonly string[]): void => {
  let clearsTransform = false;
  for (const name of names) {
    if (name === "transformOrigin" || name === "transform-origin") {
      element.style.removeProperty?.("transform-origin");
    } else if (TRANSFORM_PROPERTIES.has(name)) {
      clearsTransform = true;
    } else {
      element.style.removeProperty?.(toCssProperty(name));
    }
  }
  if (!clearsTransform) return;
  for (const property of ["transform", "translate", "rotate", "scale"]) {
    element.style.removeProperty?.(property);
  }
  if (element._gsap) element._gsap.uncache = 1;
};

/**
 * Clears GSAP inline properties without measuring hidden elements. GSAP normally
 * measures transforms by temporarily appending a display:none target to <html>,
 * which reparents window articles and reloads their sandboxed iframes.
 */
export const clearGsapProps = (elements: readonly ClearTarget[], props: string): void => {
  if (elements.length === 0) return;
  const names = props.split(",").map((name) => name.trim()).filter(Boolean);
  const rendered: ClearTarget[] = [];
  for (const element of elements) {
    if (canUseGsapClear(element)) rendered.push(element);
    else clearWithoutMeasurement(element, names);
  }
  if (rendered.length === 1) {
    gsap.set(rendered[0] as unknown as Element, { clearProps: props });
  } else if (rendered.length > 1) {
    gsap.set(rendered as unknown as Element[], { clearProps: props });
  }
};

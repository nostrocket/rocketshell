import type { NostrEvent } from "./state";
import { validateStateEvent } from "./state";
import { parseRocketCoordinate } from "./coordinates";

type Subscription = { on(type: "event", callback: (result: { event: NostrEvent }) => void): void; on(type: "closed", callback: (reason?: unknown) => void): void; close(): void };
type Subscribe = (filters: Record<string, unknown>[], options: Record<string, unknown>) => Subscription;

export function firstMatchingState(subscribe: Subscribe, coordinate: string, relays: string[], timeoutMs = 8000, signal?: AbortSignal): Promise<NostrEvent> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let author: string;
    let identifier: string;
    try {
      ({ author, identifier } = parseRocketCoordinate(coordinate));
    } catch (error) {
      reject(error);
      return;
    }
    const abortError = () => {
      const reason = signal?.reason;
      if (reason instanceof Error) return reason;
      const error = new Error(typeof reason === "string" ? reason : "Rocket state load aborted.");
      error.name = "AbortError";
      return error;
    };
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const options: Record<string, unknown> = { authors: [author], limit: 1, timeoutMs };
    if (relays.length) options.relays = relays;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let subscription: Subscription;
    function cleanup() {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
    function finish(event: NostrEvent) {
      if (settled) return;
      settled = true;
      cleanup();
      subscription?.close();
      resolve(event);
    }
    function fail(reason: unknown) {
      if (settled) return;
      settled = true;
      cleanup();
      subscription?.close();
      reject(reason);
    }
    function onAbort() {
      fail(abortError());
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    subscription = subscribe([{ kinds: [31108], authors: [author], "#d": [identifier], limit: 1 }], options);
    if (settled) {
      subscription.close();
      return;
    }

    // The shell's outbox subscription does not expose EOSE as its own event, so
    // a timer is the only thing that turns "no matching state" into an error.
    // Without it, a rocket that is not on the routed relays hangs the boot
    // screen forever instead of reaching showError().
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      subscription.close();
      reject(new Error(`Rocket state for ${coordinate} was not found within ${timeoutMs}ms.`));
    }, timeoutMs);

    subscription.on("event", ({ event }) => {
      if (settled) return;
      try {
        validateStateEvent(event, coordinate);
        finish(event);
      } catch (error) {
        console.warn("Received rocket state candidate was rejected", { coordinate, eventId: event.id, error });
      }
    });

    subscription.on("closed", (reason) => {
      fail(new Error(`Rocket state subscription closed before a valid event${reason ? `: ${String(reason)}` : "."}`));
    });
  });
}

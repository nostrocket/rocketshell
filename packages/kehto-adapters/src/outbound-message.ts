/**
 * Normalize shell-to-napplet envelopes at the port boundary for dependency
 * wire-shape gaps that the shell-owned adapter can safely correct:
 * - RL-04: runtime relay.close emits `message` where NAP-RELAY defines `reason`.
 * - ST-03: failed storage writes report `ok: false` without the NAP-STORAGE `error`.
 */
export function normalizeOutboundNappletMessage(message: unknown): unknown {
  if (typeof message !== "object" || message === null || Array.isArray(message)) return message;
  const record = message as Record<string, unknown>;
  if (record.type === "relay.closed"
    && Object.prototype.hasOwnProperty.call(record, "message")
    && !Object.prototype.hasOwnProperty.call(record, "reason")) {
    const { message: legacyMessage, ...rest } = record;
    return {
      ...rest,
      ...(typeof legacyMessage === "string" && legacyMessage.length > 0 ? { reason: legacyMessage } : {})
    };
  }
  if ((record.type === "storage.set.result" || record.type === "storage.remove.result")
    && Object.prototype.hasOwnProperty.call(record, "ok")) {
    const { ok, ...rest } = record;
    if (ok === false && typeof rest.error !== "string") return { ...rest, error: "storage write failed" };
    return rest;
  }
  return message;
}

/**
 * Shell policy constants for NAP-INC transport bounds.
 *
 * NAP-INC requires the runtime-provided binding to reject an oversized topic
 * emit before emission and the shell not to route an oversized `inc.emit`,
 * but leaves the numeric ceiling to runtime policy. This shell uses a
 * 1024-byte UTF-8 topic ceiling.
 */
export const NAP_INC_TOPIC_MAX_BYTES = 1024;

export function incTopicByteLength(topic: string): number {
  return new TextEncoder().encode(topic).length;
}

export function exceedsIncTopicLimit(topic: unknown): boolean {
  return typeof topic === "string" && incTopicByteLength(topic) > NAP_INC_TOPIC_MAX_BYTES;
}

export function shouldDropNappletMessage(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  const record = message as { readonly type?: unknown; readonly topic?: unknown };
  return record.type === "inc.emit" && exceedsIncTopicLimit(record.topic);
}

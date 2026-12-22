import { ciphertextRefusalForNappletMessage } from "@platform/kehto-adapters";
import { shouldDropNappletMessage } from "@platform/napplet-gateway";

export type NappletMessageDecision = "dispatch" | "defer" | "drop";

export interface NappletMessagePolicyDeps {
  readonly admissionDecision: NappletMessageDecision;
  readonly postToNapplet: (windowId: string, message: unknown) => unknown;
}

/**
 * Shell-owned napplet message policy shared by the browser platform and the
 * formal trace replay harness. Applies the gateway drop policy, refuses
 * ciphertext-looking writes per NIP-5D Security §7, and otherwise preserves the
 * admission decision.
 */
export function decideNappletMessage(
  windowId: string,
  message: unknown,
  deps: NappletMessagePolicyDeps
): NappletMessageDecision {
  if (deps.admissionDecision === "drop" || shouldDropNappletMessage(message)) return "drop";
  const refusal = ciphertextRefusalForNappletMessage(message);
  if (refusal) {
    deps.postToNapplet(windowId, refusal);
    return "drop";
  }
  return deps.admissionDecision;
}

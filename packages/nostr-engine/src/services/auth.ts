import { createRelayAuthenticator, type RelayAuthenticator } from "../relay-auth.js";
import { accounts } from "./accounts.js";
import { relayPool } from "./relay-pool.js";
import { telemetry } from "./telemetry.js";

/** Leaves challenged relays connected without prompting the user to sign NIP-42 challenges. */
export const relayAuthenticator: RelayAuthenticator =
  createRelayAuthenticator(relayPool, accounts, undefined, telemetry);

import { createRelayAuthenticator, type RelayAuthenticator } from "../relay-auth.js";
import { accounts } from "./accounts.js";
import { relayPool } from "./relay-pool.js";
import { telemetry } from "./telemetry.js";

/** Disconnects any relay that sends a NIP-42 challenge instead of asking the user to sign it. */
export const relayAuthenticator: RelayAuthenticator =
  createRelayAuthenticator(relayPool, accounts, undefined, telemetry);

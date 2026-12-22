import { Observable, Subject } from "rxjs";
import { verifyEvent } from "nostr-tools/pure";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFormalHarness, loadFormalTrace, traceCreateManifest } from "../test-support/formal-trace-harness.js";

const harnesses: Array<{ close(): void }> = [];
afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.close();
  vi.restoreAllMocks();
});

async function harnessForTrace(
  name: string,
  overrides: Parameters<typeof createFormalHarness>[0] = {}
) {
  const trace = loadFormalTrace(name);
  const manifest = traceCreateManifest(trace);
  const harness = await createFormalHarness({
    identity: { dTag: manifest.dTag, artifactHash: manifest.artifactHash },
    ...overrides
  });
  harnesses.push(harness);
  return { trace, manifest, harness };
}

function traceInput(trace: ReturnType<typeof loadFormalTrace>, type: string, msgType?: string) {
  const input = trace.inputs.find((candidate) =>
    candidate.t === type && (msgType === undefined || (candidate.msg as { readonly type?: string } | undefined)?.type === msgType)
  );
  if (!input) throw new Error(`Trace ${trace.name} lacks input ${type}/${msgType ?? "*"}`);
  return input;
}

function traceOutput(trace: ReturnType<typeof loadFormalTrace>, predicate: (output: Record<string, unknown>) => boolean) {
  const found = trace.outputs.flatMap((line) => line.outputs).find(predicate);
  if (!found) throw new Error(`Trace ${trace.name} lacks expected output`);
  return found;
}

describe("formal trace replay against the real shell path", () => {
  it("replays the signed relay query trace with the fixture event, EOSE, unsubscribe, and request ID", async () => {
    const { trace, harness } = await harnessForTrace("relay-query-signed", {
      readRelays: ["wss://relay.example.com"],
      writeRelays: ["wss://relay.example.com"]
    });
    await harness.bindPort();
    const sendInput = traceInput(trace, "message", "relay.query");
    const expectedResult = traceOutput(trace, (output) =>
      output.t === "send" && (output.msg as { readonly type?: string }).type === "relay.query.result"
    );
    const expectedMessage = expectedResult.msg as {
      readonly id: string;
      readonly events: readonly { readonly event: Record<string, unknown> }[];
    };
    const fixtureEvent = expectedMessage.events[0]!.event;
    expect(verifyEvent(fixtureEvent as never)).toBe(true);

    const messages = new Subject<never>();
    const teardown = vi.fn();
    const req = vi.spyOn(harness.engine.relayPool, "req").mockImplementation(() =>
      new Observable<never>((observer) => {
        const subscription = messages.subscribe(observer);
        return () => { teardown(); subscription.unsubscribe(); };
      })
    );

    harness.send(sendInput.msg);
    await vi.waitFor(() => expect(req).toHaveBeenCalledOnce());
    const relayUrls = req.mock.calls[0]?.[0] as string[];
    const selectedRelay = relayUrls[0]!;
    expect(selectedRelay.replace(/\/$/, "")).toBe("wss://relay.example.com");

    const userInput = trace.inputs.find((input) => input.t === "event");
    const pubkey = (userInput?.event as { readonly pubkey: string }).pubkey;
    harness.setUser(pubkey);
    expect(await harness.waitForMessage((message) =>
      message.type === "identity.changed" && message.pubkey === pubkey
    )).toEqual({ type: "identity.changed", pubkey });

    messages.next({ type: "EVENT", from: selectedRelay, event: fixtureEvent } as never);
    messages.next({ type: "EOSE", from: selectedRelay } as never);

    const result = await harness.waitForMessage((message) =>
      message.type === "relay.query.result" && message.id === "c3"
    );
    const events = result.events as Array<{ readonly event: Record<string, unknown>; readonly sidecar?: unknown }>;
    expect(events).toHaveLength(1);
    const eventFields = (event: Record<string, unknown>) => ({
      id: event.id, pubkey: event.pubkey, created_at: event.created_at, kind: event.kind,
      tags: event.tags, content: event.content, sig: event.sig
    });
    expect(eventFields(events[0]!.event)).toEqual(eventFields(fixtureEvent));
    expect(verifyEvent(events[0]?.event as never)).toBe(true);
    expect(result.id).toBe(expectedMessage.id);
    await vi.waitFor(() => expect(teardown).toHaveBeenCalledOnce());
  });

  it("replays nip5d transport faults: unbound port, unknown request, and second hello", async () => {
    const { trace, harness } = await harnessForTrace("nip5d");
    const port = await harness.bindPort();

    const unbound = new MessageChannel();
    unbound.port2.onmessage = () => { /* shell never binds this port */ };
    unbound.port2.start?.();
    unbound.port1.postMessage(traceInput(trace, "message", "storage.get").msg);
    unbound.port1.close();

    harness.send(traceInput(trace, "message", "storage.clear").msg);
    harness.send(traceInput(trace, "message", "nosuch.thing").msg);
    await new Promise((resolve) => setTimeout(resolve, 75));
    expect(harness.messages).toEqual([]);

    let portClosed = false;
    port.addEventListener("close", () => { portClosed = true; });
    const secondHello = trace.inputs.find((input) => input.t === "hello" && input !== trace.inputs.find((entry) => entry.t === "hello"));
    expect(secondHello).toBeDefined();
    const replacement = new MessageChannel();
    harness.helloWithPort(replacement.port2);
    const revocation = await harness.waitForRevocation((entry) => entry.windowId === harness.windowId);
    expect(revocation.reason).toBe("second-hello");
    expect(harness.sessionEntry()).toBeUndefined();
    await vi.waitFor(() => expect(portClosed).toBe(true));
    replacement.port1.close();
  });

  it("replays identity teardown on port close without delivering a late host reply", async () => {
    const { trace, harness } = await harnessForTrace("identity-teardown");
    const port = await harness.bindPort();
    const userInput = trace.inputs.find((input) => input.t === "event");
    const pubkey = (userInput?.event as { readonly pubkey: string }).pubkey;
    harness.setUser(pubkey);
    expect(await harness.waitForMessage((message) => message.type === "identity.changed" && message.pubkey === pubkey))
      .toEqual({ type: "identity.changed", pubkey });

    const reply = new Subject<never>();
    const result = vi.spyOn(harness.engine.relayPool, "request").mockReturnValue(reply);
    harness.send(traceInput(trace, "message", "identity.getFollows").msg);
    await vi.waitFor(() => expect(result).toHaveBeenCalledOnce());

    port.close();
    const revocation = await harness.waitForRevocation((entry) => entry.windowId === harness.windowId);
    expect(revocation.reason).toBe("port-closed");
    expect(harness.sessionEntry()).toBeUndefined();

    reply.complete();
    await new Promise((resolve) => setTimeout(resolve, 75));
    expect(harness.messages.some((message) =>
      typeof message === "object" && message !== null && (message as { readonly id?: string }).id === "q4"
    )).toBe(false);
  });

  it("replays the storage quota refusal with the real runtime quota", async () => {
    const { trace, harness } = await harnessForTrace("storage-quota", {
      storageQuota: Number((loadFormalTrace("storage-quota").header.config as { storageQuota?: number } | undefined)?.storageQuota)
    });
    await harness.bindPort();
    harness.send(traceInput(trace, "message", "storage.set").msg);
    const reply = await harness.waitForMessage((message) =>
      message.type === "storage.set.result" && message.id === "b2"
    );
    expect(reply.error).toEqual(expect.stringMatching(/^quota exceeded/));
    expect(String(reply.error).startsWith("quota exceeded")).toBe(true);
  });

  it.fails("replaces a stored value near quota without double-counting it (ST-02 dependency blocker, REG-01)", async () => {
    const trace = loadFormalTrace("storage-quota");
    const manifest = traceCreateManifest(trace);
    const key = "st02-overwrite";
    const firstValue = "light";
    const secondValue = "dark";
    const scopedKey = `napplet-state:${manifest.dTag}:${manifest.artifactHash}:${key}`;
    const quota = new TextEncoder().encode(scopedKey + firstValue).length;
    const harness = await createFormalHarness({
      identity: { dTag: manifest.dTag, artifactHash: manifest.artifactHash },
      storageQuota: quota
    });
    harnesses.push(harness);
    await harness.bindPort();

    harness.send({ type: "storage.set", id: "w1", key, value: firstValue });
    expect(await harness.waitForMessage((message) =>
      message.type === "storage.set.result" && message.id === "w1"
    )).toEqual({ type: "storage.set.result", id: "w1" });

    harness.send({ type: "storage.set", id: "w2", key, value: secondValue });
    const overwrite = await harness.waitForMessage((message) =>
      message.type === "storage.set.result" && message.id === "w2"
    );
    expect(overwrite.error).toBeUndefined();
    harness.send({ type: "storage.get", id: "g1", key });
    const readBack = await harness.waitForMessage((message) =>
      message.type === "storage.get.result" && message.id === "g1"
    );
    expect(readBack.value).toBe(secondValue);
  });

  it("replays the resource redirect private-address refusal", async () => {
    const { trace, harness } = await harnessForTrace("resource-redirect");
    await harness.bindPort();
    const fetchMock = vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: "https://169.254.169.254/latest/meta-data/" }
    }));
    vi.stubGlobal("fetch", fetchMock);
    harness.send(traceInput(trace, "message", "resource.bytes").msg);
    const reply = await harness.waitForMessage((message) =>
      message.type === "resource.bytes.error" && message.id === "r2"
    );
    expect(reply).toMatchObject({ type: "resource.bytes.error", id: "r2", error: "blocked-by-policy" });
    expect(fetchMock).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("replays outbox publish through consent and signing with normalized relays", async () => {
    const { trace, harness } = await harnessForTrace("outbox", {
      readRelays: ["wss://relay.example.com"],
      writeRelays: ["wss://relay.example.com"]
    });
    await harness.bindPort();
    const input = traceInput(trace, "message", "outbox.publish");
    const msg = input.msg as {
      readonly id: string;
      readonly event: Record<string, unknown>;
      readonly options: { readonly toOutbox: boolean; readonly relays: readonly string[] };
    };
    const expectedSigned = traceOutput(trace, (output) =>
      output.t === "call" && (output.call as { readonly t?: string }).t === "sign"
    );
    const expectedEvent = (expectedSigned.call as { readonly event: Record<string, unknown> }).event;
    expect(msg.event.created_at).toBeUndefined();

    const publish = vi.spyOn(harness.engine.relayPool, "publish").mockImplementation(async (relays) =>
      (Array.isArray(relays) ? relays : []).map((from: string) => ({ from, ok: true, message: "saved" }))
    );
    const userInput = trace.inputs.find((inputEntry) => inputEntry.t === "event");
    const pubkey = (userInput?.event as { readonly pubkey: string }).pubkey;
    harness.setUser(pubkey);
    expect(await harness.waitForMessage((message) => message.type === "identity.changed" && message.pubkey === pubkey))
      .toEqual({ type: "identity.changed", pubkey });

    harness.send({
      ...msg,
      event: { ...msg.event, created_at: expectedEvent.created_at }
    });
    const reply = await harness.waitForMessage((message) =>
      message.type === "outbox.publish.result" && message.id === "p2"
    );
    expect(reply.ok).toBe(true);
    expect(harness.controls.outboxConsents).toHaveLength(1);
    expect(publish).toHaveBeenCalledOnce();
    const publishedEvent = reply.event as Record<string, unknown>;
    expect(publishedEvent.kind).toBe(msg.event.kind);
    expect(publishedEvent.content).toBe(msg.event.content);
    expect(publishedEvent.tags).toEqual(msg.event.tags);
    expect(publishedEvent.created_at).toBe(expectedEvent.created_at);
    expect(publishedEvent.pubkey).toBe(harness.engine.accounts.publicKey);
    expect(reply.eventId).toBe(publishedEvent.id);
    expect(verifyEvent(publishedEvent as never)).toBe(true);
    expect(reply.relays).toEqual({ "wss://relay.example.com/": true });
  });

  it("replays link denial without opening an external browser target", async () => {
    const { trace, harness } = await harnessForTrace("link-denied");
    await harness.bindPort();
    const input = traceInput(trace, "message", "link.open");
    const msg = input.msg as { readonly id: string; readonly url: string; readonly options: { readonly label: string } };
    harness.send(input.msg);
    const reply = await harness.waitForMessage((message) =>
      message.type === "link.open.result" && message.id === "l1"
    );
    expect(reply).toEqual({ type: "link.open.result", id: "l1", status: "denied", error: "user-denied" });
    expect(harness.controls.openedExternal).toEqual([]);
    expect(harness.controls.linkPrompts).toHaveLength(1);
    expect(harness.controls.linkPrompts[0]).toMatchObject({
      url: new URL(msg.url),
      hostname: "example.com",
      label: msg.options.label
    });
  });

  it("replays upload consent refusal using the shell-advertised Blossom rail", async () => {
    const { trace, harness } = await harnessForTrace("upload-refused", {
      uploadServers: ["https://blossom.example.com"]
    });
    await harness.bindPort();
    const input = traceInput(trace, "message", "upload.upload");
    const msg = input.msg as {
      readonly id: string;
      readonly request: { readonly data: readonly number[]; readonly mimeType: string; readonly filename: string };
    };
    const network = vi.fn(async () => { throw new Error("upload network must not run"); });
    vi.stubGlobal("fetch", network);
    const userInput = trace.inputs.find((inputEntry) => inputEntry.t === "event");
    const pubkey = (userInput?.event as { readonly pubkey: string }).pubkey;
    harness.setUser(pubkey);
    expect(await harness.waitForMessage((message) => message.type === "identity.changed" && message.pubkey === pubkey))
      .toEqual({ type: "identity.changed", pubkey });

    harness.send({
      ...msg,
      request: {
        ...msg.request,
        rail: "blossom",
        data: new Uint8Array(msg.request.data).buffer
      }
    });
    const reply = await harness.waitForMessage((message) =>
      message.type === "upload.upload.result" && message.id === "u1"
    );
    // NAP-UPLOAD SHOULD return a top-level error when no upload was created
    // (consent denied before execution); the model wraps it as a cancelled result.
    expect(reply).toMatchObject({ type: "upload.upload.result", id: "u1", error: "user cancelled" });
    expect(reply.result).toBeUndefined();
    expect(harness.controls.uploadConsents).toHaveLength(1);
    expect(harness.controls.uploadConsents[0]).toMatchObject({
      rail: "blossom",
      server: "https://blossom.example.com",
      mimeType: "image/png",
      size: 4,
      filename: "photo.png"
    });
    expect(network).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("refuses literal NIP-96 upload rail because the shell advertises only Blossom", async () => {
    const { trace, harness } = await harnessForTrace("upload-refused");
    await harness.bindPort();
    const input = traceInput(trace, "message", "upload.upload");
    const msg = input.msg as { readonly request: { readonly data: readonly number[] } } & Record<string, unknown>;
    harness.send({
      ...msg,
      request: { ...msg.request, data: new Uint8Array(msg.request.data).buffer }
    });
    const reply = await harness.waitForMessage((message) =>
      message.type === "upload.upload.result" && message.id === "u1"
    );
    expect(reply).toMatchObject({ type: "upload.upload.result", id: "u1", error: "policy denied" });
    expect(reply.result).toBeUndefined();
    expect(harness.controls.uploadConsents).toEqual([]);
  });

  it("replays relay ciphertext refusal before signing and encrypts plaintext publishEncrypted", async () => {
    const { trace, harness } = await harnessForTrace("relay-ciphertext", {
      readRelays: ["wss://relay.example.com"],
      writeRelays: ["wss://relay.example.com"]
    });
    await harness.bindPort();
    const userInput = trace.inputs.find((input) => input.t === "event");
    const pubkey = (userInput?.event as { readonly pubkey: string }).pubkey;
    harness.setUser(pubkey);
    expect(await harness.waitForMessage((message) => message.type === "identity.changed" && message.pubkey === pubkey))
      .toEqual({ type: "identity.changed", pubkey });

    const publish = vi.spyOn(harness.engine.relayPool, "publish").mockImplementation(async (relays) =>
      (Array.isArray(relays) ? relays : []).map((from: string) => ({ from, ok: true, message: "saved" }))
    );
    const encrypt = vi.spyOn(harness.engine.accounts, "nip44Encrypt").mockResolvedValue("Zm9v?iv=YmFy");
    const sign = vi.spyOn(harness.engine.accounts, "sign");

    const publishInput = traceInput(trace, "message", "relay.publish");
    const publishMsg = publishInput.msg as { readonly id: string; readonly event: Record<string, unknown> };
    harness.send(publishInput.msg);
    const refusal = await harness.waitForMessage((message) =>
      message.type === "relay.publish.result" && message.id === "b3"
    );
    expect(refusal).toEqual({
      type: "relay.publish.result", id: "b3", ok: false, error: "blocked: ciphertext from napplet"
    });
    expect(sign).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();

    const encryptedInput = traceInput(trace, "message", "relay.publishEncrypted");
    const encryptedMsg = encryptedInput.msg as {
      readonly id: string;
      readonly event: { readonly content: string; readonly kind: number; readonly tags: unknown; readonly created_at: number };
      readonly recipient: string;
      readonly encryption: string;
    };
    harness.send(encryptedInput.msg);
    const encryptedReply = await harness.waitForMessage((message) =>
      message.type === "relay.publishEncrypted.result" && message.id === encryptedMsg.id
    );
    expect(encryptedReply.ok).toBe(true);
    expect(encrypt).toHaveBeenCalledWith(encryptedMsg.recipient, encryptedMsg.event.content);
    const published = encryptedReply.event as Record<string, unknown>;
    expect(published.content).toBe("Zm9v?iv=YmFy");
    expect(published.content).not.toBe(encryptedMsg.event.content);
    expect(verifyEvent(published as never)).toBe(true);
    expect(publish).toHaveBeenCalledOnce();
  });

  it("records shell.check as unsupported while NAP-SHELL PR #142 is open", async () => {
    const { trace, harness } = await harnessForTrace("shell-check");
    await harness.bindPort();
    const shellCheckInputs = trace.inputs.filter((input) =>
      (input.msg as { readonly type?: string } | undefined)?.type === "shell.check"
    );
    expect(shellCheckInputs).toHaveLength(2);
    for (const input of shellCheckInputs) harness.send(input.msg);
    await new Promise((resolve) => setTimeout(resolve, 75));
    const replies = harness.messages.filter((message) =>
      typeof message === "object" && message !== null && (message as { readonly type?: string }).type === "shell.check.result"
    );
    expect(replies).toEqual([]);
  });
});

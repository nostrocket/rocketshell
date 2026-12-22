import { expect, test, type Page } from "@playwright/test";

declare global {
  interface Window {
    __nip5dTest?: {
      messages: Array<{ type?: string; ports: number; origin: string }>;
      boundPorts: Map<Window, MessagePort>;
      transferredPorts: MessagePort[];
      closedPorts: Set<MessagePort>;
    };
  }
}

type PreHandoffFault = "zero-port" | "two-port" | "non-hello" | "suppress-hello";

/**
 * Test-owned srcdoc controller. The real gateway creates the iframe, registers
 * its contentWindow, prepares the srcdoc, and observes it. For selected fixture
 * frames this replaces only the injected bootstrap script with a deliberately
 * malformed one so the real shell transport handles a bootstrap fault. It also
 * records real window messages and the transferred MessagePorts for assertions.
 */
async function installSrcdocController(page: Page, faults: Record<number, PreHandoffFault> = {}): Promise<void> {
  await page.addInitScript((faultMap) => {
    if (window.top !== window) return;
    const messages: Array<{ type?: string; ports: number; origin: string }> = [];
    const boundPorts = new Map<Window, MessagePort>();
    const transferredPorts: MessagePort[] = [];
    const closedPorts = new Set<MessagePort>();
    const closeDescriptor = Object.getOwnPropertyDescriptor(MessagePort.prototype, "close");
    if (closeDescriptor?.value) {
      const originalClose = closeDescriptor.value;
      Object.defineProperty(MessagePort.prototype, "close", {
        ...closeDescriptor,
        value: function (this: MessagePort) {
          closedPorts.add(this);
          return originalClose.call(this);
        }
      });
    }
    Object.defineProperty(window, "__nip5dTest", {
      value: { messages, boundPorts, transferredPorts, closedPorts },
      configurable: true
    });
    window.addEventListener("message", (event) => {
      const data = event.data as { type?: unknown } | null;
      const type = data && typeof data.type === "string" ? data.type : undefined;
      messages.push({ type, ports: event.ports?.length ?? 0, origin: event.origin });
      for (const port of event.ports ?? []) transferredPorts.push(port);
      if (type === "napplet.hello" && event.ports?.length === 1 && event.source && !boundPorts.has(event.source as Window)) {
        boundPorts.set(event.source as Window, event.ports[0]!);
      }
    });
    const descriptor = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "srcdoc");
    if (!descriptor?.get || !descriptor.set) throw new Error("HTMLIFrameElement.srcdoc accessor unavailable");
    const originalGet = descriptor.get;
    const originalSet = descriptor.set;
    let fixtureIndex = 0;
    const rewrite = (html: string, mode: PreHandoffFault): string => {
      const marker = '<script data-kehto-nip5d-injection>';
      const start = html.indexOf(marker);
      if (start < 0) throw new Error("NIP-5D prelude marker missing");
      const close = "</script>";
      const end = html.indexOf(close, start + marker.length);
      if (end < 0) throw new Error("NIP-5D prelude closing tag missing");
      if (mode === "suppress-hello") {
        return html.slice(0, start) + html.slice(end + close.length);
      }
      const script = mode === "zero-port"
        ? 'parent.postMessage({ type: "napplet.hello" }, "*");'
        : mode === "two-port"
          ? 'const a = new MessageChannel(); const b = new MessageChannel(); parent.postMessage({ type: "napplet.hello" }, "*", [a.port2, b.port2]);'
          : 'const c = new MessageChannel(); parent.postMessage({ type: "shell.ready" }, "*", [c.port2]);';
      return html.slice(0, start) + '<script data-test-bootstrap-fault>' + script + "</script>" + html.slice(end + close.length);
    };
    Object.defineProperty(HTMLIFrameElement.prototype, "srcdoc", {
      configurable: descriptor.configurable,
      enumerable: descriptor.enumerable,
      get() { return originalGet.call(this); },
      set(value: string) {
        let next = value;
        if (this.title === "platform-fixture") {
          const index = fixtureIndex++;
          const mode = faultMap[String(index)] as PreHandoffFault | undefined;
          if (mode) next = rewrite(value, mode);
        }
        originalSet.call(this, next);
      }
    });
  }, Object.fromEntries(Object.entries(faults).map(([key, value]) => [String(key), value])));
}

async function openFixture(page: Page) {
  await page.goto("./");
  await expect(page.locator("#status")).toBeHidden();
  const frame = page.frameLocator('iframe[title="platform-fixture"]');
  await expect(frame.locator("#fixture-status")).toHaveText("ready");
  return frame;
}

async function waitForClosedTransferredPorts(page: Page, expected: number): Promise<void> {
  await expect.poll(() => page.evaluate(() => {
    const capture = window.__nip5dTest;
    if (!capture) return -1;
    return capture.transferredPorts.filter((port) => capture.closedPorts.has(port)).length;
  })).toBe(expected);
}

async function firstTransferredPortClosed(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const capture = window.__nip5dTest;
    if (!capture || capture.transferredPorts.length === 0) return false;
    return capture.closedPorts.has(capture.transferredPorts[0]!);
  });
}

test("injects CSP first, keeps only allow-scripts, removes RTC, and retains no reachable port", async ({ page }) => {
  await installSrcdocController(page);
  const frame = await openFixture(page);
  const iframe = page.locator('iframe[title="platform-fixture"]');
  await expect(iframe).toHaveCount(1);
  expect(await iframe.getAttribute("sandbox")).toBe("allow-scripts");
  expect(await iframe.getAttribute("src")).toBeNull();
  expect(await iframe.getAttribute("srcdoc")).toContain("Content-Security-Policy");
  expect(await iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");

  const diagnostics = await frame.locator("html").evaluate(() => {
    const namespace = (window as unknown as { napplet?: Record<string, unknown> }).napplet;
    const firstHeadElement = document.head.firstElementChild;
    const csp = firstHeadElement?.tagName === "META" && firstHeadElement.getAttribute("http-equiv")?.toLowerCase() === "content-security-policy"
      ? firstHeadElement.getAttribute("content") ?? ""
      : "";
    const isPort = (value: unknown): boolean =>
      (typeof MessagePort !== "undefined" && value instanceof MessagePort)
      || Object.prototype.toString.call(value) === "[object MessagePort]";
    const portHits: string[] = [];
    if (Object.prototype.hasOwnProperty.call(window, "__shellNappletPort")) portHits.push("window.__shellNappletPort");
    if (Object.prototype.hasOwnProperty.call(window, "__shellRestoreMessageChannel")) portHits.push("window.__shellRestoreMessageChannel");
    for (const name of Object.getOwnPropertyNames(window)) {
      let descriptor: PropertyDescriptor | undefined;
      try { descriptor = Object.getOwnPropertyDescriptor(window, name); } catch { continue; }
      if (descriptor && "value" in descriptor && isPort(descriptor.value)) portHits.push("window." + name);
    }
    if (namespace && typeof namespace === "object") {
      for (const domainName of Object.getOwnPropertyNames(namespace)) {
        let domainDescriptor: PropertyDescriptor | undefined;
        try { domainDescriptor = Object.getOwnPropertyDescriptor(namespace, domainName); } catch { continue; }
        const domainValue = domainDescriptor && "value" in domainDescriptor
          ? domainDescriptor.value
          : domainDescriptor?.get?.call(namespace);
        if (isPort(domainValue)) portHits.push("window.napplet." + domainName);
        if (domainValue && typeof domainValue === "object") {
          for (const key of Object.getOwnPropertyNames(domainValue)) {
            let descriptor: PropertyDescriptor | undefined;
            try { descriptor = Object.getOwnPropertyDescriptor(domainValue, key); } catch { continue; }
            if (descriptor && "value" in descriptor && isPort(descriptor.value)) {
              portHits.push("window.napplet." + domainName + "." + key);
            }
          }
        }
      }
    }
    const rtcAliases = [
      "webkitRTCPeerConnection", "mozRTCPeerConnection",
      "webkitRTCSessionDescription", "mozRTCSessionDescription",
      "webkitRTCIceCandidate", "mozRTCIceCandidate"
    ];
    const rtcNames = new Set([
      ...Object.getOwnPropertyNames(window).filter((name) => name.startsWith("RTC")),
      ...rtcAliases
    ]);
    const rtc = [...rtcNames].map((name) => {
      const descriptor = Object.getOwnPropertyDescriptor(window, name);
      let type: string;
      try { type = typeof (window as unknown as Record<string, unknown>)[name]; } catch { type = "throws"; }
      return {
        name,
        type,
        hasDataDescriptor: descriptor !== undefined && "value" in descriptor,
        valueUndefined: descriptor !== undefined && "value" in descriptor ? descriptor.value === undefined : false,
        writable: descriptor?.writable,
        configurable: descriptor?.configurable,
        enumerable: descriptor?.enumerable
      };
    });
    return {
      headFirstTag: firstHeadElement?.tagName ?? "",
      csp,
      nostrType: typeof (window as unknown as { nostr?: unknown }).nostr,
      rtc,
      portHits,
      namespaceKeys: namespace && typeof namespace === "object" ? Object.keys(namespace).sort() : [],
      supportsNotify: namespace && typeof namespace === "object" && "notify" in namespace
    };
  });

  expect(diagnostics.headFirstTag).toBe("META");
  expect(diagnostics.csp).toContain("default-src 'none'");
  expect(diagnostics.csp).toContain("connect-src 'none'");
  expect(diagnostics.csp).not.toMatch(/(^|[;\s])'unsafe-eval'/);
  expect(diagnostics.nostrType).toBe("undefined");
  expect(diagnostics.portHits).toEqual([]);
  expect(diagnostics.supportsNotify).toBe(false);
  expect(diagnostics.namespaceKeys).toEqual([
    "config", "identity", "inc", "intent", "link", "outbox", "relay", "resource", "shell", "storage", "theme", "upload"
  ]);
  expect(diagnostics.rtc.length).toBeGreaterThan(0);
  for (const entry of diagnostics.rtc) {
    expect(entry.type, entry.name).toBe("undefined");
    expect(entry.hasDataDescriptor, entry.name).toBe(true);
    expect(entry.valueUndefined, entry.name).toBe(true);
    expect(entry.writable, entry.name).toBe(false);
    expect(entry.configurable, entry.name).toBe(false);
    expect(entry.enumerable, entry.name).toBe(false);
  }
});

test("enforces embedding document frame-src none before loading napplets", async ({ page }) => {
  await installSrcdocController(page);
  await openFixture(page);
  const meta = await page.evaluate(() => {
    const element = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
    return {
      content: element?.getAttribute("content") ?? "",
      inHead: element?.parentElement === document.head
    };
  });
  expect(meta.content).toBe("frame-src 'none'");
  expect(meta.inHead).toBe(true);
  let probes = 0;
  const targetUrl = "http://127.0.0.1:4173/outside-csp-probe";
  page.on("request", (request) => { if (request.url() === targetUrl) probes += 1; });
  const violations = await page.evaluate(async (target) => {
    const recorded: string[] = [];
    const onViolation = (event: SecurityPolicyViolationEvent): void => { recorded.push(event.effectiveDirective); };
    document.addEventListener("securitypolicyviolation", onViolation);
    const probe = document.createElement("iframe");
    probe.src = target;
    document.body.append(probe);
    await new Promise((resolve) => window.setTimeout(resolve, 600));
    probe.remove();
    document.removeEventListener("securitypolicyviolation", onViolation);
    return recorded;
  }, targetUrl);
  expect(probes).toBe(0);
  expect(violations.every((directive) => directive === "frame-src")).toBe(true);
});

test("failed WebRTC lock stops the document and closes the zero-port hello frame", async ({ page }) => {
  await installSrcdocController(page);
  await page.addInitScript(() => {
    if (window.top === window) return;
    const originalDefineProperty = Object.defineProperty;
    Object.defineProperty = function (target: object, property: PropertyKey, descriptor: PropertyDescriptor) {
      if (target === window && typeof property === "string"
        && (property.startsWith("RTC") || /^(?:webkit|moz)RTC/.test(property))) {
        throw new Error("test: RTC lock blocked");
      }
      return originalDefineProperty.call(this, target, property, descriptor);
    } as typeof Object.defineProperty;
  });
  await page.goto("./");
  await expect.poll(async () => (await page.evaluate(() => window.__nip5dTest?.messages ?? []))
    .some((message) => message.type === "napplet.hello" && message.ports === 0)).toBe(true);
  await expect(page.locator('iframe[title="platform-fixture"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.__platformTest?.authenticatedWindowIds() ?? [])).toEqual([]);
  expect(await page.evaluate(() => window.__nip5dTest?.transferredPorts.length ?? -1)).toBe(0);
});

for (const mode of ["zero-port", "two-port", "non-hello"] as const) {
  test(`rejects a pre-handoff bootstrap fault: ${mode}`, async ({ page }) => {
    await installSrcdocController(page, { 0: mode });
    const expected = mode === "zero-port"
      ? { type: "napplet.hello", ports: 0 }
      : mode === "two-port"
        ? { type: "napplet.hello", ports: 2 }
        : { type: "shell.ready", ports: 1 };
    await page.goto("./");
    await expect.poll(async () => (await page.evaluate(() => window.__nip5dTest?.messages ?? []))
      .some((message) => message.type === expected.type && message.ports === expected.ports)).toBe(true);
    await expect(page.locator('iframe[title="platform-fixture"]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__platformTest?.authenticatedWindowIds() ?? [])).toEqual([]);
    await waitForClosedTransferredPorts(page, expected.ports);
    const messages = await page.evaluate(() => window.__nip5dTest?.messages ?? []);
    if (mode === "non-hello") {
      expect(messages.some((message) => message.type === "napplet.hello")).toBe(false);
    }
  });
}

test("revokes the frame on a second hello after handoff", async ({ page }) => {
  await installSrcdocController(page);
  const frame = await openFixture(page);
  await frame.locator("html").evaluate(() => {
    const channel = new MessageChannel();
    parent.postMessage({ type: "napplet.hello" }, "*", [channel.port2]);
  });
  await expect(page.locator('iframe[title="platform-fixture"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.__platformTest?.authenticatedWindowIds() ?? [])).toEqual([]);
  await expect.poll(() => firstTransferredPortClosed(page)).toBe(true);
});

test("revokes the frame on a post-handoff window message", async ({ page }) => {
  await installSrcdocController(page);
  const frame = await openFixture(page);
  await frame.locator("html").evaluate(() => {
    parent.postMessage({ type: "platform-test.post-handoff" }, "*");
  });
  await expect(page.locator('iframe[title="platform-fixture"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.__platformTest?.authenticatedWindowIds() ?? [])).toEqual([]);
  await expect.poll(() => firstTransferredPortClosed(page)).toBe(true);
});

test("tears down the bound port and iframe when the port closes", async ({ page }) => {
  await installSrcdocController(page);
  await openFixture(page);
  const dispatched = await page.evaluate(() => {
    const iframe = document.querySelector('iframe[title="platform-fixture"]');
    const port = iframe?.contentWindow ? window.__nip5dTest?.boundPorts.get(iframe.contentWindow) : undefined;
    if (!port) return false;
    // Browser MessagePort does not deliver a peer close event; dispatch the
    // close event onto the real bound port to exercise the shell's close handler.
    port.dispatchEvent(new Event("close"));
    return true;
  });
  expect(dispatched).toBe(true);
  await expect(page.locator('iframe[title="platform-fixture"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.__platformTest?.authenticatedWindowIds() ?? [])).toEqual([]);
  await expect.poll(() => firstTransferredPortClosed(page)).toBe(true);
});

test("revokes a frame that holds a child browsing context when it uses its port", async ({ page }) => {
  await installSrcdocController(page);
  await page.addInitScript(() => {
    if (window.top === window) return;
    const originalCreateElement = Document.prototype.createElement;
    const originalAppendChild = Node.prototype.appendChild;
    Object.defineProperty(window, "__nip5dCreateChild", {
      configurable: true,
      value: () => {
        const child = originalCreateElement.call(document, "iframe");
        originalAppendChild.call(document.body, child);
      }
    });
  });
  const frame = await openFixture(page);
  const lengths = await frame.locator("html").evaluate(() => {
    const before = window.length;
    (window as unknown as { __nip5dCreateChild: () => void }).__nip5dCreateChild();
    const after = window.length;
    void (window as unknown as { napplet: { identity: { getPublicKey(): Promise<string> } } }).napplet.identity.getPublicKey().catch(() => undefined);
    return { before, after };
  });
  expect(lengths).toEqual({ before: 0, after: 1 });
  await expect(page.locator('iframe[title="platform-fixture"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.__platformTest?.authenticatedWindowIds() ?? [])).toEqual([]);
  await expect.poll(() => firstTransferredPortClosed(page)).toBe(true);
});

test("revokes the frame on a second load or navigation", async ({ page }) => {
  await installSrcdocController(page);
  const frame = await openFixture(page);
  await frame.locator("html").evaluate(() => {
    location.replace("about:blank");
  });
  await expect(page.locator('iframe[title="platform-fixture"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.__platformTest?.authenticatedWindowIds() ?? [])).toEqual([]);
  await expect.poll(() => firstTransferredPortClosed(page)).toBe(true);
});

test("rejects a hello presenting a port already bound to another frame", async ({ page }) => {
  await installSrcdocController(page, { 1: "suppress-hello" });
  await openFixture(page);
  const catalogId = await page.evaluate(async () => {
    const platform = window.__platformTest as unknown as {
      dockLaunchers(): Promise<readonly { catalogId: string; dTag?: string }[]>;
      openInstalled(catalogId: string): Promise<{ windowId: string }>;
    };
    const launcher = (await platform.dockLaunchers()).find((entry) => entry.dTag === "platform-fixture");
    if (!launcher) throw new Error("platform fixture launcher missing");
    void platform.openInstalled(launcher.catalogId).catch(() => undefined);
    return launcher.catalogId;
  });
  expect(catalogId).toBeTruthy();
  await expect(page.locator('iframe[title="platform-fixture"]')).toHaveCount(2);
  const outcome = await page.evaluate(() => {
    const frames = Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[title="platform-fixture"]'));
    const boundPorts = window.__nip5dTest?.boundPorts;
    if (!boundPorts) return "no-capture";
    const boundFrame = frames.find((frame) => frame.contentWindow ? boundPorts.has(frame.contentWindow) : false);
    const unboundFrame = frames.find((frame) => frame !== boundFrame);
    if (!boundFrame?.contentWindow || !unboundFrame?.contentWindow) return "missing-frames";
    const port = boundPorts.get(boundFrame.contentWindow);
    if (!port) return "missing-port";
    const event = new Event("message");
    Object.defineProperties(event, {
      data: { value: { type: "napplet.hello" } },
      origin: { value: "null" },
      source: { value: unboundFrame.contentWindow },
      ports: { value: [port] }
    });
    window.dispatchEvent(event);
    return "dispatched";
  });
  expect(outcome).toBe("dispatched");
  await expect(page.locator('iframe[title="platform-fixture"]')).toHaveCount(1);
  const boundPortStillOpen = await firstTransferredPortClosed(page).then((closed) => !closed);
  expect(boundPortStillOpen).toBe(true);
  const authenticated = await page.evaluate(() => window.__platformTest?.authenticatedWindowIds() ?? []);
  expect(authenticated).toHaveLength(1);
  const surviving = page.frameLocator('iframe[title="platform-fixture"]');
  await expect(surviving.locator("#fixture-status")).toHaveText("ready");
  const pubkey = await surviving.locator("html").evaluate(() =>
    (window as unknown as { napplet: { identity: { getPublicKey(): Promise<string> } } }).napplet.identity.getPublicKey()
  );
  expect(typeof pubkey).toBe("string");
});

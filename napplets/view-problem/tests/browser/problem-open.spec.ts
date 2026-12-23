import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const owner = "d91191e30e00444b942c0e82cad470b32af171764c2275bee0bd99377efd4075";
const problemId = "7cff61a9f7565ed63c1213040fe0f39c7f2ee1dd4fb96a41e95de049a8dcc170";
const revisionId = "a".repeat(64);
const coordinate = `31971:${owner}:${problemId}`;

const problemResult = {
  event: {
    id: revisionId, pubkey: owner, kind: 31971, created_at: 1,
    content: "Completed wallet setup work.", sig: "f".repeat(128),
    tags: [
      ["d", problemId], ["title", "Wallet setup is slow"], ["status", "open"],
      ["a", coordinate, "", "origin"], ["A", coordinate, ""]
    ]
  },
  sidecar: { relayHints: [] }
};

const packagedHtml = (): string => {
  const runtime = `<script>
    const result = ${JSON.stringify(problemResult)};
    window.__intentDelivery = null;
    window.__releaseProblemQuery = null;
    Object.defineProperty(window, "napplet", { configurable: true, value: {
      identity: { getPublicKey: async () => "", onChanged: () => ({ close() {} }) },
      outbox: {
        query: async (filters) => {
          const list = Array.isArray(filters) ? filters : [filters];
          if (list.some((filter) => Array.isArray(filter.ids))) return { events: [result] };
          if (list.some((filter) => Array.isArray(filter["#d"]))) {
            return new Promise((resolve) => {
              window.__releaseProblemQuery = () => resolve({ events: [result] });
            });
          }
          return { events: [] };
        },
        subscribe: () => ({ on() {}, close() {} }),
        publish: async () => ({ ok: false, error: "not used" })
      },
      intent: {
        invoke: async () => ({ ok: true }),
        onDelivery: (handler) => { window.__intentDelivery = handler; return { close() {} }; }
      },
      resource: { bytes: async () => { throw new Error("not used"); } }
    } });
    window.__openCachedProblem = () => window.__intentDelivery({
      convention: "napplet:note/open",
      payload: { target: { type: "event", id: "${revisionId}" } }
    });
  </script>`;
  return readFileSync(new URL("../../dist/index.html", import.meta.url), "utf8").replace("<head>", `<head>${runtime}`);
};

test("revisiting an already loaded problem renders without the loading view", async ({ page }) => {
  await page.setContent('<iframe title="packaged-view-problem" sandbox="allow-scripts"></iframe>');
  await page.locator("iframe").evaluate((iframe, html) => { iframe.srcdoc = html; }, packagedHtml());
  const frame = page.frameLocator('iframe[title="packaged-view-problem"]');
  await expect(frame.getByLabel("Problem coordinate")).toBeVisible();

  await frame.locator("html").evaluate(() => {
    (window as Window & { __openCachedProblem: () => void }).__openCachedProblem();
  });

  await expect(frame.getByRole("heading", { name: "Wallet setup is slow" })).toBeVisible({ timeout: 1_000 });
  await expect(frame.locator("#loading-title")).toHaveCount(0);
  await frame.locator("html").evaluate(() => {
    (window as Window & { __releaseProblemQuery: () => void }).__releaseProblemQuery();
  });
  await expect(frame.getByRole("heading", { name: "Wallet setup is slow" })).toBeVisible();
});

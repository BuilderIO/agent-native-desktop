// Synthetic end-to-end harness. Pass installed Playwright module, browser binary and evidence directory.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import { CallerBroker, AppRegistry, ApprovalQueue } from "../../runtime/core.ts";
import { createRuntimeHostTrust } from "../host/runtime.ts";
import { startHost } from "../host/service.ts";
import { prepareNativeHostInstall } from "./install.ts";

const [playwrightPath, browserPath, evidence, esbuildPath] = process.argv.slice(2);
if (!playwrightPath || !browserPath || !evidence)
  throw new Error("Pass Playwright module, browser binary, evidence directory");
await NodeFSP.mkdir(evidence, { recursive: true, mode: 0o700 });
const profile = NodePath.join(evidence, "profile");
await NodeFSP.mkdir(profile, { mode: 0o700 });
const extension = NodePath.resolve("agent-native/chrome/extension/.output/chrome-mv3");
const id = Array.from(
  NodeCrypto.createHash("sha256").update(extension).digest().subarray(0, 16),
  (b) => String.fromCharCode(97 + (b >> 4), 97 + (b & 15)),
).join("");
const peer = `chrome-extension://${id}/`;
const secret = NodeCrypto.randomBytes(32);
const server = NodeHttp.createServer((_req, res) => {
  res.setHeader("content-type", "text/html");
  res.end(
    `<!doctype html><title>QA test workspace</title><h1>QA test workspace chat</h1><button onclick="document.querySelector('#out').textContent='clicked'">Press</button><label>Input<input></label><p id="out">waiting</p><div style="height:3000px"></div>`,
  );
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("No fixture origin");
const authority = `http://127.0.0.1:${address.port}`;
const context = {
  connection: { authority, workspaceId: "qa-test", kind: "local-private" as const },
  identity: {
    authority,
    workspaceId: "qa-test",
    principalId: "qa-test",
    epoch: "epoch-1",
    revocation: "r1",
  },
  environmentId: "qa-test",
  sessionId: "qa-test",
  threadId: "qa-test",
  runId: "qa-test",
  target: "browser",
  generation: "g1",
};
let current = true;
const listeners = new Set<(affected: (candidate: typeof context) => boolean) => void>();
const source = {
  resolve: async () =>
    current ? { status: "ok" as const, value: context } : { status: "revoked" as const },
  subscribe: (fn: any) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
const trust = createRuntimeHostTrust({ source, credential: "qa-test", expected: context });
if (!trust) throw new Error("Trust unavailable");
const approvals = new ApprovalQueue();
const broker = new CallerBroker(
  source,
  new AppRegistry({
    read: async () => ({ status: "ok", value: [{ id: "browser", uses: ["chrome.pair"] }] }),
  }),
  approvals,
);
let connections = 0;
const pending: Promise<unknown>[] = [];
const rows: Record<string, unknown>[] = [];
const started = await startHost({
  broker: trust.broker,
  invocation: trust.invocation,
  peers: new Map([[peer, secret]]),
  onSession(session) {
    connections++;
    const connection = connections;
    pending.push(
      (async () => {
        const nonce = await session.begin();
        if (nonce.status !== "ok" || typeof nonce.value !== "string")
          throw new Error("No bridge nonce");
        const accepted = await session.accept(nonce.value, "/chat", Date.now() + 60_000);
        const inventory = await session.inventory([
          { id: "qa-app", name: "QA test app", path: "/app", firstParty: true, capabilities: [] },
        ]);
        if (
          accepted.status !== "ok" ||
          accepted.value !== true ||
          inventory.status !== "ok" ||
          inventory.value !== true
        )
          throw new Error("Pair failed");
        rows.push({ task: "pair-and-inventory", connection: connections, status: "pass" });
      })().catch((error) => {
        rows.push({
          task: "interrupted-session",
          connection,
          status: "revoked",
          error: String(error),
        });
      }),
    );
  },
});
if (started.status !== "ok") throw new Error("Host unavailable");
const prepared = await prepareNativeHostInstall({
  broker,
  credential: "qa-test",
  profileRoot: profile,
  stateDirectory: NodePath.join(evidence, "desktop-install"),
  extensionId: id,
  nodeExecutable: process.execPath,
  entryFile: NodePath.resolve("agent-native/chrome/native-host/entry.ts"),
  endpoint: { port: started.value.port, secret },
});
if (prepared.status !== "ok") throw new Error("No approval");
// Synthetic harness exercises the real root queue; a person is not signing into any account.
approvals.decide(prepared.value.approval.id, true);
const install = await prepared.value.install();
if (install.status !== "ok") throw new Error("Install denied");
console.log("phase: installed");
const { chromium } = await import(NodePath.resolve(playwrightPath));
console.log("phase: browser module loaded");
let browser: any;
try {
  browser = await chromium.launchPersistentContext(profile, {
    executablePath: browserPath,
    headless: true,
    args: [
      "--enable-unsafe-extension-debugging",
      "--apps-gallery-install-auto-confirm-for-tests=accept",
      "--use-fake-ui-for-media-stream",
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--no-first-run",
      "--disable-default-apps",
    ],
    ignoreDefaultArgs: ["--disable-extensions"],
  });
  console.log("phase: browser launched");
  const worker =
    browser.serviceWorkers()[0] ??
    (await browser.waitForEvent("serviceworker", { timeout: 15_000 }));
  if (worker.url().split("/")[2] !== id) throw new Error("Extension ID mismatch");
  console.log("phase: worker found");
  await wait(async () => pending.length > 0 && rows.length > 0, 15_000);
  await Promise.all(pending);
  const state = await worker.evaluate(async () => {
    const c = (globalThis as any).chrome;
    return (await c.storage.session.get("workspaceState")).workspaceState;
  });
  if (state?.inventory?.apps?.[0]?.id !== "qa-app") throw new Error("Real worker state missing");
  rows.push({ task: "real-native-host-to-mv3", status: "pass" });
  const popup = await browser.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await popup.getByRole("button", { name: "QA test app" }).waitFor();
  await popup.getByRole("button", { name: "QA test app" }).click();
  await popup.locator("iframe").waitFor();
  await popup.close();
  const reopened = await browser.newPage();
  await reopened.goto(`chrome-extension://${id}/popup.html`);
  await reopened.locator("iframe").waitFor();
  rows.push({ task: "popover-grid-sticky-reopen", status: "pass" });
  await reopened.getByRole("button", { name: "Back to apps" }).click();
  await reopened.getByRole("button", { name: "QA test app" }).waitFor();
  rows.push({ task: "popover-back", status: "pass" });
  await reopened.close();
  const sidepanel = await browser.newPage();
  await sidepanel.goto(`chrome-extension://${id}/sidepanel.html`);
  await sidepanel
    .frameLocator("iframe")
    .getByRole("heading", { name: "QA test workspace chat" })
    .waitFor();
  rows.push({ task: "host-chat-iframe", status: "pass" });
  await sidepanel.close();
  if (esbuildPath) {
    const { build } = await import(NodePath.resolve(esbuildPath));
    await build({
      entryPoints: [NodePath.resolve("agent-native/chrome/control-comparison/extension-probe.ts")],
      bundle: true,
      platform: "browser",
      format: "iife",
      outfile: NodePath.join(extension, "control-probe.js"),
    });
    await NodeFSP.writeFile(
      NodePath.join(extension, "control-probe.html"),
      '<html><script src="control-probe.js"></script></html>',
    );
    const target = await browser.newPage();
    await target.goto(authority + "/recording");
    const targetId = await worker.evaluate(async (url: string) => {
      const [tab] = await (globalThis as any).chrome.tabs.query({ url: url + "/*" });
      return tab.id;
    }, authority);
    const probe = await browser.newPage();
    await probe.goto(peer + "control-probe.html");
    const controlRows = await probe.evaluate(
      async (args: { tabId: number; origin: string }) =>
        (globalThis as any).runControlProbe(args.tabId, args.origin),
      { tabId: targetId, origin: authority },
    );
    rows.push(...controlRows);
    if (
      (await target.locator("#out").textContent()) !== "clicked" ||
      (await target.locator("input").inputValue()) !== "QA test typed"
    )
      throw new Error("Control effects missing");
    await probe.close();
    await target.close();
  }
  const before = connections;
  const successesBefore = rows.filter((row) => row.task === "pair-and-inventory").length;
  const lifecyclePage = browser.pages()[0] ?? (await browser.newPage());
  const lifecycle = await browser.newCDPSession(lifecyclePage);
  await lifecycle.send("ServiceWorker.enable");
  await lifecycle.send("ServiceWorker.stopAllWorkers");
  await lifecycle.detach();
  const wake = await browser.newPage();
  await wake.goto(`chrome-extension://${id}/popup.html`);
  await wait(
    async () =>
      connections > before &&
      rows.filter((row) => row.task === "pair-and-inventory").length > successesBefore,
    45_000,
  );
  rows.push({ task: "worker-restart-fresh-authentication", status: "pass" });
  current = false;
  for (const listener of listeners) listener(() => true);
  const next =
    browser.serviceWorkers().find((w: any) => w.url().startsWith(peer)) ??
    (await browser.waitForEvent("serviceworker"));
  await wait(
    async () =>
      !(await next.evaluate(async () => {
        const c = (globalThis as any).chrome;
        return (await c.storage.session.get("workspaceState")).workspaceState;
      })),
    10_000,
  );
  rows.push({ task: "identity-change-revokes-worker", status: "pass" });
  await NodeFSP.writeFile(
    NodePath.join(evidence, "receipt.json"),
    JSON.stringify(
      {
        status: "pass",
        environment: "isolated headless Chrome, synthetic authority and approval",
        browserVersion: browser.browser()?.version(),
        rows,
        notMeasured: ["manual desktop-shell approval click", "real accounts"],
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ status: "pass", rows: rows.length }));
} catch (error) {
  await NodeFSP.writeFile(
    NodePath.join(evidence, "receipt.json"),
    JSON.stringify({ status: "fail", rows, error: String(error) }, null, 2),
  );
  throw error;
} finally {
  await browser?.close();
  await started.value.close();
  trust.close();
  broker.dispose();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
async function wait(check: () => Promise<boolean>, timeout: number) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Proof condition timed out");
}

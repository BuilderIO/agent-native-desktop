// Private synthetic lifecycle proof. Never launch against a real profile or account.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import { createDesktopBrowserBridge } from "../../desktop/browserBridge.ts";
import { AppRegistry, ApprovalQueue, CallerBroker } from "../../runtime/core.ts";

const [playwrightPath, browserPath, evidence, extensionDir, nodeExecutable, entryFile, ...extra] =
  process.argv.slice(2);
if (!playwrightPath || !browserPath || !evidence)
  throw new Error("Pass browser module, binary and private evidence directory");
if (
  extra.length ||
  ([extensionDir, nodeExecutable, entryFile].some(Boolean) &&
    ![extensionDir, nodeExecutable, entryFile].every(
      (value) => value && NodePath.isAbsolute(value),
    ))
)
  throw new Error("Packaged extension, executable and host entry must be three absolute paths");
await NodeFSP.mkdir(evidence, { recursive: true, mode: 0o700 });
const profile = NodePath.join(evidence, "profile");
await NodeFSP.mkdir(profile, { mode: 0o700 });
const testHome = NodePath.join(evidence, "home");
await NodeFSP.mkdir(testHome, { mode: 0o700 });
const extension = NodePath.join(evidence, "extension");
await NodeFSP.cp(
  extensionDir ?? NodePath.resolve("agent-native/chrome/extension/.output/chrome-mv3"),
  extension,
  {
    recursive: true,
  },
);
const manifestPath = NodePath.join(extension, "manifest.json");
const manifest = JSON.parse(await NodeFSP.readFile(manifestPath, "utf8"));
if (!extensionDir) {
  delete manifest.key;
  await NodeFSP.writeFile(manifestPath, JSON.stringify(manifest));
}
const id = Array.from(
  NodeCrypto.createHash("sha256")
    .update(
      extensionDir && typeof manifest.key === "string"
        ? Buffer.from(manifest.key, "base64")
        : await NodeFSP.realpath(extension),
    )
    .digest()
    .subarray(0, 16),
  (b) => String.fromCharCode(97 + (b >> 4), 97 + (b & 15)),
).join("");
const server = NodeHttp.createServer((_req, res) => {
  res.setHeader("content-type", "text/html");
  res.end("<!doctype html><title>QA test target</title><h1>QA test granted page</h1>");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("No origin");
const authority = `http://127.0.0.1:${address.port}`;
const expected = {
  connection: { authority, workspaceId: "qa", kind: "local-private" as const },
  identity: { authority, workspaceId: "qa", principalId: "qa", epoch: "e", revocation: "r" },
  environmentId: "qa",
  sessionId: "qa",
  threadId: "qa",
  runId: "qa",
  target: "browser",
  generation: "g",
};
let current = true;
const invalidators = new Set<(affected: () => boolean) => void>();
const source = {
  resolve: async () =>
    current ? { status: "ok" as const, value: expected } : { status: "revoked" as const },
  subscribe(fn: any) {
    invalidators.add(fn);
    return () => invalidators.delete(fn);
  },
};
const approvals = new ApprovalQueue();
const broker = new CallerBroker(
  source,
  new AppRegistry({
    read: async () => ({
      status: "ok",
      value: [{ id: "browser", uses: ["chrome.pair", "chrome.control"] }],
    }),
  }),
  approvals,
);
let tabId = -1;
const options = {
  source,
  credential: "synthetic",
  expected,
  broker,
  approvals,
  install: {
    profileRoot: profile,
    stateDirectory: NodePath.join(evidence, "installation"),
    extensionId: id,
    nodeExecutable: nodeExecutable ?? process.execPath,
    entryFile: entryFile ?? NodePath.resolve("agent-native/chrome/native-host/entry.ts"),
  },
  readView: async () => ({
    status: "ok" as const,
    value: {
      chatPath: "/chat",
      apps: [{ id: "qa", name: "QA test", firstParty: true, path: "/app", capabilities: [] }],
    },
  }),
};
let owner: Awaited<ReturnType<typeof createDesktopBrowserBridge>> extends {
  status: "ok";
  value: infer T;
}
  ? T
  : any;
let browser: any;
const rows: unknown[] = [];
const row = (task: string) => {
  rows.push({ task, status: "pass" });
  console.log(`pass: ${task}`);
};
async function wait(check: () => Promise<boolean>, ms = 20_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Lifecycle proof timed out");
}
try {
  const started = await createDesktopBrowserBridge(options);
  if (started.status !== "ok") throw new Error("Owner unavailable");
  owner = started.value;
  const approval = await owner.pairing.prepare();
  if (
    approval.status !== "ok" ||
    (await owner.pairing.decide(approval.value.id, true)) !== "installed"
  )
    throw new Error("Root pairing approval failed");
  row("root-approved-exact-profile-installation");
  const { chromium } = await import(NodePath.resolve(playwrightPath));
  browser = await chromium.launchPersistentContext(profile, {
    executablePath: browserPath,
    headless: true,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: testHome,
      TMPDIR: process.env.TMPDIR ?? "/tmp",
    },
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--no-first-run",
      "--disable-default-apps",
    ],
    ignoreDefaultArgs: ["--disable-extensions"],
  });
  let worker = browser.serviceWorkers()[0] ?? (await browser.waitForEvent("serviceworker"));
  await wait(async () => (await owner.getState()).extensionStatus === "read-only");
  row("desktop-owner-reports-authenticated-read-only");
  const target = await browser.newPage();
  await target.goto(authority);
  tabId = await worker.evaluate(async (url: string) => {
    const tabs = await (globalThis as any).chrome.tabs.query({});
    return tabs.find((t: any) => t.url === url + "/")?.id;
  }, authority);
  if (!Number.isSafeInteger(tabId)) throw new Error("Target not found");
  await worker.evaluate(async (id: number) => {
    await (globalThis as any).chrome.tabs.update(id, { active: true });
  }, tabId);
  await wait(() =>
    worker.evaluate(
      async ({ id, url }: { id: number; url: string }) => {
        const tabs = await (globalThis as any).chrome.tabs.query({
          active: true,
          lastFocusedWindow: true,
        });
        return tabs.length === 1 && tabs[0].id === id && tabs[0].url === url + "/";
      },
      { id: tabId, url: authority },
    ),
  );
  if ((await owner.requestControl()).status !== "unavailable")
    throw new Error("Control enabled by default");
  row("default-off-refuses-control");
  await owner.setEnabled(true);
  const request = await owner.requestControl();
  if (request.status !== "ok") throw new Error(`Root control request failed: ${request.status}`);
  const details = owner.approvalTarget(request.value.id);
  if (details?.tabId !== tabId || details.origins[0] !== authority)
    throw new Error("Approval target mismatch");
  approvals.decide(request.value.id, true);
  const grant = await owner.grantControl(request.value.id);
  if (grant.status !== "ok") throw new Error("Control grant failed");
  const command = async (command: unknown) =>
    owner.command({ id: NodeCrypto.randomUUID(), taskId: grant.value, command });
  const observed = await command({ type: "observe", includeScreenshot: false, maxNodes: 20 });
  if (observed.status !== "ok" || !JSON.stringify(observed.value).includes("QA test granted page"))
    throw new Error("Read failed");
  row("approved-tab-read-over-real-native-relay");
  await owner.setEnabled(false);
  const afterOff = await command({ type: "observe" });
  if (afterOff.status !== "unavailable") throw new Error("Disabled control remained active");
  const extensionStillAttached = await worker.evaluate(async (tabId: number) => {
    try {
      await (globalThis as any).chrome.debugger.sendCommand({ tabId }, "Page.getFrameTree");
      return true;
    } catch {
      return false;
    }
  }, tabId);
  if (extensionStillAttached) throw new Error("Off left extension debugger attached");
  row("off-revokes-grants-and-detaches");
  await owner.close();
  await wait(
    async () =>
      !(await worker.evaluate(
        async () =>
          (await (globalThis as any).chrome.storage.session.get("workspaceState")).workspaceState,
      )),
  );
  row("shell-close-revokes-without-waiting-for-heartbeat");
  const restarted = await createDesktopBrowserBridge(options);
  if (restarted.status !== "ok") throw new Error("Desktop restart failed");
  owner = restarted.value;
  await wait(async () => (await owner.getState()).extensionStatus === "read-only");
  if (owner.pairing.list().length) throw new Error("Restart invented another pairing approval");
  row("desktop-restart-renews-same-installation");
  current = false;
  for (const invalidate of invalidators) invalidate(() => true);
  await wait(async () => (await owner.getState()).status === "unavailable");
  row("identity-change-disables-owner");
  await NodeFSP.writeFile(
    NodePath.join(evidence, "receipt.json"),
    JSON.stringify(
      {
        status: "pass",
        environment: "isolated headless Chrome with synthetic root source",
        rows,
        notMeasured: ["manual desktop-shell approval click", "real accounts"],
      },
      null,
      2,
    ),
  );
} catch (error) {
  await NodeFSP.writeFile(
    NodePath.join(evidence, "receipt.json"),
    JSON.stringify({ status: "fail", rows, error: String(error) }, null, 2),
  );
  process.exitCode = 1;
  console.error(String(error));
} finally {
  await browser?.close();
  await owner?.close();
  broker.dispose();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

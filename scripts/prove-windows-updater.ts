// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers, effecttsgo/global-date -- standalone CI verifier with no Effect runtime: installs two packaged Windows builds, runs a local test feed, and asserts update, tamper refusal, and state preservation.
import * as HostProcess from "@t3tools/shared/HostProcess";
import { extractFile, uncache } from "@electron/asar";
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { chromium, type Browser, type Page } from "playwright-core";

const FIXTURE_DB = NodePath.join(import.meta.dirname, "fixtures/desktop-launch/statev2.sqlite");
const ASSEMBLE_WINDOWS_SCRIPT = NodePath.join(
  import.meta.dirname,
  "../.github/scripts/assemble-team-windows.mjs",
);
const THREAD_TITLE = "Release launch check";
const THREAD_MESSAGE = "The release opens and shows this thread.";
const SYNTHETIC_APP_NAME = "Updater Proof App";
const SYNTHETIC_APP_MARKER = "Updater Proof App Synthetic Marker 2026";
const STEP_TIMEOUT_MS = 90_000;
const INSTALL_TIMEOUT_MS = 300_000;
const QA_PROFILE = "qa-updater";
const SAVED_APP_URL = /^agentnative-app:\/\/app-[0-9a-f]+-saved\.localapp\.invalid\//;

interface DesktopUpdateStateSnapshot {
  readonly enabled: boolean;
  readonly status: string;
  readonly currentVersion: string;
  readonly availableVersion: string | null;
  readonly downloadedVersion: string | null;
  readonly notAppliedVersion?: string;
  readonly message: string | null;
  readonly errorContext: string | null;
}

interface DesktopUpdateActionSnapshot {
  readonly accepted: boolean;
  readonly completed: boolean;
  readonly state: DesktopUpdateStateSnapshot;
}

interface DesktopUpdateCheckSnapshot {
  readonly checked: boolean;
  readonly state: DesktopUpdateStateSnapshot;
}

interface LocalAppSummary {
  readonly id: string;
  readonly name: string;
}

interface ProofBridgeWindow extends Window {
  desktopBridge?: {
    getUpdateState(): Promise<DesktopUpdateStateSnapshot>;
    checkForUpdate(): Promise<DesktopUpdateCheckSnapshot>;
    downloadUpdate(): Promise<DesktopUpdateActionSnapshot>;
    installUpdate(expectedVersion?: string): Promise<DesktopUpdateActionSnapshot>;
  };
  launcherPackages?: {
    source(request: Record<string, unknown>): Promise<Record<string, unknown>>;
  };
}

const { values } = NodeUtil.parseArgs({
  options: {
    "v1-dir": { type: "string" },
    "v2-dir": { type: "string" },
    v1: { type: "string" },
    v2: { type: "string" },
    "artifacts-dir": { type: "string" },
  },
});

const v1Dir = values["v1-dir"];
const v2Dir = values["v2-dir"];
const v1 = values.v1;
const v2 = values.v2;
if (!v1Dir || !v2Dir || !v1 || !v2) {
  throw new Error(
    "Usage: prove-windows-updater.ts --v1-dir <dir> --v2-dir <dir> --v1 <version> --v2 <version> [--artifacts-dir <dir>]",
  );
}
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "windows-updater-proof");

function readInstalledVersion(installDir: string): string | null {
  try {
    const asarPath = NodePath.join(installDir, "resources", "app.asar");
    if (!NodeFS.existsSync(asarPath)) return null;
    // The installer replaces this file, so a cached header would describe the old one.
    uncache(asarPath);
    const raw = extractFile(asarPath, "package.json").toString("utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : null;
  } catch {
    return null;
  }
}

function listProcessesUnder(prefixDir: string): Array<{ pid: number; path: string }> {
  if (HostProcess.Platform.defaultValue() !== "win32") return [];
  // Windows may report a relaunched app by its long path while tmpdir uses the 8.3 name, so match
  // the unique part below the temporary root.
  const uniquePart = `\\${NodePath.relative(tempRoot, NodePath.resolve(prefixDir))}\\`;
  const result = NodeChildProcess.spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.IndexOf($env:AN_PROC_PART, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { "$($_.ProcessId)|$($_.ExecutablePath)" }`,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, AN_PROC_PART: uniquePart },
      timeout: 30_000,
    },
  );
  if (result.status !== 0 || !result.stdout) return [];
  const entries: Array<{ pid: number; path: string }> = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf("|");
    if (sep <= 0) continue;
    const pid = Number(trimmed.slice(0, sep));
    if (Number.isInteger(pid) && pid > 0) {
      entries.push({ pid, path: trimmed.slice(sep + 1) });
    }
  }
  return entries;
}

function logOpenWindows(): void {
  const result = NodeChildProcess.spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      'Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { "$($_.Id) $($_.Path) [$($_.MainWindowTitle)]" }',
    ],
    { encoding: "utf8", timeout: 30_000 },
  );
  console.error(`[updater-proof] Open windows:\n${result.stdout}`);
}

async function stopProcessesUnder(prefixDir: string): Promise<number> {
  if (HostProcess.Platform.defaultValue() !== "win32") return 0;
  const found = listProcessesUnder(prefixDir);
  for (const entry of found) {
    try {
      process.kill(entry.pid, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (listProcessesUnder(prefixDir).length === 0) break;
    await NodeTimersPromises.setTimeout(500);
  }
  return found.length;
}

const waitForDevToolsEndpoint = (child: NodeChildProcess.ChildProcess) =>
  new Promise<string>((resolve, reject) => {
    let output = "";
    const onData = (chunk: Buffer) => {
      process.stderr.write(chunk);
      output += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (match?.[1]) {
        clearTimeout(timer);
        child.off("exit", onExit);
        resolve(match[1]);
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      reject(new Error(`The app exited (code ${code}, signal ${signal}) before DevTools opened.`));
    };
    const onError = (error: Error) => {
      clearTimeout(timer);
      child.off("exit", onExit);
      reject(error);
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      reject(new Error(`DevTools did not open within ${STEP_TIMEOUT_MS}ms.`));
    }, STEP_TIMEOUT_MS);
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
  });

async function freeLoopbackPort(): Promise<number> {
  const server = NodeHttp.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === "string") throw new Error("No free loopback port.");
  return address.port;
}

// The QA launcher is the only isolated profile that has the app bridge; smoke never gets it.
async function launchPackagedQa(options: {
  readonly executable: string;
  readonly home: string;
  readonly feedPort: number;
}): Promise<{ child: NodeChildProcess.ChildProcess; browser: Browser; page: Page }> {
  const cdpPort = await freeLoopbackPort();
  const inspectorPort = await freeLoopbackPort();
  const child = NodeChildProcess.spawn(
    options.executable,
    [
      "--no-sandbox",
      "--agent-native-proof-qa-reopen",
      "--agent-native-background-proof",
      "--agent-native-proof-no-shortcut",
      "--use-mock-keychain",
      `--agent-native-proof-root=${options.home}`,
      `--agent-native-proof-profile=${QA_PROFILE}`,
      `--agent-native-cdp-port=${cdpPort}`,
      `--agent-native-inspector-port=${inspectorPort}`,
    ],
    {
      stdio: ["ignore", "inherit", "pipe"],
      env: {
        ...process.env,
        T3CODE_TELEMETRY_ENABLED: "false",
        T3CODE_DESKTOP_MOCK_UPDATES: "true",
        T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT: String(options.feedPort),
      },
    },
  );
  const endpoint = await waitForDevToolsEndpoint(child);
  const browser = await chromium.connectOverCDP(endpoint, { timeout: STEP_TIMEOUT_MS });
  const context = browser.contexts()[0];
  if (!context) throw new Error("The app exposed no browser context over DevTools.");
  const page =
    context.pages()[0] ?? (await context.waitForEvent("page", { timeout: STEP_TIMEOUT_MS }));
  await page.waitForURL((url) => url.hostname === "app", {
    waitUntil: "domcontentloaded",
    timeout: STEP_TIMEOUT_MS,
  });
  return { child, browser, page };
}

// Evidence only: a hidden window may not paint, and that must not decide the proof.
async function saveScreenshot(page: Page, name: string): Promise<void> {
  await page
    .screenshot({ path: NodePath.join(artifactsDir, name), timeout: 20_000 })
    .catch((error: unknown) =>
      console.warn(`[updater-proof] No screenshot ${name}: ${String(error)}`),
    );
}

async function waitForUpdateState(
  page: Page,
  predicate: (state: DesktopUpdateStateSnapshot) => boolean,
  description: string,
  timeoutMs = STEP_TIMEOUT_MS,
): Promise<DesktopUpdateStateSnapshot> {
  const deadline = Date.now() + timeoutMs;
  let lastState: DesktopUpdateStateSnapshot | undefined;
  while (Date.now() < deadline) {
    lastState = await page.evaluate(async () => {
      const bridge = (window as ProofBridgeWindow).desktopBridge;
      if (!bridge) throw new Error("desktopBridge is missing");
      return bridge.getUpdateState();
    });
    if (predicate(lastState)) return lastState;
    await NodeTimersPromises.setTimeout(250);
  }
  throw new Error(
    `Timed out waiting for ${description}. Last state: ${JSON.stringify(lastState ?? null)}`,
  );
}

function createFeedServer(options: {
  readonly v2FeedDir: string;
  readonly v2ExeName: string;
  readonly tamperedExePath: string;
}) {
  let mode: "tampered" | "valid" = "tampered";
  const requests: Array<{ mode: string; method: string; url: string; status: number }> = [];

  const handler: NodeHttp.RequestListener = (request, response) => {
    const method = request.method ?? "GET";
    const rawUrl = request.url ?? "/";
    const pathname = new URL(rawUrl, "http://localhost").pathname;

    const finish = (status: number, body?: Buffer | string, contentType?: string) => {
      requests.push({ mode, method, url: pathname, status });
      const headers: Record<string, string | number> = {};
      if (contentType) headers["content-type"] = contentType;
      if (body !== undefined) {
        const buf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
        headers["content-length"] = buf.length;
        response.writeHead(status, headers);
        if (method === "HEAD") response.end();
        else response.end(buf);
        return;
      }
      response.writeHead(status, headers);
      response.end();
    };

    const sendFile = (filePath: string, contentType: string) => {
      const stat = NodeFS.statSync(filePath);
      const rangeHeader = request.headers.range;
      if (typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=")) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader);
        if (match?.[1]) {
          const start = Number(match[1]);
          const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
          if (start <= end && start < stat.size) {
            const length = end - start + 1;
            requests.push({ mode, method, url: pathname, status: 206 });
            response.writeHead(206, {
              "content-type": contentType,
              "content-length": length,
              "content-range": `bytes ${start}-${end}/${stat.size}`,
              "accept-ranges": "bytes",
            });
            if (method === "HEAD") {
              response.end();
              return;
            }
            NodeFS.createReadStream(filePath, { start, end }).pipe(response);
            return;
          }
        }
      }
      requests.push({ mode, method, url: pathname, status: 200 });
      response.writeHead(200, {
        "content-type": contentType,
        "content-length": stat.size,
        "accept-ranges": "bytes",
      });
      if (method === "HEAD") {
        response.end();
        return;
      }
      NodeFS.createReadStream(filePath).pipe(response);
    };

    if (pathname === "/latest.yml") {
      sendFile(NodePath.join(options.v2FeedDir, "latest.yml"), "application/yaml");
      return;
    }
    if (pathname === `/${options.v2ExeName}`) {
      const target =
        mode === "tampered"
          ? options.tamperedExePath
          : NodePath.join(options.v2FeedDir, options.v2ExeName);
      sendFile(target, "application/octet-stream");
      return;
    }
    if (pathname === `/${options.v2ExeName}.blockmap`) {
      if (mode === "tampered") {
        finish(404, "not found", "text/plain");
        return;
      }
      sendFile(
        NodePath.join(options.v2FeedDir, `${options.v2ExeName}.blockmap`),
        "application/octet-stream",
      );
      return;
    }
    finish(404, "not found", "text/plain");
  };

  const serverV4 = NodeHttp.createServer(handler);
  const serverV6 = NodeHttp.createServer(handler);

  return {
    setMode(next: "tampered" | "valid") {
      mode = next;
    },
    requests,
    async start(): Promise<number> {
      await new Promise<void>((resolve, reject) => {
        serverV4.once("error", reject);
        serverV4.listen(0, "127.0.0.1", resolve);
      });
      const address = serverV4.address();
      if (!address || typeof address === "string") {
        throw new Error("Local test feed server failed to bind.");
      }
      const port = address.port;
      await new Promise<void>((resolve) => {
        serverV6.once("error", () => resolve());
        serverV6.listen(port, "::1", resolve);
      });
      return port;
    },
    async close(): Promise<void> {
      const closeOne = (server: NodeHttp.Server) =>
        server.listening
          ? new Promise<void>((resolve) => server.close(() => resolve()))
          : Promise.resolve();
      await Promise.all([closeOne(serverV4), closeOne(serverV6)]);
    },
  };
}

const tempRoot = NodeFS.realpathSync(NodeOS.tmpdir());
const home = NodePath.join(tempRoot, `anq-${NodeCrypto.randomBytes(6).toString("hex")}`);
NodeFS.mkdirSync(home, { mode: 0o700 });
const workRoot = NodeFS.mkdtempSync(NodePath.join(tempRoot, "t3-win-updater-proof-"));
const feedV1Dir = NodePath.join(workRoot, "feed-v1");
const feedV2Dir = NodePath.join(workRoot, "feed-v2");
// Keep installDir free of spaces so NSIS /D=<dir> never needs quoting.
const installDir = NodePath.join(workRoot, "AgentNative");
const profileHome = NodePath.join(home, ".agent-native-desktop-proof", QA_PROFILE);
const t3Home = NodePath.join(profileHome, ".t3-proof");
const profileLocalAppData = NodePath.join(profileHome, "AppData", "Local");

let step = "verifying v1 and v2 release manifests";
let activeChild: NodeChildProcess.ChildProcess | undefined;
let activeBrowser: Browser | undefined;
let feedServer: ReturnType<typeof createFeedServer> | undefined;

try {
  NodeFS.mkdirSync(artifactsDir, { recursive: true });

  // 1. Verify both builds' latest.yml, SHA-512 checksums, and blockmaps via the real publisher assembler.
  NodeChildProcess.execFileSync(
    process.execPath,
    ["--experimental-strip-types", ASSEMBLE_WINDOWS_SCRIPT, NodePath.resolve(v1Dir), feedV1Dir, v1],
    { stdio: "inherit" },
  );
  NodeChildProcess.execFileSync(
    process.execPath,
    ["--experimental-strip-types", ASSEMBLE_WINDOWS_SCRIPT, NodePath.resolve(v2Dir), feedV2Dir, v2],
    { stdio: "inherit" },
  );

  // 2. Install v1 cleanly and verify app-update.yml + installed version.
  step = `installing v1 (${v1})`;
  const v1ExePath = NodePath.join(feedV1Dir, `Agent-Native-${v1}-x64.exe`);
  const v2ExeName = `Agent-Native-${v2}-x64.exe`;
  const v2ExePath = NodePath.join(feedV2Dir, v2ExeName);
  const installV1 = NodeChildProcess.spawnSync(v1ExePath, ["/S", `/D=${installDir}`], {
    stdio: "inherit",
    timeout: INSTALL_TIMEOUT_MS,
  });
  NodeAssert.equal(
    installV1.status,
    0,
    `v1 NSIS installer failed with exit code ${String(installV1.status)}`,
  );

  const installedExe = NodePath.join(installDir, "Agent-Native.exe");
  NodeAssert.ok(NodeFS.existsSync(installedExe), `Missing installed executable: ${installedExe}`);
  const appUpdateYmlPath = NodePath.join(installDir, "resources", "app-update.yml");
  NodeAssert.ok(NodeFS.existsSync(appUpdateYmlPath), `Missing app-update.yml: ${appUpdateYmlPath}`);
  const appUpdateYml = NodeFS.readFileSync(appUpdateYmlPath, "utf8");
  NodeAssert.match(appUpdateYml, /^provider:\s*github\s*$/m);
  NodeAssert.match(appUpdateYml, /^owner:\s*BuilderIO\s*$/m);
  NodeAssert.match(appUpdateYml, /^repo:\s*agent-native-desktop-releases\s*$/m);
  NodeAssert.match(appUpdateYml, /^updaterCacheDirName:\s*\S+\s*$/m);
  NodeAssert.doesNotMatch(appUpdateYml, /^publisherName:/m);
  NodeAssert.equal(readInstalledVersion(installDir), v1, "Installed v1 version mismatch");
  console.log(`[updater-proof] Installed v1 (${v1}) with verified app-update.yml.`);

  // 3. Prepare tampered v2 copy (same size, one flipped byte in the middle) and seed isolated profile.
  step = "preparing tampered v2 fixture and isolated profile";
  const tamperedExePath = NodePath.join(workRoot, `tampered-${v2ExeName}`);
  const v2Bytes = NodeFS.readFileSync(v2ExePath);
  const tamperedBytes = Buffer.from(v2Bytes);
  const flipIndex = Math.floor(tamperedBytes.length / 2);
  tamperedBytes[flipIndex] = (tamperedBytes[flipIndex] ?? 0) ^ 0xff;
  NodeFS.writeFileSync(tamperedExePath, tamperedBytes);

  NodeFS.mkdirSync(NodePath.join(t3Home, "userdata"), { recursive: true });
  NodeFS.copyFileSync(FIXTURE_DB, NodePath.join(t3Home, "userdata", "statev2.sqlite"));

  feedServer = createFeedServer({ v2FeedDir: feedV2Dir, v2ExeName, tamperedExePath });
  const feedPort = await feedServer.start();
  console.log(`[updater-proof] Local test feed listening on http://localhost:${feedPort}`);

  // 4. Launch v1, verify synthetic chat, create+save synthetic app, verify tampered refusal, then download valid v2.
  step = "launching installed v1 against local test feed";
  const v1Session = await launchPackagedQa({ executable: installedExe, home, feedPort });
  activeChild = v1Session.child;
  activeBrowser = v1Session.browser;
  const page1 = v1Session.page;

  step = "verifying synthetic chat in v1";
  const v1Thread = page1.locator("li[data-thread-item]", { hasText: THREAD_TITLE });
  await v1Thread.waitFor({ timeout: STEP_TIMEOUT_MS });
  await v1Thread.click();
  const v1Message = page1.locator('[data-message-role="assistant"]', { hasText: THREAD_MESSAGE });
  await v1Message.waitFor({ timeout: STEP_TIMEOUT_MS });

  step = "creating and saving synthetic local app in v1";
  const createdApp = await page1.evaluate(async () => {
    const launcher = (window as ProofBridgeWindow).launcherPackages;
    if (!launcher) throw new Error("launcherPackages bridge is missing");
    return launcher.source({ action: "create" });
  });
  const syntheticAppId = createdApp.id;
  const syntheticAppWorkspace = createdApp.workspace;
  NodeAssert.ok(
    typeof syntheticAppId === "string" && typeof syntheticAppWorkspace === "string",
    `Unexpected create local app response: ${JSON.stringify(createdApp)}`,
  );
  NodeFS.mkdirSync(NodePath.join(syntheticAppWorkspace, "public"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(syntheticAppWorkspace, "app.json"),
    `${JSON.stringify({ name: SYNTHETIC_APP_NAME })}\n`,
  );
  NodeFS.writeFileSync(
    NodePath.join(syntheticAppWorkspace, "public", "index.html"),
    `<!doctype html><html><body><h1>${SYNTHETIC_APP_MARKER}</h1></body></html>\n`,
  );
  const previewResult = await page1.evaluate(async (id) => {
    return (window as ProofBridgeWindow).launcherPackages!.source({ action: "localPreview", id });
  }, syntheticAppId);
  NodeAssert.ok(
    typeof previewResult.url === "string" && previewResult.url.length > 0,
    `Expected preview URL for synthetic app, got ${JSON.stringify(previewResult)}`,
  );
  const saveResult = await page1.evaluate(
    async ({ id, reviewedUrl }) =>
      (window as ProofBridgeWindow).launcherPackages!.source({
        action: "localSave",
        id,
        reviewedUrl,
      }),
    { id: syntheticAppId, reviewedUrl: previewResult.url },
  );
  NodeAssert.equal(saveResult.changed, true, "Expected synthetic local app save to persist");
  const listBefore = await page1.evaluate(async () => {
    const response = await (window as ProofBridgeWindow).launcherPackages!.source({
      action: "localList",
    });
    return (response.apps ?? []) as LocalAppSummary[];
  });
  const savedAppBefore = listBefore.find((entry) => entry.id === syntheticAppId);
  NodeAssert.ok(
    savedAppBefore && savedAppBefore.name === SYNTHETIC_APP_NAME,
    `Synthetic app missing before update: ${JSON.stringify(listBefore)}`,
  );
  const openBefore = await page1.evaluate(
    async (id) =>
      (window as ProofBridgeWindow).launcherPackages!.source({ action: "localOpen", id }),
    syntheticAppId,
  );
  NodeAssert.match(String(openBefore.url), SAVED_APP_URL, "Synthetic app is not saved in v1");
  console.log(`[updater-proof] Created and saved synthetic app ${syntheticAppId} in v1.`);

  step = "checking for v2 update without silent auto-download";
  const initialState = await waitForUpdateState(
    page1,
    (state) => state.enabled && state.currentVersion === v1 && state.status !== "checking",
    "enabled idle v1 updater state",
  );
  NodeAssert.equal(initialState.downloadedVersion, null, "Unsigned Windows must not auto-download");

  let checkResult = await page1.evaluate(async () =>
    (window as ProofBridgeWindow).desktopBridge!.checkForUpdate(),
  );
  if (!checkResult.checked) {
    await waitForUpdateState(
      page1,
      (state) => state.status !== "checking",
      "startup update check completion",
    );
    checkResult = await page1.evaluate(async () =>
      (window as ProofBridgeWindow).desktopBridge!.checkForUpdate(),
    );
  }
  NodeAssert.equal(checkResult.checked, true, "Manual update check must succeed in v1");
  const availableState = await waitForUpdateState(
    page1,
    (state) => state.status === "available" && state.availableVersion === v2,
    `available state for ${v2}`,
  );
  NodeAssert.equal(
    availableState.downloadedVersion,
    null,
    "Unsigned Windows must stay at available without auto-downloading",
  );
  console.log(`[updater-proof] v1 detected update ${v2} without silent download.`);

  step = "verifying tampered v2 bytes are refused";
  const tamperedDownload = await page1.evaluate(async () =>
    (window as ProofBridgeWindow).desktopBridge!.downloadUpdate(),
  );
  NodeAssert.equal(tamperedDownload.accepted, true);
  NodeAssert.equal(tamperedDownload.completed, false, "Tampered v2 download must fail");
  NodeAssert.equal(tamperedDownload.state.downloadedVersion, null);
  NodeAssert.equal(tamperedDownload.state.errorContext, "download");
  NodeAssert.match(
    tamperedDownload.state.message ?? "",
    /sha512|checksum|mismatch/i,
    `Expected checksum failure message, got: ${String(tamperedDownload.state.message)}`,
  );
  NodeAssert.equal(
    readInstalledVersion(installDir),
    v1,
    "Installed version must remain v1 after tampered update refusal",
  );
  console.log(
    `[updater-proof] Refused tampered v2 bytes as expected: ${tamperedDownload.state.message}`,
  );

  step = "downloading verified v2 installer from local test feed";
  feedServer.setMode("valid");
  const validDownload = await page1.evaluate(async () =>
    (window as ProofBridgeWindow).desktopBridge!.downloadUpdate(),
  );
  NodeAssert.equal(validDownload.accepted, true);
  NodeAssert.equal(
    validDownload.completed,
    true,
    `Valid v2 download failed: ${JSON.stringify(validDownload)}`,
  );
  const downloadedState = await waitForUpdateState(
    page1,
    (state) => state.status === "downloaded" && state.downloadedVersion === v2,
    `downloaded state for ${v2}`,
  );
  await saveScreenshot(page1, "v1-before-install.png");
  console.log(`[updater-proof] Downloaded verified v2 (${downloadedState.downloadedVersion}).`);

  step = "installing verified v2 via user-confirmed installUpdate";
  const v1Exited = new Promise<void>((resolve) => {
    if (v1Session.child.exitCode !== null || v1Session.child.signalCode !== null) {
      resolve();
      return;
    }
    v1Session.child.once("exit", () => resolve());
  });
  void page1
    .evaluate((target) => (window as ProofBridgeWindow).desktopBridge!.installUpdate(target), v2)
    .catch(() => {});

  const exitWinner = await Promise.race([
    v1Exited.then(() => "exited" as const),
    NodeTimersPromises.setTimeout(60_000, "timeout" as const),
  ]);
  NodeAssert.equal(exitWinner, "exited", "v1 did not exit after installUpdate");
  await activeBrowser.close().catch(() => {});
  activeBrowser = undefined;
  activeChild = undefined;

  step = `waiting for NSIS installer to upgrade ${installDir} to ${v2}`;
  const upgradeDeadline = Date.now() + INSTALL_TIMEOUT_MS;
  while (Date.now() < upgradeDeadline) {
    // Read the app only once the installer has gone, so the proof never holds a file it replaces.
    if (
      listProcessesUnder(profileLocalAppData).length === 0 &&
      readInstalledVersion(installDir) === v2
    ) {
      break;
    }
    await NodeTimersPromises.setTimeout(1_000);
  }
  if (readInstalledVersion(installDir) !== v2) logOpenWindows();
  NodeAssert.equal(
    readInstalledVersion(installDir),
    v2,
    `Expected ${installDir} to be upgraded to ${v2}, found ${String(readInstalledVersion(installDir))}`,
  );

  // The installer must start v2 again by itself. Stop only processes in our temp installDir before the CDP reopen.
  step = `waiting for the installer to relaunch v2 (${v2})`;
  const relaunchDeadline = Date.now() + STEP_TIMEOUT_MS;
  let relaunchedProcesses = listProcessesUnder(installDir);
  while (relaunchedProcesses.length === 0 && Date.now() < relaunchDeadline) {
    await NodeTimersPromises.setTimeout(1_000);
    relaunchedProcesses = listProcessesUnder(installDir);
  }
  NodeAssert.ok(relaunchedProcesses.length > 0, "The installer did not relaunch v2");
  await stopProcessesUnder(installDir);
  console.log(`[updater-proof] Upgraded ${installDir} to v2 (${v2}) and it relaunched by itself.`);

  // 5. Reopen updated v2 against the same isolated profile and verify version, chat, and synthetic app.
  step = "reopening updated v2 and verifying preserved chat and synthetic app";
  const v2Session = await launchPackagedQa({ executable: installedExe, home, feedPort });
  activeChild = v2Session.child;
  activeBrowser = v2Session.browser;
  const page2 = v2Session.page;

  const v2State = await waitForUpdateState(
    page2,
    (state) => state.enabled && state.currentVersion === v2 && state.status !== "checking",
    `enabled v2 updater state (${v2})`,
  );
  NodeAssert.equal(
    v2State.notAppliedVersion,
    undefined,
    `v2 unexpectedly flagged notAppliedVersion=${String(v2State.notAppliedVersion)}`,
  );

  let v2Check = await page2.evaluate(async () =>
    (window as ProofBridgeWindow).desktopBridge!.checkForUpdate(),
  );
  if (!v2Check.checked) {
    await waitForUpdateState(
      page2,
      (state) => state.status !== "checking",
      "v2 startup update check completion",
    );
    v2Check = await page2.evaluate(async () =>
      (window as ProofBridgeWindow).desktopBridge!.checkForUpdate(),
    );
  }
  NodeAssert.equal(v2Check.checked, true, "Manual update check must succeed in v2");
  await waitForUpdateState(
    page2,
    (state) => state.status === "up-to-date" && state.currentVersion === v2,
    `up-to-date state for ${v2}`,
  );

  const v2Thread = page2.locator("li[data-thread-item]", { hasText: THREAD_TITLE });
  await v2Thread.waitFor({ timeout: STEP_TIMEOUT_MS });
  await v2Thread.click();
  const v2Message = page2.locator('[data-message-role="assistant"]', { hasText: THREAD_MESSAGE });
  await v2Message.waitFor({ timeout: STEP_TIMEOUT_MS });

  const listAfter = await page2.evaluate(async () => {
    const response = await (window as ProofBridgeWindow).launcherPackages!.source({
      action: "localList",
    });
    return (response.apps ?? []) as LocalAppSummary[];
  });
  const savedAppAfter = listAfter.find((entry) => entry.id === syntheticAppId);
  NodeAssert.ok(
    savedAppAfter && savedAppAfter.name === SYNTHETIC_APP_NAME,
    `Synthetic app was not preserved after update: ${JSON.stringify(listAfter)}`,
  );
  const openAfter = await page2.evaluate(async (id) => {
    return (window as ProofBridgeWindow).launcherPackages!.source({ action: "localOpen", id });
  }, syntheticAppId);
  NodeAssert.match(
    String(openAfter.url),
    SAVED_APP_URL,
    `Saved synthetic app failed to open after update: ${JSON.stringify(openAfter)}`,
  );
  const preservedHtml = NodeFS.readFileSync(
    NodePath.join(syntheticAppWorkspace, "public", "index.html"),
    "utf8",
  );
  NodeAssert.ok(
    preservedHtml.includes(SYNTHETIC_APP_MARKER),
    "Synthetic app workspace files were not preserved after update",
  );

  await saveScreenshot(page2, "v2-after-update.png");

  const proofReport = {
    v1,
    v2,
    appUpdateYml,
    tamperedRejection: {
      accepted: tamperedDownload.accepted,
      completed: tamperedDownload.completed,
      errorContext: tamperedDownload.state.errorContext,
      message: tamperedDownload.state.message,
    },
    validDownloadVersion: downloadedState.downloadedVersion,
    relaunchedAfterInstall: true,
    v2VerifiedVersion: v2State.currentVersion,
    preservedChat: { title: THREAD_TITLE, message: THREAD_MESSAGE },
    preservedSyntheticApp: {
      id: syntheticAppId,
      name: savedAppAfter.name,
      openedUrl: openAfter.url,
    },
    feedRequests: feedServer.requests,
  };
  NodeFS.writeFileSync(
    NodePath.join(artifactsDir, "updater-proof.json"),
    `${JSON.stringify(proofReport, null, 2)}\n`,
  );
  console.log(
    "[updater-proof] PASSED: v1 -> tampered refusal -> verified v2 update -> reopen preserved chat and synthetic app.",
  );
} catch (error) {
  console.error(`[updater-proof] FAILED while ${step}.`);
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
  try {
    const logs = NodePath.join(t3Home, "userdata", "logs");
    if (NodeFS.existsSync(logs)) {
      NodeFS.cpSync(logs, NodePath.join(artifactsDir, "logs"), { recursive: true });
    }
  } catch {
    // Best-effort log capture.
  }
  process.exitCode = 1;
} finally {
  await feedServer?.close().catch(() => {});
  await activeBrowser?.close().catch(() => {});
  if (activeChild && activeChild.exitCode === null && activeChild.signalCode === null) {
    activeChild.kill("SIGTERM");
    await Promise.race([
      new Promise((resolve) => activeChild?.once("exit", resolve)),
      NodeTimersPromises.setTimeout(10_000, undefined, { ref: false }),
    ]);
    if (activeChild.exitCode === null && activeChild.signalCode === null) {
      activeChild.kill("SIGKILL");
    }
  }
  await stopProcessesUnder(installDir);
  await stopProcessesUnder(profileLocalAppData);
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  NodeFS.rmSync(workRoot, { recursive: true, force: true, maxRetries: 5 });
}

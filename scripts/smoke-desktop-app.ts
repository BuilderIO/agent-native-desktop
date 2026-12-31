// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers -- standalone script with no Effect runtime: spawns the packaged app, prints progress, uses plain deadlines
// Launches a packaged desktop app against a seeded T3 home, opens a thread, and checks its
// messages render. Release jobs run it so a build whose backend or bundle cannot start fails
// before it is published.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { chromium, type Browser } from "playwright-core";

// A snapshot from an older build on purpose: the packaged server must migrate it forward, as it
// does for every upgrading user. It holds one project and two threads, nothing else.
const FIXTURE_DB = NodePath.join(import.meta.dirname, "fixtures/desktop-launch/statev2.sqlite");
const THREAD_TITLE = "Release launch check";
const THREAD_MESSAGE = "The release opens and shows this thread.";
const STEP_TIMEOUT_MS = 60_000;

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    // An unpackaged app directory for a plain Electron executable, as PR CI runs it.
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
  },
});
const executable = values.executable;
if (!executable)
  throw new Error(
    "Usage: smoke-desktop-app.ts --executable <app> [--app <dir>] [--artifacts-dir <dir>]",
  );
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-launch-check");

const tempRoot = NodeFS.realpathSync(NodeOS.tmpdir());
const home = NodeFS.mkdtempSync(NodePath.join(tempRoot, "t3-desktop-launch-"));
const t3Home = NodePath.join(home, ".agent-native-desktop-proof", "desktop-smoke", ".t3-proof");
NodeFS.mkdirSync(NodePath.join(t3Home, "userdata"), { recursive: true });
NodeFS.copyFileSync(FIXTURE_DB, NodePath.join(t3Home, "userdata/statev2.sqlite"));

const configuredOverrides =
  process.env.AGENT_NATIVE_APP_URL_OVERRIDES ??
  "mail=http://127.0.0.1:4885,calendar=http://127.0.0.1:4886,team-chat=http://127.0.0.1:4887";
const expectedOverrides = Object.fromEntries(
  configuredOverrides.split(",").map((entry) => {
    const separator = entry.indexOf("=");
    return [entry.slice(0, separator), new URL(entry.slice(separator + 1)).toString()] as const;
  }),
);

// Packaged builds turn off Electron's Node inspector fuse, so Playwright's `_electron.launch`
// (which attaches through `--inspect`) never connects. Chromium's DevTools port still works.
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

let step = "launching the app";
let child: NodeChildProcess.ChildProcess | undefined;
let browser: Browser | undefined;
let loopbackServer: NodeHttp.Server | undefined;
try {
  child = NodeChildProcess.spawn(
    executable,
    [
      ...(values.app ? [NodePath.resolve(values.app)] : []),
      // Linux CI runners do not allow the Chromium sandbox's user namespaces.
      "--no-sandbox",
      "--remote-debugging-port=0",
      "--agent-native-desktop-smoke",
      "--agent-native-proof-no-shortcut",
      `--agent-native-proof-root=${home}`,
      "--agent-native-proof-profile=desktop-smoke",
    ],
    {
      stdio: ["ignore", "inherit", "pipe"],
      // HOME stays real: on macOS a fake HOME has no login keychain, and safeStorage blocks the
      // main process on a keychain dialog. macOS keeps its Electron profile in the runner's HOME.
      env: {
        ...process.env,
        XDG_CONFIG_HOME: NodePath.join(home, ".config"),
        XDG_DATA_HOME: NodePath.join(home, ".local/share"),
        T3CODE_TELEMETRY_ENABLED: "false",
        T3CODE_DISABLE_AUTO_UPDATE: "true",
        AGENT_NATIVE_APP_URL_OVERRIDES: configuredOverrides,
      },
    },
  );
  const endpoint = await waitForDevToolsEndpoint(child);
  browser = await chromium.connectOverCDP(endpoint, { timeout: STEP_TIMEOUT_MS });
  // A backend that never starts leaves no window, or only the "could not start" window, so the
  // thread wait below fails either way and its screenshot shows the startup error.
  step = "waiting for the first window";
  const context = browser.contexts()[0];
  if (!context) throw new Error("The app exposed no browser context over DevTools.");
  const page =
    context.pages()[0] ?? (await context.waitForEvent("page", { timeout: STEP_TIMEOUT_MS }));
  // CDP can attach to a blank window while Electron is still loading the app.
  step = "waiting for the desktop renderer";
  const thread = page.locator("li[data-thread-item]", { hasText: THREAD_TITLE });
  const rendererDeadline = Date.now() + STEP_TIMEOUT_MS;
  const waitForRenderer = (timeout: number) =>
    page.waitForURL((url) => url.hostname === "app", { waitUntil: "domcontentloaded", timeout });
  try {
    await waitForRenderer(STEP_TIMEOUT_MS);
  } catch (error) {
    // A failed navigation can reject waitForURL before it matches the app.
    if (
      !(error instanceof Error) ||
      !/^(?:page\.waitForURL: )?net::ERR_BLOCKED_BY_CLIENT\b/.test(error.message)
    )
      throw error;
    console.warn("Desktop startup navigation was blocked. Checking renderer readiness.");
    const remaining = rendererDeadline - Date.now();
    if (remaining <= 0) throw error;
    await thread.waitFor({ state: "visible", timeout: remaining });
    const left = rendererDeadline - Date.now();
    if (left <= 0) throw error;
    await waitForRenderer(left);
  }
  const applicationUrl = page.url();
  step = "checking loopback smoke boundaries";
  loopbackServer = NodeHttp.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("local-ok");
  });
  await new Promise<void>((resolve, reject) => {
    loopbackServer!.once("error", reject);
    loopbackServer!.listen(0, "127.0.0.1", resolve);
  });
  const address = loopbackServer.address();
  if (!address || typeof address === "string") throw new Error("Loopback test server did not bind");
  await page.goto(`http://127.0.0.1:${address.port}/`, { timeout: STEP_TIMEOUT_MS });
  if ((await page.locator("body").innerText()) !== "local-ok")
    throw new Error("Electron could not load a local 127.0.0.1 page");
  const localResponse = await new Promise<{
    readonly statusCode: number | undefined;
    readonly body: string;
  }>((resolve, reject) => {
    NodeHttp.get(`http://127.0.0.1:${address.port}/`, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => resolve({ statusCode: response.statusCode, body }));
    }).once("error", reject);
  });
  if (localResponse.statusCode !== 200 || localResponse.body !== "local-ok")
    throw new Error("Node local fetch failed during desktop smoke");
  const deniedFetch = await page.evaluate(async () => {
    try {
      await window.fetch("https://example.com/", { mode: "no-cors" });
      return false;
    } catch {
      return true;
    }
  });
  const deniedRawIp = await page.evaluate(async () => {
    try {
      await window.fetch("https://1.1.1.1/", { mode: "no-cors" });
      return false;
    } catch {
      return true;
    }
  });
  const deniedWebSocket = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const socket = new WebSocket("wss://example.com/");
        const timer = window.setTimeout(() => {
          socket.close();
          resolve(false);
        }, 5_000);
        socket.addEventListener("error", () => {
          window.clearTimeout(timer);
          resolve(true);
        });
        socket.addEventListener("open", () => {
          window.clearTimeout(timer);
          socket.close();
          resolve(false);
        });
      }),
  );
  const deniedServiceWorker = await page.evaluate(async () => {
    try {
      await navigator.serviceWorker.register("/smoke-service-worker.js");
      return false;
    } catch {
      return true;
    }
  });
  const deniedPageNavigation = await page.evaluate(
    () => window.open("https://example.com/", "_blank") === null,
  );
  if (
    !deniedPageNavigation ||
    !deniedFetch ||
    !deniedRawIp ||
    !deniedWebSocket ||
    !deniedServiceWorker
  )
    throw new Error("A browser non-loopback or service-worker smoke request was not refused");
  console.log("Real Electron smoke network proof passed (7 cases).");
  await page.goto(applicationUrl, { timeout: STEP_TIMEOUT_MS });
  try {
    step = `finding "${THREAD_TITLE}" in the sidebar`;
    try {
      await thread.waitFor({ timeout: STEP_TIMEOUT_MS });
    } catch (firstError) {
      // The reload above can race backend startup: the renderer may fetch
      // its thread list before the backend is ready and never refresh it.
      // Measured 2026-12-31 (v0.2.2692 x64): backend ready 51s after window
      // creation vs 5s on arm64, consuming the whole first wait. Reload
      // once the backend had its chance and wait a full budget again; a
      // genuinely missing thread still fails on the second wait.
      if (!(firstError instanceof Error) || !/Timeout \d+ms exceeded/.test(firstError.message))
        throw firstError;
      await page.reload({ timeout: STEP_TIMEOUT_MS });
      await thread.waitFor({ timeout: STEP_TIMEOUT_MS });
    }
    step = "opening the thread";
    await thread.click();
    const message = page.locator('[data-message-role="assistant"]', { hasText: THREAD_MESSAGE });
    await message.waitFor({ timeout: STEP_TIMEOUT_MS });
    await message.scrollIntoViewIfNeeded();
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    await page.screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 });
  } catch (error) {
    try {
      NodeFS.mkdirSync(artifactsDir, { recursive: true });
      await page.screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 });
    } catch (artifactError) {
      console.error("Could not save the smoke check screenshot.", artifactError);
    }
    throw error;
  }
  step = "submitting the mod sharing waitlist form";
  const signup = await page.evaluate(async () => {
    const response = await window.fetch("/api/mod-sharing-waitlist", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "desktop-smoke@example.com" }),
      signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, body: await response.text() };
  });
  if (signup.status !== 200 || JSON.parse(signup.body).ok !== true)
    throw new Error(`The bundled waitlist endpoint returned HTTP ${signup.status}.`);
  console.log("Desktop launch check passed: the app opened and showed the seeded thread.");
  const resolvedOverrides = await page.evaluate(
    () =>
      (window as Window & { desktopBridge?: { smokeAppUrlOverrides?: Record<string, string> } })
        .desktopBridge?.smokeAppUrlOverrides,
  );
  if (
    !resolvedOverrides ||
    Object.entries(expectedOverrides).some(([appId, url]) => resolvedOverrides[appId] !== url) ||
    Object.keys(resolvedOverrides).length !== Object.keys(expectedOverrides).length
  )
    throw new Error("Desktop renderer did not receive the expected smoke overrides");
  console.log(
    `[agent-native-apps] resolved smoke overrides: ${Object.entries(resolvedOverrides)
      .map(([appId, url]) => `${appId}=${url}`)
      .join(",")}`,
  );
} catch (error) {
  console.error(`Desktop launch check failed while ${step}.`);
  console.error(error instanceof Error ? error.message : error);
  try {
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    const logs = NodePath.join(t3Home, "userdata/logs");
    if (NodeFS.existsSync(logs)) {
      NodeFS.cpSync(logs, NodePath.join(artifactsDir, "logs"), { recursive: true });
      const serverLog = NodePath.join(logs, "server-child.log");
      if (NodeFS.existsSync(serverLog)) {
        console.error("\nLast backend output (server-child.log):");
        console.error(NodeFS.readFileSync(serverLog, "utf8").split("\n").slice(-20).join("\n"));
      }
    }
  } catch (artifactError) {
    console.error("Could not save smoke check artifacts.", artifactError);
  }
  process.exitCode = 1;
} finally {
  if (loopbackServer?.listening)
    await new Promise<void>((resolve) => loopbackServer!.close(() => resolve()));
  if (child && child.exitCode === null && child.signalCode === null) {
    // Keep cleanup scoped to the numeric Electron PID captured from this launch.
    const childPid = child.pid;
    const exited = new Promise((resolve) => child?.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exited, NodeTimersPromises.setTimeout(10_000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) {
      if (childPid === undefined) {
        console.error("Desktop launch cleanup failed: Electron launch has no process id.");
        process.exitCode = 1;
        child.kill("SIGKILL");
      } else if (HostProcess.Platform.defaultValue() === "win32") {
        if (!child.kill("SIGKILL") && child.exitCode === null && child.signalCode === null) {
          console.error("Desktop launch cleanup failed: Electron process could not be terminated.");
          process.exitCode = 1;
        }
      } else {
        try {
          process.kill(childPid, "SIGKILL");
        } catch (error) {
          if ((error as { code?: string } | null)?.code !== "ESRCH") {
            console.error(
              `Desktop launch cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
            );
            process.exitCode = 1;
          }
        }
      }
    }
  }
  // Closing while the app still runs can wait 30s for a reply that never comes.
  await browser?.close().catch(() => {});
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}

#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off -- Standalone hidden real-Electron QA verifier runs directly under Node.
// @effect-diagnostics globalDate:off -- Verifier records timestamps and bounded deadlines.
// @effect-diagnostics globalTimers:off -- Verifier waits on CDP/UI readiness with bounded timeouts.
// @effect-diagnostics globalConsole:off -- Verifier reports structured pass/fail lines to stdout/stderr.
// Zero-focus-stealing real-Electron Store journey verifier.
// Boots the real Electron app in --agent-native-background-proof + --agent-native-proof-qa mode
// against a private temp proof root (never touching ~/.agent-native-desktop or ~/.t3) and exercises
// the real preload/IPC/renderer seam with zero sourceClient/library mocks.
//
// Example:
//   node apps/desktop/scripts/verify-store-journey-headless.ts --app figcraft --artifacts-dir /tmp/qa-store
//
// `--app all` requests Get on every free, signed-out Get card the Store renders on this host (no hand-kept list),
// dismisses each request, checks nothing installs or replays, and reopens cold once at the end.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import type { Browser, Page } from "playwright-core";
import {
  classifyGetDialog,
  dedupeTargets,
  findSilentSkips,
  setDifference,
  type ClassifiedTarget,
  type RenderedGetCard,
  type TargetOutcome,
} from "./store-journey-targets.ts";

interface CheckResult {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: Record<string, unknown>;
}

interface FrontmostProcess {
  readonly name: string;
  readonly pid: number | null;
}

interface MainWindowInspection {
  readonly id: number;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly origin: string | null;
}

interface MainProcessInspection {
  readonly userData: string;
  readonly processId: number;
  readonly windows: readonly MainWindowInspection[];
}

interface AppTarget {
  readonly id: string;
  readonly name: string;
  readonly supportsPackageFaultInjection: boolean;
}

const KNOWN_APP_TARGETS: Readonly<Record<string, AppTarget>> = {
  drawio: { id: "drawio", name: "draw.io Desktop", supportsPackageFaultInjection: false },
  figcraft: { id: "figcraft", name: "FigCraft", supportsPackageFaultInjection: true },
  vectorcraft: { id: "vectorcraft", name: "VectorCraft", supportsPackageFaultInjection: true },
  photocraft: { id: "photocraft", name: "PhotoCraft", supportsPackageFaultInjection: true },
  lightcraft: { id: "lightcraft", name: "LightCraft", supportsPackageFaultInjection: true },
  pdfcraft: { id: "pdfcraft", name: "PdfCraft", supportsPackageFaultInjection: true },
  filmcraft: { id: "filmcraft", name: "FilmCraft", supportsPackageFaultInjection: true },
  excalidraw: { id: "excalidraw", name: "Excalidraw", supportsPackageFaultInjection: false },
  squoosh: { id: "squoosh", name: "Squoosh", supportsPackageFaultInjection: false },
};

const RAW_IPC_ERROR_PATTERN = /Error invoking remote method|LauncherPackageError:/i;
const STEP_TIMEOUT_MS = 60_000;

const { values } = NodeUtil.parseArgs({
  options: {
    app: { type: "string", default: "figcraft" },
    executable: { type: "string" },
    "desktop-dir": { type: "string" },
    "artifacts-dir": { type: "string" },
    "idle-guard-seconds": { type: "string", default: "0" },
    "skip-fault-injection": { type: "boolean", default: false },
    "skip-cold-reopen": { type: "boolean", default: false },
    // The default journey is the disconnected one: Get asks for an AI connection and the user dismisses it.
    // This opts into the connected-account install (fault, retry, cold reopen) and needs a profile that already has one.
    "authenticated-install": { type: "boolean", default: false },
    "strict-mods-detail": { type: "boolean", default: false },
    "keep-profile": { type: "boolean", default: false },
    // Budget for the `--app all` request loop. Targets not reached inside it fail, they are never skipped.
    "all-budget-seconds": { type: "string", default: "360" },
  },
});

const authenticatedInstall = values["authenticated-install"] === true;
const appIdArg = (values.app ?? "figcraft").trim().toLowerCase();
const allMode = appIdArg === "all";
if (allMode && authenticatedInstall) {
  throw new Error(
    "--app all only covers the signed-out Get journey; drop --authenticated-install.",
  );
}
const allBudgetMs = Number.parseFloat(values["all-budget-seconds"] ?? "360") * 1_000;
if (!Number.isFinite(allBudgetMs) || allBudgetMs <= 0) {
  throw new Error(`Invalid --all-budget-seconds: ${values["all-budget-seconds"]}`);
}
const appTarget: AppTarget = KNOWN_APP_TARGETS[appIdArg] ?? {
  id: appIdArg,
  name: appIdArg,
  supportsPackageFaultInjection: false,
};

const scriptDir = import.meta.dirname;
const desktopDir = NodePath.resolve(values["desktop-dir"] ?? NodePath.resolve(scriptDir, ".."));
const repoRoot = NodePath.resolve(desktopDir, "..", "..");
const desktopRequire = NodeModule.createRequire(NodePath.join(desktopDir, "package.json"));
const electronPath = values.executable
  ? NodePath.resolve(values.executable)
  : (desktopRequire("electron") as string);
const { chromium } = desktopRequire("playwright-core") as typeof import("playwright-core");

const artifactsDir = values["artifacts-dir"] ? NodePath.resolve(values["artifacts-dir"]) : null;
if (artifactsDir) NodeFS.mkdirSync(artifactsDir, { recursive: true });

const idleGuardSeconds = Number.parseFloat(values["idle-guard-seconds"] ?? "0");
if (!Number.isFinite(idleGuardSeconds) || idleGuardSeconds < 0) {
  throw new Error(`Invalid --idle-guard-seconds: ${values["idle-guard-seconds"]}`);
}

// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone verifier checks host OS.
const hostPlatform = NodeOS.platform();

function readMacHidIdleSeconds(): number | null {
  if (hostPlatform !== "darwin") return null;
  const result = NodeChildProcess.spawnSync("ioreg", ["-c", "IOHIDSystem"], {
    encoding: "utf8",
    timeout: 5_000,
  });
  if (result.status !== 0) return null;
  const match = /"HIDIdleTime"\s*=\s*(\d+)/.exec(result.stdout);
  if (!match?.[1]) return null;
  return Number(match[1]) / 1e9;
}

async function waitForHumanIdleIfRequested(): Promise<void> {
  if (idleGuardSeconds <= 0 || hostPlatform !== "darwin") return;
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const idle = readMacHidIdleSeconds();
    if (idle === null || idle >= idleGuardSeconds) return;
    await NodeTimersPromises.setTimeout(2_000);
  }
  throw new Error(
    `Host had active human input for 120s (required >= ${idleGuardSeconds}s HIDIdleTime).`,
  );
}

function getFrontmostMacProcess(): FrontmostProcess | null {
  if (hostPlatform !== "darwin") return null;
  const result = NodeChildProcess.spawnSync(
    "osascript",
    [
      "-e",
      'tell application "System Events" to get {name, unix id} of first application process whose frontmost is true',
    ],
    { encoding: "utf8", timeout: 5_000 },
  );
  if (result.status !== 0) return null;
  const raw = result.stdout.trim();
  const comma = raw.lastIndexOf(",");
  if (comma < 0) return { name: raw, pid: null };
  const name = raw.slice(0, comma).trim();
  const pid = Number.parseInt(raw.slice(comma + 1).trim(), 10);
  return { name, pid: Number.isFinite(pid) ? pid : null };
}

async function reserveFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not reserve loopback port.")));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

function inspectMainProcess(inspectorPort: number) {
  return readProof<MainProcessInspection>(inspectorPort, "inspect()");
}

async function readProof<T>(inspectorPort: number, request: string): Promise<T | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${inspectorPort}/json`);
    if (!response.ok) return null;
    const targets = (await response.json()) as Array<{ webSocketDebuggerUrl?: string }>;
    const wsUrl = targets[0]?.webSocketDebuggerUrl;
    if (!wsUrl) return null;

    return await new Promise<T | null>((resolve) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        resolve(null);
      }, 5_000);
      ws.addEventListener("open", () => {
        ws.send(
          JSON.stringify({
            id: 1,
            method: "Runtime.evaluate",
            params: {
              expression: `(async () => JSON.stringify(await globalThis.__agentNativeProof?.${request} ?? null))()`,
              awaitPromise: true,
              returnByValue: true,
            },
          }),
        );
      });
      ws.addEventListener("message", (event) => {
        try {
          const payload = JSON.parse(String(event.data)) as {
            id?: number;
            result?: { result?: { value?: string } };
          };
          if (payload.id !== 1) return;
          clearTimeout(timer);
          ws.close();
          const raw = payload.result?.result?.value;
          resolve(raw ? (JSON.parse(raw) as T) : null);
        } catch {
          clearTimeout(timer);
          ws.close();
          resolve(null);
        }
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        resolve(null);
      });
    });
  } catch {
    return null;
  }
}

interface LaunchedSession {
  readonly child: NodeChildProcess.ChildProcess;
  readonly browser: Browser;
  readonly page: Page;
  readonly cdpPort: number;
  readonly inspectorPort: number;
  readonly pid: number;
  readonly stderr: string[];
  readonly consoleErrors: Array<{ readonly step: string; readonly text: string }>;
  readonly pageErrors: Array<{ readonly step: string; readonly message: string }>;
  setStep: (step: string) => void;
}

async function launchHiddenSession(options: {
  readonly proofRoot: string;
  readonly profile: string;
  readonly reopen: boolean;
}): Promise<LaunchedSession> {
  await waitForHumanIdleIfRequested();
  const cdpPort = await reserveFreeLoopbackPort();
  const inspectorPort = await reserveFreeLoopbackPort();
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_DISABLE_AUTO_UPDATE: "true",
  };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const keychainArg = hostPlatform === "linux" ? "--password-store=basic" : "--use-mock-keychain";
  // Linux CI and container runners disallow Chromium user-namespace sandboxing (matching smoke-desktop-app.ts).
  const electronArgs = [
    desktopDir,
    "--no-sandbox",
    // Allow Chromium's software WebGL fallback in the isolated Xvfb journey.
    ...(hostPlatform === "linux" ? ["--enable-unsafe-swiftshader"] : []),
    options.reopen ? "--agent-native-proof-qa-reopen" : "--agent-native-proof-qa",
    "--agent-native-background-proof",
    "--agent-native-proof-no-shortcut",
    keychainArg,
    `--agent-native-proof-root=${options.proofRoot}`,
    `--agent-native-proof-profile=${options.profile}`,
    `--agent-native-cdp-port=${cdpPort}`,
    `--agent-native-inspector-port=${inspectorPort}`,
  ];

  const stderr: string[] = [];
  const child = NodeChildProcess.spawn(electronPath, electronArgs, {
    cwd: repoRoot,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr.push(chunk.toString());
  });
  const pid = child.pid;
  if (!pid) throw new Error("Failed to spawn Electron process.");

  const deadline = Date.now() + STEP_TIMEOUT_MS;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Electron exited early with code ${child.exitCode}:\n${stderr.join("").slice(-2000)}`,
      );
    }
    try {
      const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      if (response.ok) {
        const list = (await response.json()) as Array<{ type?: string; url?: string }>;
        if (
          list.some(
            (item) => item.type === "page" && item.url && !item.url.startsWith("devtools://"),
          )
        ) {
          ready = true;
          break;
        }
      }
    } catch {
      // CDP endpoint not yet listening.
    }
    await NodeTimersPromises.setTimeout(300);
  }
  if (!ready) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
    throw new Error(
      `Timed out waiting for Electron CDP on 127.0.0.1:${cdpPort}:\n${stderr.join("").slice(-2000)}`,
    );
  }

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((candidate) => !candidate.url().startsWith("devtools://"));
  if (!page) {
    await browser.close().catch(() => {});
    throw new Error("Could not find main Electron renderer page over CDP.");
  }

  let currentStep = options.reopen ? "reopen-boot" : "fresh-boot";
  const consoleErrors: Array<{ readonly step: string; readonly text: string }> = [];
  const pageErrors: Array<{ readonly step: string; readonly message: string }> = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push({ step: currentStep, text: message.text() });
    }
  });
  page.on("pageerror", (error) => {
    pageErrors.push({ step: currentStep, message: error.message });
  });

  await page.waitForLoadState("domcontentloaded");
  await NodeTimersPromises.setTimeout(2_000);

  return {
    child,
    browser,
    page,
    cdpPort,
    inspectorPort,
    pid,
    stderr,
    consoleErrors,
    pageErrors,
    setStep: (step: string) => {
      currentStep = step;
    },
  };
}

async function stopSession(session: LaunchedSession | undefined): Promise<void> {
  if (!session) return;
  await session.browser.close().catch(() => {});
  if (session.child.exitCode === null) {
    try {
      process.kill(session.pid, "SIGTERM");
    } catch {
      return;
    }
    const deadline = Date.now() + 6_000;
    while (Date.now() < deadline && session.child.exitCode === null) {
      await NodeTimersPromises.setTimeout(150);
    }
    if (session.child.exitCode === null) {
      try {
        process.kill(session.pid, "SIGKILL");
      } catch {
        // Already exited.
      }
    }
  }
}

function isLocalEditionUrl(url: string, appId: string): boolean {
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol === "agent-native-proof:" ||
      parsed.protocol === "t3code:" ||
      parsed.protocol === "t3code-dev:"
    ) {
      return (
        parsed.hostname === `${appId}.artcraft.invalid` ||
        parsed.hostname === `${appId}.localapp.invalid`
      );
    }
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function welcomeAction(page: Page) {
  return page.getByRole("button", { name: "Browse the Store", exact: true });
}

async function captureScreenshot(page: Page, name: string): Promise<void> {
  if (!artifactsDir) return;
  const target = NodePath.join(artifactsDir, `${name}.png`);
  // Playwright waits for a compositor frame that a hidden Linux window may never send.
  if (hostPlatform === "linux" && activeSession?.page === page) {
    // A route can change during the first capture. Re-resolve the exact window once.
    for (let attempt = 0; attempt < 2; attempt++) {
      const png = await readProof<string>(
        activeSession.inspectorPort,
        `captureHiddenPage(${JSON.stringify(page.url())})`,
      );
      if (png) {
        NodeFS.writeFileSync(target, png, "base64");
        return;
      }
    }
  }
  await page.screenshot({ path: target, timeout: 2_500 }).catch(() => {
    skip(`screenshot:${name}`, "The hidden window did not return a frame.");
  });
}

async function countBrokenImages(page: Page): Promise<readonly string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll("img"))
      .filter((img) => img.complete && img.naturalWidth === 0)
      .map((img) => img.src.slice(0, 120)),
  );
}

type InstallSnapshot = {
  readonly dialogOpen: boolean;
  readonly alertCount: number;
  readonly inProgress: boolean;
  readonly frames: number;
  readonly dialogText: string;
};

async function installSnapshot(page: Page): Promise<InstallSnapshot> {
  return page.evaluate(() => {
    const dialog = document.querySelector(
      '[role="dialog"][aria-label="Connect AI"], [role="dialog"]',
    );
    return {
      dialogOpen: dialog !== null,
      alertCount: document.querySelectorAll('[role="alert"]').length,
      inProgress: /Downloading|Preparing|Installing|Waiting for approval/i.test(
        document.body.innerText,
      ),
      frames: Array.from(document.querySelectorAll("iframe")).filter((frame) => {
        const rect = frame.getBoundingClientRect();
        return (
          (frame.getAttribute("src") ?? "").length > 0 && rect.width > 200 && rect.height > 200
        );
      }).length,
      dialogText: dialog instanceof HTMLElement ? dialog.innerText : "",
    };
  });
}

// Nothing may start or reopen after a dismissed request, however long we watch.
async function watchForReplay(page: Page, durationMs: number): Promise<InstallSnapshot | null> {
  const deadline = Date.now() + durationMs;
  while (Date.now() < deadline) {
    const snapshot = await installSnapshot(page);
    if (
      snapshot.dialogOpen ||
      snapshot.alertCount > 0 ||
      snapshot.inProgress ||
      snapshot.frames > 0
    ) {
      return snapshot;
    }
    await NodeTimersPromises.setTimeout(400);
  }
  return null;
}

// Reads every Get card the Store renders right now, scrolling so lazily rendered rows are included.
async function enumerateGetCards(page: Page): Promise<readonly RenderedGetCard[]> {
  await page.locator("input[placeholder*='Search' i]").first().fill("");
  await NodeTimersPromises.setTimeout(700);
  const found = new Map<string, RenderedGetCard>();
  let atEndPasses = 0;
  for (let pass = 0; pass < 60 && atEndPasses < 2; pass++) {
    const snapshot = await page.evaluate(() => {
      const buttons = Array.from(
        document.querySelectorAll<HTMLButtonElement>("button[aria-label^='Get ']"),
      ).filter((button) => !button.closest('[role="dialog"]'));
      const cards = buttons.map((button) => {
        const label = (button.getAttribute("aria-label") ?? "").replace(/^Get /, "");
        // The card is the widest ancestor that still holds only this one Get button.
        let card: HTMLElement = button;
        while (
          card.parentElement &&
          card.parentElement.querySelectorAll("button[aria-label^='Get ']").length === 1
        ) {
          card = card.parentElement;
        }
        return {
          name: label,
          disabled: button.disabled || button.getAttribute("aria-disabled") === "true",
          cardText: card.innerText.slice(0, 600),
        };
      });
      let scroller: HTMLElement | null = buttons[0]?.parentElement ?? null;
      while (
        scroller &&
        !(
          scroller.scrollHeight > scroller.clientHeight + 4 &&
          /auto|scroll/.test(getComputedStyle(scroller).overflowY)
        )
      ) {
        scroller = scroller.parentElement;
      }
      const target = scroller ?? (document.scrollingElement as HTMLElement | null);
      let atEnd = true;
      if (target) {
        const before = target.scrollTop;
        target.scrollTop = before + Math.max(200, target.clientHeight * 0.8);
        atEnd = target.scrollTop === before;
      }
      return { cards, atEnd };
    });
    for (const card of snapshot.cards) {
      const prior = found.get(card.name);
      // Keep the unavailable or paid reading of a repeated card.
      if (!prior || (card.disabled && !prior.disabled)) found.set(card.name, card);
    }
    atEndPasses = snapshot.atEnd ? atEndPasses + 1 : 0;
    await NodeTimersPromises.setTimeout(250);
  }
  await page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>("main, main *")) {
      if (element.scrollTop > 0) element.scrollTop = 0;
    }
  });
  return [...found.values()];
}

async function openStoreApps(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Store", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(800);
  await page.getByRole("tab", { name: "Apps", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(800);
}

let allTargets: readonly ClassifiedTarget[] = [];
const allUnavailable: Array<{ readonly name: string; readonly reason: string }> = [];
const allPaid: Array<{ readonly name: string; readonly reason: string }> = [];
const allOutcomes: TargetOutcome[] = [];
const dialogKinds = { consent: 0, "github-import": 0, other: 0 };

function mentionsName(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, "i").test(text);
}

async function runAllTargets(session: LaunchedSession): Promise<void> {
  const page = session.page;
  session.setStep("all-discover");
  await openStoreApps(page);
  allTargets = dedupeTargets(await enumerateGetCards(page));
  for (const target of allTargets) {
    if (target.kind === "unavailable") {
      allUnavailable.push({ name: target.name, reason: target.reason ?? "" });
      console.log(`UNAVAILABLE ${target.name} ${target.reason ?? ""}`);
    } else if (target.kind === "paid") {
      allPaid.push({ name: target.name, reason: target.reason ?? "" });
      console.log(`PAID ${target.name} ${target.reason ?? ""}`);
    }
  }
  const requestable = allTargets.filter((target) => target.kind === "requestable");
  const names = allTargets.map((target) => target.name);
  record("store-get-all:discovered-from-rendered-cards", requestable.length > 0, {
    requestable: requestable.length,
    unavailable: allUnavailable,
    paid: allPaid,
    names,
  });

  const searchInput = page.locator("input[placeholder*='Search' i]").first();
  const deadline = Date.now() + allBudgetMs;
  let screenshotted = false;

  for (const [index, target] of requestable.entries()) {
    if (Date.now() > deadline) {
      // A target we never reached is a failure, never a silent skip.
      for (const rest of requestable.slice(index)) {
        allOutcomes.push({ name: rest.name, ok: false });
        record(`store-get-all:${rest.name}`, false, {
          reason: `Not reached within the ${allBudgetMs / 1_000}s budget. Shard with a smaller set or raise --all-budget-seconds.`,
        });
      }
      break;
    }
    session.setStep(`all-get:${target.name}`);
    try {
      await searchInput.fill(target.name);
      await NodeTimersPromises.setTimeout(150);
      const getButtons = page.getByRole("button", { name: `Get ${target.name}`, exact: true });
      const matches = await getButtons.count();
      if (matches !== 1) {
        allOutcomes.push({ name: target.name, ok: false });
        record(`store-get-all:${target.name}`, false, { reason: "Exact card not unique", matches });
        continue;
      }
      await getButtons.first().click();
      // Signed out, Get opens the Connect AI consent, or the GitHub import dialog for repository apps.
      const dialog = page.getByRole("dialog").first();
      const opened = await dialog
        .waitFor({ state: "visible", timeout: 8_000 })
        .then(() => true)
        .catch(() => false);
      if (!opened) {
        const evidence = await installSnapshot(page);
        await captureScreenshot(page, `fail-${target.name.replace(/[^\w]+/g, "-")}`);
        allOutcomes.push({ name: target.name, ok: false });
        record(`store-get-all:${target.name}`, false, {
          reason: "Get opened no dialog and showed no result",
          url: page.url(),
          evidence,
        });
        continue;
      }
      if (!screenshotted) {
        screenshotted = true;
        // The dialog is in the accessibility tree while still transparent.
        await page
          .waitForFunction(
            () =>
              Array.from(document.querySelectorAll('[role="dialog"]')).some(
                (node) =>
                  !node.hasAttribute("data-starting-style") &&
                  getComputedStyle(node).opacity === "1",
              ),
            undefined,
            { timeout: 5_000 },
          )
          .catch(() => {});
        await captureScreenshot(page, "06-connect-ai-consent");
      }
      const dialogText = (await dialog.innerText()).trim();
      const duringConsent = await installSnapshot(page);
      const { kind, namesTarget, wrongTarget } = classifyGetDialog(dialogText, target.name, names);
      // Alternate Escape and the dialog's own button so both ways of dismissing are covered.
      const dismissWith = index % 2 === 0 ? "Escape" : kind === "consent" ? "Close" : "Cancel";
      if (dismissWith === "Escape") await page.keyboard.press("Escape");
      else {
        await dialog
          .getByRole("button", { name: dismissWith, exact: true })
          .click({ timeout: 5_000 });
      }
      await dialog.waitFor({ state: "hidden", timeout: 10_000 });
      const replay = await watchForReplay(page, 600);
      const offeredAgain = await getButtons
        .first()
        .isEnabled()
        .catch(() => false);
      const ok =
        kind !== "other" &&
        namesTarget &&
        wrongTarget === null &&
        !RAW_IPC_ERROR_PATTERN.test(dialogText) &&
        // The consent and import dialogs hold no running install: no frame, alert or progress.
        duringConsent.frames === 0 &&
        duringConsent.alertCount === 0 &&
        replay === null &&
        offeredAgain;
      dialogKinds[kind] += 1;
      allOutcomes.push({ name: target.name, ok });
      record(`store-get-all:${target.name}`, ok, {
        kind,
        dismissWith,
        namesTarget,
        wrongTarget,
        frames: duringConsent.frames,
        alerts: duringConsent.alertCount,
        replay,
        offeredAgain,
        ...(ok ? {} : { dialogText: dialogText.slice(0, 300) }),
      });
    } catch (error) {
      allOutcomes.push({ name: target.name, ok: false });
      record(`store-get-all:${target.name}`, false, {
        message: error instanceof Error ? error.message : String(error),
      });
      // Leave nothing open for the next target.
      await page.keyboard.press("Escape").catch(() => {});
    }
  }

  const silentSkips = findSilentSkips(allTargets, allOutcomes);
  record(
    "store-get-all:every-target-accounted-for",
    silentSkips.length === 0 &&
      allOutcomes.length + allUnavailable.length + allPaid.length === allTargets.length,
    {
      discovered: allTargets.length,
      requested: allOutcomes.length,
      unavailable: allUnavailable.length,
      paid: allPaid.length,
      silentSkips,
    },
  );

  // Navigation after the requests must not install, replay or reopen anything.
  session.setStep("all-navigate-no-side-effect");
  await page.getByRole("button", { name: "My Apps", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(800);
  await page.getByRole("button", { name: "Store", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(800);
  await page.getByRole("tab", { name: "Installed", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(1_000);
  const installedText = await page.evaluate(() => document.querySelector("main")?.innerText ?? "");
  await captureScreenshot(page, "08-installed-after-dismiss");
  const installedMentions = requestable
    .map((target) => target.name)
    .filter((name) => mentionsName(installedText, name));
  const navReplay = await watchForReplay(page, 2_000);
  await page.getByRole("tab", { name: "Apps", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(800);
  const afterNav = dedupeTargets(await enumerateGetCards(page));
  const lostGet = setDifference(
    requestable.map((target) => target.name),
    afterNav.filter((target) => target.kind === "requestable").map((target) => target.name),
  );
  record(
    "store-get-all:navigation-no-install-or-replay",
    installedMentions.length === 0 && navReplay === null && lostGet.length === 0,
    { installedMentions, navReplay, lostGet },
  );

  skip(
    "store-get:authenticated-install",
    "Needs a connected ChatGPT or Claude account; CI has none and must not fake one.",
  );
}

async function verifyReopenAll(session: LaunchedSession): Promise<void> {
  const page = session.page;
  session.setStep("cold-reopen-all");
  await page.getByRole("button", { name: "Store", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(800);
  await page.getByRole("tab", { name: "Installed", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(1_000);
  const installedText = await page.evaluate(() => document.querySelector("main")?.innerText ?? "");
  const requestable = allTargets.filter((target) => target.kind === "requestable");
  const installedMentions = requestable
    .map((target) => target.name)
    .filter((name) => mentionsName(installedText, name));
  await page.getByRole("tab", { name: "Apps", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(800);
  const cards = dedupeTargets(await enumerateGetCards(page));
  const stillGet = cards.filter((card) => card.kind === "requestable").map((card) => card.name);
  const missingGet = setDifference(
    requestable.map((target) => target.name),
    stillGet,
  );
  await captureScreenshot(page, "10-reopen-still-not-installed");
  record(
    "cold-reopen:dismissed-get-stays-dismissed",
    requestable.length > 0 && installedMentions.length === 0 && missingGet.length === 0,
    { installedMentions, missingGet, checked: requestable.length },
  );
}

const checks: CheckResult[] = [];
const skipped: Array<{ readonly name: string; readonly reason: string }> = [];
function skip(name: string, reason: string): void {
  skipped.push({ name, reason });
  console.log(`SKIP ${name} ${reason}`);
}
function record(name: string, ok: boolean, detail: Record<string, unknown> = {}): void {
  checks.push({ name, ok, detail });
  console.log(
    `${ok ? "PASS" : "FAIL"} ${name}${Object.keys(detail).length ? ` ${JSON.stringify(detail)}` : ""}`,
  );
}

const tempRoot = NodeFS.realpathSync(NodeOS.tmpdir());
// Keep the Linux temp root short so Chromium's SingletonSocket stays well below Linux's 108-byte sun_path limit.
const proofRootName =
  hostPlatform === "linux"
    ? `anq-${NodeCrypto.randomBytes(4).toString("hex")}`
    : `t3-qa-launcher-${NodeCrypto.randomUUID()}`;
const proofRoot = NodePath.join(tempRoot, proofRootName);
const profile = hostPlatform === "linux" ? "qa-store" : "qa-store-journey";
NodeFS.mkdirSync(proofRoot, { recursive: true, mode: 0o700 });

const allConsoleErrors: Array<{
  readonly phase: string;
  readonly step: string;
  readonly text: string;
}> = [];
const allPageErrors: Array<{
  readonly phase: string;
  readonly step: string;
  readonly message: string;
}> = [];
let focusStolen = false;
let activeSession: LaunchedSession | undefined;

function verifyNoFocusSteal(electronPid: number, phase: string): void {
  if (hostPlatform !== "darwin") return;
  const frontmost = getFrontmostMacProcess();
  if (frontmost && frontmost.pid === electronPid) {
    focusStolen = true;
    record(`${phase}:zero-focus-steal`, false, { frontmost, electronPid });
  }
}

try {
  activeSession = await launchHiddenSession({ proofRoot, profile, reopen: false });
  verifyNoFocusSteal(activeSession.pid, "fresh-boot");

  const mainInspection = await inspectMainProcess(activeSession.inspectorPort);
  const allHiddenAndUnfocused =
    mainInspection !== null &&
    mainInspection.windows.length > 0 &&
    mainInspection.windows.every((win) => !win.visible && !win.focused);
  const isolatedUserData = mainInspection !== null && mainInspection.userData.startsWith(proofRoot);
  record("fresh-boot:hidden-and-isolated", allHiddenAndUnfocused && isolatedUserData, {
    electronPid: activeSession.pid,
    userDataIsolated: isolatedUserData,
    windows: mainInspection?.windows ?? null,
  });

  const bridgeState = await activeSession.page.evaluate(() => {
    const win = window as unknown as {
      desktopBridge?: Record<string, unknown>;
      launcherPackages?: { enabledByDefault?: boolean; ensure?: unknown; source?: unknown };
    };
    return {
      hasDesktopBridge: typeof win.desktopBridge === "object" && win.desktopBridge !== null,
      hasLauncherPackages:
        typeof win.launcherPackages === "object" && win.launcherPackages !== null,
      enabledByDefault: win.launcherPackages?.enabledByDefault === true,
      hasEnsure: typeof win.launcherPackages?.ensure === "function",
      hasSource: typeof win.launcherPackages?.source === "function",
    };
  });
  record(
    "fresh-boot:real-ipc-bridges",
    bridgeState.hasDesktopBridge &&
      bridgeState.hasLauncherPackages &&
      bridgeState.enabledByDefault &&
      bridgeState.hasEnsure &&
      bridgeState.hasSource,
    bridgeState,
  );

  activeSession.setStep("onboarding");
  try {
    const browse = welcomeAction(activeSession.page);
    await browse.click({ trial: true, timeout: 15_000 });
    await captureScreenshot(activeSession.page, "01-welcome");
    await browse.click();
    await activeSession.page
      .getByRole("tab", { name: "Discover", exact: true, selected: true })
      .waitFor({ state: "visible", timeout: 15_000 });
  } catch (error) {
    record("onboarding:explore-without-ai", false, { urlAfter: activeSession.page.url() });
    throw error;
  }
  record("onboarding:explore-without-ai", true, { urlAfter: activeSession.page.url() });

  activeSession.setStep("my-apps-fresh");
  await activeSession.page.getByRole("button", { name: "My Apps", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(1_200);
  await captureScreenshot(activeSession.page, "02-my-apps-fresh");
  const myAppsBroken = await countBrokenImages(activeSession.page);
  const myAppsHasCreate = await activeSession.page
    .getByRole("button", { name: /Create new app/i })
    .first()
    .isVisible()
    .catch(() => false);
  const myAppsHasImport = await activeSession.page
    .getByRole("button", { name: "Import", exact: true })
    .first()
    .isVisible()
    .catch(() => false);
  const myAppsHasHeading = await activeSession.page
    .getByRole("heading", { name: "My Apps", exact: true })
    .first()
    .isVisible()
    .catch(() => false);
  record(
    "my-apps:fresh-render",
    myAppsHasHeading && myAppsHasCreate && myAppsHasImport && myAppsBroken.length === 0,
    { myAppsHasHeading, myAppsHasCreate, myAppsHasImport, brokenImages: myAppsBroken },
  );

  activeSession.setStep("store-tabs");
  await activeSession.page.getByRole("button", { name: "Store", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(1_200);
  for (const tab of ["Discover", "Apps", "Mods", "Installed"] as const) {
    activeSession.setStep(`store-tab-${tab.toLowerCase()}`);
    const tabBtn = activeSession.page.getByRole("tab", { name: tab, exact: true }).first();
    const visible = await tabBtn.isVisible().catch(() => false);
    if (visible) {
      await tabBtn.click();
      await NodeTimersPromises.setTimeout(1_000);
    }
    await captureScreenshot(activeSession.page, `03-store-${tab.toLowerCase()}`);
    const broken = await countBrokenImages(activeSession.page);
    const bodyText = await activeSession.page.evaluate(() => document.body.innerText);
    const rawIpcLeak = RAW_IPC_ERROR_PATTERN.test(bodyText);
    const installedTabReady =
      tab !== "Installed" ||
      bodyText.includes("Apps you add or create will appear here.") ||
      bodyText.includes("Downloaded apps will appear here.") ||
      (bodyText.includes("Apps") && bodyText.includes("Mods"));
    record(
      `store:${tab.toLowerCase()}-tab`,
      visible && broken.length === 0 && !rawIpcLeak && installedTabReady,
      {
        visible,
        brokenImages: broken,
        rawIpcLeak,
        ...(tab === "Installed" ? { installedTabReady } : {}),
      },
    );
  }

  activeSession.setStep("store-mod-detail");
  await activeSession.page.getByRole("tab", { name: "Mods", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(1_200);
  const priorityRow = activeSession.page
    .locator("article button")
    .filter({ hasText: "Priority Inbox", hasNotText: "View mod" })
    .first();
  let modDetailChecked = false;
  let modDetailRawIpcLeak = false;
  let requestedPermissionsVisible = false;
  let openInAppCtaVisible = false;
  if (await priorityRow.isVisible().catch(() => false)) {
    await priorityRow.click();
    const backToMods = activeSession.page.getByRole("button", { name: /Back to mods/i }).first();
    await backToMods.click({ trial: true, timeout: 10_000 });
    await activeSession.page
      .waitForFunction(
        () =>
          Array.from(document.querySelectorAll<HTMLImageElement>("main img")).every(
            (image) => image.complete || image.getBoundingClientRect().top >= innerHeight,
          ),
        undefined,
        { timeout: 3_000 },
      )
      .catch(() => skip("mods:detail-images", "Mod artwork was still loading during capture."));
    await captureScreenshot(activeSession.page, "04-store-mod-detail");
    const detailText = await activeSession.page.evaluate(() => document.body.innerText);
    modDetailChecked = detailText.includes("Priority Inbox");
    modDetailRawIpcLeak = RAW_IPC_ERROR_PATTERN.test(detailText);
    requestedPermissionsVisible = /Requested permissions/i.test(detailText);
    openInAppCtaVisible = /Open in /i.test(detailText);
    await backToMods.click();
  }
  const strictModDetailOk = !values["strict-mods-detail"] || !requestedPermissionsVisible;
  record("mods:store-detail", modDetailChecked && !modDetailRawIpcLeak && strictModDetailOk, {
    modDetailChecked,
    rawIpcLeak: modDetailRawIpcLeak,
    requestedPermissionsVisible,
    openInAppCtaVisible,
  });

  activeSession.setStep("installed-mods-page");
  const manageModsBtn = activeSession.page
    .getByRole("button", { name: "Manage installed mods", exact: true })
    .first();
  if (await manageModsBtn.isVisible().catch(() => false)) {
    await manageModsBtn.click();
    await NodeTimersPromises.setTimeout(1_000);
    await captureScreenshot(activeSession.page, "05-installed-mods");
    const modsPageText = await activeSession.page.evaluate(() => document.body.innerText);
    const modsRawIpcLeak = RAW_IPC_ERROR_PATTERN.test(modsPageText);
    const onModsRoute = activeSession.page.url().includes("#/mods");
    const installedTabSelected = await activeSession.page
      .getByRole("tab", { name: "Installed", exact: true })
      .first()
      .getAttribute("aria-selected")
      .then((value) => value === "true")
      .catch(() => false);
    record("mods:installed-page", (onModsRoute || installedTabSelected) && !modsRawIpcLeak, {
      url: activeSession.page.url(),
      onModsRoute,
      installedTabSelected,
      rawIpcLeak: modsRawIpcLeak,
    });
  } else {
    record("mods:installed-page", false, { reason: "Manage installed mods button not visible" });
  }

  activeSession.setStep("store-get-navigate");
  await activeSession.page.getByRole("button", { name: "Store", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(800);
  await activeSession.page.getByRole("tab", { name: "Apps", exact: true }).first().click();
  await NodeTimersPromises.setTimeout(800);
  if (allMode) {
    await runAllTargets(activeSession);
  } else {
    const searchInput = activeSession.page.locator("input[placeholder*='Search' i]").first();
    await searchInput.fill(appTarget.name);
    await NodeTimersPromises.setTimeout(600);

    const getBtn = activeSession.page
      .getByRole("button", { name: `Get ${appTarget.name}`, exact: true })
      .first();
    const getVisible = await getBtn.isVisible().catch(() => false);
    if (!getVisible) {
      throw new Error(`Get button not found for app "${appTarget.name}"`);
    }

    if (!authenticatedInstall) {
      const connectDialog = activeSession.page.getByRole("dialog", {
        name: "Connect AI",
        exact: true,
      });
      const closeDialog = connectDialog.getByRole("button", { name: "Close", exact: true });
      const getStillOffered = () =>
        activeSession!.page
          .getByRole("button", { name: `Get ${appTarget.name}`, exact: true })
          .first()
          .isEnabled()
          .catch(() => false);

      activeSession.setStep("disconnected-get-consent");
      await getBtn.click();
      await connectDialog.waitFor({ state: "visible", timeout: 15_000 });
      // The dialog enters the accessibility tree while it is still transparent.
      await activeSession.page.waitForFunction(
        () =>
          Array.from(document.querySelectorAll('[role="dialog"]')).some(
            (dialog) =>
              !dialog.hasAttribute("data-starting-style") &&
              getComputedStyle(dialog).opacity === "1" &&
              dialog.getClientRects().length > 0,
          ),
        undefined,
        { timeout: 5_000 },
      );
      const consentText = (await connectDialog.innerText()).trim();
      await captureScreenshot(activeSession.page, "06-connect-ai-consent");
      const duringConsent = await installSnapshot(activeSession.page);
      record(
        "store-get:disconnected-asks-to-connect-ai",
        consentText.includes(`Connect AI to finish installing ${appTarget.name}`) &&
          !RAW_IPC_ERROR_PATTERN.test(consentText) &&
          duringConsent.frames === 0 &&
          duringConsent.alertCount === 0,
        { consentText, frames: duringConsent.frames, alerts: duringConsent.alertCount },
      );

      activeSession.setStep("disconnected-get-dismiss");
      await closeDialog.click();
      await connectDialog.waitFor({ state: "hidden", timeout: 10_000 });
      const replay = await watchForReplay(activeSession.page, 5_000);
      await captureScreenshot(activeSession.page, "07-consent-dismissed");
      record(
        "store-get:dismiss-cancels-without-replay",
        replay === null && (await getStillOffered()),
        {
          replay,
        },
      );

      // A dismissed request is gone for good. Only a fresh click asks again, and Escape dismisses it too.
      activeSession.setStep("disconnected-get-reask");
      await getBtn.click();
      await connectDialog.waitFor({ state: "visible", timeout: 15_000 });
      await activeSession.page.keyboard.press("Escape");
      await connectDialog.waitFor({ state: "hidden", timeout: 10_000 });
      const replayAfterEscape = await watchForReplay(activeSession.page, 3_000);
      record(
        "store-get:fresh-click-asks-again-and-escape-cancels",
        replayAfterEscape === null && (await getStillOffered()),
        { replay: replayAfterEscape },
      );

      activeSession.setStep("verify-not-installed");
      await activeSession.page.getByRole("button", { name: "Store", exact: true }).first().click();
      await NodeTimersPromises.setTimeout(800);
      await activeSession.page.getByRole("tab", { name: "Installed", exact: true }).first().click();
      await NodeTimersPromises.setTimeout(1_000);
      await captureScreenshot(activeSession.page, "08-installed-after-dismiss");
      const installedText = await activeSession.page.evaluate(
        () => document.querySelector("main")?.innerText ?? "",
      );
      record("store-get:dismissed-app-not-installed", !installedText.includes(appTarget.name), {
        installedTabMentionsApp: installedText.includes(appTarget.name),
      });

      skip(
        "store-get:authenticated-install",
        "Needs a connected ChatGPT or Claude account; CI has none and must not fake one. Run locally with --authenticated-install on a connected profile.",
      );
      if (appTarget.supportsPackageFaultInjection) {
        skip("store-get:forced-failure-and-retry", "Part of the authenticated install.");
      }
    } else {
      const packagesDir = NodePath.join(
        proofRoot,
        ".agent-native-desktop-proof",
        profile,
        ".t3-proof",
        "userdata",
        "launcher-packages",
      );
      const blockingFile = NodePath.join(packagesDir, appTarget.id);
      const runFaultInjection =
        !values["skip-fault-injection"] && appTarget.supportsPackageFaultInjection;

      if (runFaultInjection) {
        activeSession.setStep("forced-failure");
        await NodeFSP.mkdir(packagesDir, { recursive: true, mode: 0o700 });
        await NodeFSP.writeFile(blockingFile, "fault-injection-blocker");
        await getBtn.click();

        const alertLocator = activeSession.page.locator('[role="alert"]').first();
        const retryBtn = activeSession.page
          .getByRole("button", { name: "Retry", exact: true })
          .first();
        await alertLocator.waitFor({ state: "visible", timeout: 20_000 });
        const alertText = (await alertLocator.innerText()).trim();
        const retryVisible = await retryBtn.isVisible().catch(() => false);
        const cleanAlert = !RAW_IPC_ERROR_PATTERN.test(alertText) && alertText.length > 0;
        await captureScreenshot(activeSession.page, "06-forced-failure");
        record("store-get:forced-failure-surfaces-clean-retry", cleanAlert && retryVisible, {
          alertText,
          retryVisible,
        });

        // Clear the injected fault and click the REAL Retry button!
        activeSession.setStep("retry-after-failure");
        await NodeFSP.rm(blockingFile, { force: true });
        await retryBtn.click();
      } else {
        activeSession.setStep("direct-get");
        await getBtn.click();
      }

      // Wait for progress and real local edition iframe!
      let sawProgress = false;
      let openedFrame: { readonly src: string; readonly w: number; readonly h: number } | null =
        null;
      // Excalidraw installs dependencies and builds from source on a fresh profile.
      const downloadDeadline = Date.now() + (appTarget.id === "excalidraw" ? 300_000 : 120_000);
      while (Date.now() < downloadDeadline) {
        const snapshot = await activeSession.page.evaluate(() => {
          const text = document.body.innerText;
          const inProgress = /Downloading|Preparing|Installing/i.test(text);
          const frames = Array.from(document.querySelectorAll("iframe")).map((frame) => {
            const rect = frame.getBoundingClientRect();
            return {
              src: frame.getAttribute("src") ?? "",
              w: Math.round(rect.width),
              h: Math.round(rect.height),
            };
          });
          return { inProgress, frames };
        });
        if (snapshot.inProgress) sawProgress = true;
        const candidate = snapshot.frames.find(
          (frame) => frame.src.length > 0 && frame.w > 200 && frame.h > 200,
        );
        if (candidate) {
          openedFrame = candidate;
          break;
        }
        await NodeTimersPromises.setTimeout(350);
      }
      await NodeTimersPromises.setTimeout(2_000);
      await captureScreenshot(activeSession.page, "07-app-opened");

      const localEditionOpened =
        openedFrame !== null && isLocalEditionUrl(openedFrame.src, appTarget.id);
      record("store-get:opens-real-local-edition", localEditionOpened, {
        appId: appTarget.id,
        sawProgress,
        openedFrame,
        websiteFallbackDetected:
          openedFrame !== null && /^https?:\/\//i.test(openedFrame.src) && !localEditionOpened,
      });

      // Verify persistence in My Apps and Store -> Installed before restart
      activeSession.setStep("verify-installed-before-reopen");
      await activeSession.page
        .getByRole("button", { name: "My Apps", exact: true })
        .first()
        .click();
      await NodeTimersPromises.setTimeout(1_000);
      const myAppsAfterGet = await activeSession.page.evaluate(
        () => document.querySelector("main")?.innerText ?? "",
      );
      const inMyAppsBeforeReopen = myAppsAfterGet.includes(appTarget.name);

      await activeSession.page.getByRole("button", { name: "Store", exact: true }).first().click();
      await NodeTimersPromises.setTimeout(800);
      await activeSession.page.getByRole("tab", { name: "Installed", exact: true }).first().click();
      await NodeTimersPromises.setTimeout(1_000);
      await captureScreenshot(activeSession.page, "08-installed-before-reopen");
      const installedBeforeReopenText = await activeSession.page.evaluate(
        () => document.querySelector("main")?.innerText ?? "",
      );
      const inInstalledBeforeReopen = installedBeforeReopenText.includes(appTarget.name);
      record(
        "store-get:recorded-in-my-apps-and-installed",
        inMyAppsBeforeReopen && inInstalledBeforeReopen,
        { inMyAppsBeforeReopen, inInstalledBeforeReopen },
      );
    }
  }

  verifyNoFocusSteal(activeSession.pid, "fresh-end");
  for (const error of activeSession.consoleErrors) {
    allConsoleErrors.push({ phase: "fresh", ...error });
  }
  for (const error of activeSession.pageErrors) {
    allPageErrors.push({ phase: "fresh", ...error });
  }

  if (!values["skip-cold-reopen"]) {
    await stopSession(activeSession);
    activeSession = undefined;
    await NodeTimersPromises.setTimeout(1_000);

    activeSession = await launchHiddenSession({ proofRoot, profile, reopen: true });
    verifyNoFocusSteal(activeSession.pid, "reopen-boot");

    const reopenInspection = await inspectMainProcess(activeSession.inspectorPort);
    const reopenHidden =
      reopenInspection !== null &&
      reopenInspection.windows.length > 0 &&
      reopenInspection.windows.every((win) => !win.visible && !win.focused);
    record("cold-reopen:hidden-and-isolated", reopenHidden, {
      electronPid: activeSession.pid,
      windows: reopenInspection?.windows ?? null,
    });

    activeSession.setStep("cold-reopen-state");
    const welcome = welcomeAction(activeSession.page);
    const myApps = activeSession.page.getByRole("button", { name: "My Apps", exact: true }).first();
    await welcome.or(myApps).first().waitFor({ state: "visible" });
    const welcomeReappeared = await welcome.isVisible();
    // Observe for replay from the first usable frame, before taking the landing screenshot.
    const replayOnBoot =
      welcomeReappeared || authenticatedInstall
        ? null
        : await watchForReplay(activeSession.page, 4_000);
    await captureScreenshot(activeSession.page, "09-cold-reopen-landing");
    if (welcomeReappeared) {
      throw new Error("Onboarding reappeared on cold reopen");
    }
    if (allMode) {
      activeSession.setStep("cold-reopen-no-replay");
      await verifyReopenAll(activeSession);
      record("cold-reopen:no-replay-on-boot", replayOnBoot === null, { replayOnBoot });
    } else if (!authenticatedInstall) {
      activeSession.setStep("cold-reopen-no-replay");
      await activeSession.page.getByRole("button", { name: "Store", exact: true }).first().click();
      await NodeTimersPromises.setTimeout(800);
      await activeSession.page.getByRole("tab", { name: "Installed", exact: true }).first().click();
      await NodeTimersPromises.setTimeout(1_000);
      const installedText = await activeSession.page.evaluate(
        () => document.querySelector("main")?.innerText ?? "",
      );
      await activeSession.page.getByRole("tab", { name: "Apps", exact: true }).first().click();
      await NodeTimersPromises.setTimeout(600);
      await activeSession.page
        .locator("input[placeholder*='Search' i]")
        .first()
        .fill(appTarget.name);
      await NodeTimersPromises.setTimeout(500);
      const getOffered = await activeSession.page
        .getByRole("button", { name: `Get ${appTarget.name}`, exact: true })
        .first()
        .isVisible()
        .catch(() => false);
      const openOffered = await activeSession.page
        .getByRole("button", { name: `Open ${appTarget.name}`, exact: true })
        .first()
        .isVisible()
        .catch(() => false);
      await captureScreenshot(activeSession.page, "10-reopen-still-not-installed");
      record(
        "cold-reopen:dismissed-get-stays-dismissed",
        !welcomeReappeared &&
          replayOnBoot === null &&
          !installedText.includes(appTarget.name) &&
          getOffered &&
          !openOffered,
        {
          welcomeReappeared,
          replayOnBoot,
          installedTabMentionsApp: installedText.includes(appTarget.name),
          getOffered,
          openOffered,
        },
      );
    } else {
      await myApps.click();
      await NodeTimersPromises.setTimeout(1_000);
      const myAppsAfterReopen = await activeSession.page.evaluate(
        () => document.querySelector("main")?.innerText ?? "",
      );
      const inMyAppsAfterReopen = myAppsAfterReopen.includes(appTarget.name);

      await activeSession.page.getByRole("button", { name: "Store", exact: true }).first().click();
      await NodeTimersPromises.setTimeout(800);
      await activeSession.page.getByRole("tab", { name: "Installed", exact: true }).first().click();
      await NodeTimersPromises.setTimeout(1_000);
      await captureScreenshot(activeSession.page, "10-installed-after-reopen");
      const installedAfterReopenText = await activeSession.page.evaluate(
        () => document.querySelector("main")?.innerText ?? "",
      );
      const inInstalledAfterReopen = installedAfterReopenText.includes(appTarget.name);
      record(
        "cold-reopen:persists-onboarding-and-installed-app",
        !welcomeReappeared && inMyAppsAfterReopen && inInstalledAfterReopen,
        { welcomeReappeared, inMyAppsAfterReopen, inInstalledAfterReopen },
      );

      // Reopen installed app from Store -> Apps -> Open <App> and verify local edition still opens!
      activeSession.setStep("cold-reopen-launch-app");
      await activeSession.page.getByRole("tab", { name: "Apps", exact: true }).first().click();
      await NodeTimersPromises.setTimeout(600);
      await activeSession.page
        .locator("input[placeholder*='Search' i]")
        .first()
        .fill(appTarget.name);
      await NodeTimersPromises.setTimeout(500);
      const openBtn = activeSession.page
        .getByRole("button", { name: `Open ${appTarget.name}`, exact: true })
        .first();
      const openVisible = await openBtn.isVisible().catch(() => false);
      let reopenedFrame: { readonly src: string; readonly w: number; readonly h: number } | null =
        null;
      if (openVisible) {
        await openBtn.click();
        const openDeadline = Date.now() + STEP_TIMEOUT_MS;
        while (Date.now() < openDeadline) {
          const frames = await activeSession.page.evaluate(() =>
            Array.from(document.querySelectorAll("iframe")).map((frame) => {
              const rect = frame.getBoundingClientRect();
              return {
                src: frame.getAttribute("src") ?? "",
                w: Math.round(rect.width),
                h: Math.round(rect.height),
              };
            }),
          );
          const candidate = frames.find(
            (frame) => frame.src.length > 0 && frame.w > 200 && frame.h > 200,
          );
          if (candidate) {
            reopenedFrame = candidate;
            break;
          }
          await NodeTimersPromises.setTimeout(350);
        }
      }
      await captureScreenshot(activeSession.page, "11-reopened-local-edition");
      record(
        "cold-reopen:reopens-local-edition",
        openVisible && reopenedFrame !== null && isLocalEditionUrl(reopenedFrame.src, appTarget.id),
        { openVisible, reopenedFrame },
      );
    }

    verifyNoFocusSteal(activeSession.pid, "reopen-end");
    for (const error of activeSession.consoleErrors) {
      allConsoleErrors.push({ phase: "reopen", ...error });
    }
    for (const error of activeSession.pageErrors) {
      allPageErrors.push({ phase: "reopen", ...error });
    }
  }

  record(
    "runtime:zero-page-and-console-errors",
    allPageErrors.length === 0 && allConsoleErrors.length === 0,
    {
      pageErrors: allPageErrors,
      consoleErrors: allConsoleErrors,
    },
  );
  record("safety:zero-focus-steal", !focusStolen, {
    focusStolen,
    platform: hostPlatform,
    ...(hostPlatform !== "darwin" ? { macOsFrontmostCheckSkipped: true } : {}),
  });
} catch (error) {
  record("runtime:unhandled-exception", false, {
    message: error instanceof Error ? error.message : String(error),
    stderrTail: activeSession ? activeSession.stderr.join("").slice(-2000) : null,
  });
} finally {
  await stopSession(activeSession);
  if (!values["keep-profile"]) {
    NodeFS.rmSync(proofRoot, { recursive: true, force: true, maxRetries: 5 });
  }
}

const failedChecks = checks.filter((check) => !check.ok);
const summary = {
  ok: failedChecks.length === 0,
  app: appTarget.id,
  passed: checks.length - failedChecks.length,
  failed: failedChecks.length,
  checks,
  skipped,
  ...(allMode
    ? {
        targets: {
          discovered: allTargets.length,
          requested: allOutcomes.length,
          dialogKinds,
          unavailable: allUnavailable,
          paid: allPaid,
        },
      }
    : {}),
  pageErrors: allPageErrors,
  consoleErrors: allConsoleErrors,
};

if (artifactsDir) {
  NodeFS.writeFileSync(
    NodePath.join(artifactsDir, "summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
}

if (failedChecks.length > 0) {
  console.error(
    `\nHeadless Store journey failed (${failedChecks.length}/${checks.length}):\n- ${failedChecks.map((c) => c.name).join("\n- ")}`,
  );
  process.exitCode = 1;
} else {
  console.log(`\nHeadless Store journey passed (${checks.length}/${checks.length} checks).`);
}

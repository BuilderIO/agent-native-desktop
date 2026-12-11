// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
// Boots a packaged desktop app on an empty profile, as a first-time user gets it, and checks the
// first-touch contract: the app keeps its Dock tile, shows only the Clips menu bar item until the
// Meetings lab is turned on, marks app sessions as the desktop app, sends Google sign-in to the
// system browser, and logs no uncaught errors across onboarding and settings. Every app the
// profile loads points at a local fake app server, so the run needs no account and no network.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { _electron, type ElectronApplication, type Page } from "playwright-core";

const STEP_TIMEOUT_MS = 60_000;
const platform = HostProcess.Platform.defaultValue();
const LAB_APPS = ["clips", "meeting-notes", "voice"] as const;

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
  },
});
const executable = values.executable;
if (!executable)
  throw new Error(
    "Usage: smoke-desktop-first-touch.ts --executable <app> [--app <dir>] [--artifacts-dir <dir>]",
  );
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-first-touch");
NodeFS.mkdirSync(artifactsDir, { recursive: true });

interface FakeAppServer {
  readonly origin: string;
  readonly userAgents: string[];
  readonly close: () => Promise<void>;
}

const startFakeAppServer = async (meetingsLab: boolean): Promise<FakeAppServer> => {
  const userAgents: string[] = [];
  const labStates = {
    "clips.meetings": meetingsLab
      ? { enabled: true, source: "choice" }
      : { enabled: false, source: "default" },
    "clips.wisprflow": { enabled: true, source: "default" },
  };
  const server = NodeHttp.createServer((request, response) => {
    userAgents.push(request.headers["user-agent"] ?? "");
    if (request.url?.includes("/_agent-native/actions/get-lab-states")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(labStates));
      return;
    }
    if (request.url?.includes("/_agent-native/")) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end("{}");
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><title>First-touch app</title><p>first-touch app</p>");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fake app server did not bind");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    userAgents,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

const waitFor = async <T>(read: () => Promise<T>, done: (value: T) => boolean, what: string) => {
  const deadline = performance.now() + STEP_TIMEOUT_MS;
  let value = await read();
  while (!done(value)) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await NodeTimersPromises.setTimeout(500);
    value = await read();
  }
  return value;
};

const failures: string[] = [];
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
  if (!ok) failures.push(label);
};

interface MenuInspection {
  readonly items: {
    readonly count: number;
    readonly clips: { readonly bounds?: unknown } | null;
    readonly meeting: { readonly destroyed: boolean };
  };
  readonly detectionActive: boolean;
}

const inspectMenu = (app: ElectronApplication) =>
  app.evaluate(
    () =>
      (
        globalThis as typeof globalThis & {
          __agentNativeNative?: { menu: () => MenuInspection };
        }
      ).__agentNativeNative?.menu() ?? null,
  );

const dockVisible = (app: ElectronApplication) =>
  app.evaluate(({ app: electronApp }) => (electronApp.dock ? electronApp.dock.isVisible() : true));

const dismissDialogs = async (page: Page, where: string) => {
  const dialogs = page.locator('[role="dialog"]:visible, [role="alertdialog"]:visible');
  if ((await dialogs.count()) === 0) return;
  await page.keyboard.press("Escape");
  await NodeTimersPromises.setTimeout(500);
  check((await dialogs.count()) === 0, `${where}: an open dialog closes with Escape`);
};

const runProfile = async (meetingsLab: boolean) => {
  const label = meetingsLab ? "meetings-lab-on" : "meetings-lab-off";
  const fake = await startFakeAppServer(meetingsLab);
  const tempRoot = NodeFS.realpathSync(NodeOS.tmpdir());
  const home = NodeFS.mkdtempSync(NodePath.join(tempRoot, "t3-desktop-launch-"));
  const errors: string[] = [];
  let app: ElectronApplication | undefined;
  let step = "launching the app";
  try {
    app = await _electron.launch({
      executablePath: executable,
      args: [
        ...(values.app ? [NodePath.resolve(values.app)] : []),
        "--no-sandbox",
        "--agent-native-desktop-smoke",
        "--agent-native-proof-no-shortcut",
        `--agent-native-proof-root=${home}`,
        "--agent-native-proof-profile=desktop-smoke",
        "--agent-native-native-fixture",
      ],
      env: {
        ...process.env,
        T3CODE_TELEMETRY_ENABLED: "false",
        T3CODE_DISABLE_AUTO_UPDATE: "true",
        AGENT_NATIVE_APP_URL_OVERRIDES: LAB_APPS.map((id) => `${id}=${fake.origin}/`).join(","),
      },
      timeout: STEP_TIMEOUT_MS,
    });
    const watch = (page: Page) => {
      page.on("pageerror", (error) => errors.push(`${page.url()}: ${error.message}`));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(`${page.url()}: ${message.text()}`);
      });
    };
    app.on("window", watch);
    step = "waiting for the first window";
    const page = await app.firstWindow({ timeout: STEP_TIMEOUT_MS });
    watch(page);
    await page.waitForLoadState("domcontentloaded");
    await page.screenshot({ path: NodePath.join(artifactsDir, `${label}-1-first-window.png`) });

    step = "reading the Labs state";
    await waitFor(
      async () => fake.userAgents.length,
      (count) => count > 0,
      "the desktop to read the fake app server",
    );
    const version = await app.evaluate(({ app: electronApp }) => electronApp.getVersion());
    check(
      fake.userAgents.some((agent) => agent.includes(`AgentNativeDesktop/${version}`)),
      `${label}: app sessions send AgentNativeDesktop/${version}`,
    );

    step = "inspecting the menu bar";
    const menu = await waitFor(
      () => inspectMenu(app!),
      (value) =>
        value !== null &&
        value.items.clips !== null &&
        (!meetingsLab || !value.items.meeting.destroyed),
      "the menu bar items",
    );
    check(menu !== null && menu.items.clips !== null, `${label}: Clips menu bar item is shown`);
    if (meetingsLab) {
      check(menu?.items.count === 2, `${label}: Meetings menu bar item joins Clips`);
    } else {
      await NodeTimersPromises.setTimeout(3_000);
      const settled = await inspectMenu(app);
      check(settled?.items.count === 1, `${label}: exactly one menu bar item`);
      check(settled?.items.meeting.destroyed === true, `${label}: no Meetings menu bar item`);
      check(settled?.detectionActive === false, `${label}: meeting detection stays off`);
    }

    step = "checking the Dock";
    check(await dockVisible(app), `${label}: Dock tile visible after launch`);
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.hide();
    });
    await NodeTimersPromises.setTimeout(500);
    check(await dockVisible(app), `${label}: Dock tile visible with every window hidden`);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((window) => !window.isDestroyed() && window.getTitle() === "Agent-Native")
        ?.show();
    });
    check(await dockVisible(app), `${label}: Dock tile visible after showing the window`);

    step = "walking onboarding and settings";
    await dismissDialogs(page, `${label} first window`);
    const skip = page.getByText("Skip for now", { exact: true });
    if (await skip.isVisible().catch(() => false)) {
      await skip.click();
      await NodeTimersPromises.setTimeout(1_000);
    }
    await page.screenshot({ path: NodePath.join(artifactsDir, `${label}-2-after-onboarding.png`) });
    if (!meetingsLab) {
      step = "checking the Google sign-in handoff";
      await app.evaluate(({ shell }) => {
        const opened: string[] = [];
        Object.assign(globalThis, { __firstTouchOpened: opened });
        shell.openExternal = async (url: string) => {
          opened.push(url);
        };
      });
      const state = `${Buffer.from(JSON.stringify({ hs: "agentnative-app" })).toString("base64url")}.sig`;
      const consent = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      consent.searchParams.set("state", state);
      consent.searchParams.set("redirect_uri", `${fake.origin}/_agent-native/google/callback`);
      await app.evaluate(() =>
        (
          globalThis as { __agentNativeNative?: { testOpenApp: (appId: string) => void } }
        ).__agentNativeNative?.testOpenApp("meeting-notes"),
      );
      const navigated = await waitFor(
        () =>
          app!.evaluate(
            ({ webContents }, { origin, target }) => {
              const view = webContents
                .getAllWebContents()
                .find(
                  (contents) => !contents.isDestroyed() && contents.getURL().startsWith(origin),
                );
              if (!view) return false;
              void view.loadURL(target).catch(() => undefined);
              return true;
            },
            { origin: fake.origin, target: consent.href },
          ),
        (found) => found,
        "an app view on the fake app server",
      ).catch(() => false);
      check(navigated, `${label}: an app view is open to start Google sign-in from`);
      if (navigated) {
        const opened = await waitFor(
          () =>
            app!.evaluate(
              () => (globalThis as { __firstTouchOpened?: string[] }).__firstTouchOpened ?? [],
            ),
          (urls) => urls.length > 0,
          "Google sign-in to open in the system browser",
        ).catch(() => []);
        check(
          opened.some((url) => url.startsWith("https://accounts.google.com/")),
          `${label}: Google sign-in opens in the system browser`,
        );
      }
    }

    await dismissDialogs(page, `${label} after onboarding`);
    await page.keyboard.press(platform === "darwin" ? "Meta+Comma" : "Control+Comma");
    await NodeTimersPromises.setTimeout(1_500);
    await page.screenshot({ path: NodePath.join(artifactsDir, `${label}-3-settings.png`) });
    await dismissDialogs(page, `${label} settings`);
    check(errors.length === 0, `${label}: no uncaught errors in any window`);
    for (const error of errors) console.log(`  error: ${error}`);
  } catch (error) {
    failures.push(
      `${label}: failed while ${step}: ${error instanceof Error ? error.message : error}`,
    );
    console.error(failures.at(-1));
    for (const error of errors) console.error(`  error: ${error}`);
    for (const window of app?.windows() ?? [])
      await window
        .screenshot({
          path: NodePath.join(
            artifactsDir,
            `${label}-failure-${app!.windows().indexOf(window)}.png`,
          ),
        })
        .catch(() => {});
    const logs = NodePath.join(
      home,
      ".agent-native-desktop-proof/desktop-smoke/.t3-proof/userdata/logs",
    );
    if (NodeFS.existsSync(logs))
      NodeFS.cpSync(logs, NodePath.join(artifactsDir, `${label}-logs`), { recursive: true });
  } finally {
    if (app) {
      const pid = app.process().pid;
      await Promise.race([app.close().catch(() => {}), NodeTimersPromises.setTimeout(10_000)]);
      if (pid !== undefined) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
    await fake.close();
    NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
};

if (platform === "darwin") {
  const plist = NodePath.resolve(executable, "../../Info.plist");
  if (NodeFS.existsSync(plist)) {
    const uiElement = NodeChildProcess.spawnSync(
      "/usr/libexec/PlistBuddy",
      ["-c", "Print :LSUIElement", plist],
      { encoding: "utf8" },
    );
    check(
      uiElement.status !== 0 || uiElement.stdout.trim() === "false",
      "Info.plist does not hide the app from the Dock",
    );
  }
}
await runProfile(false);
await runProfile(true);
if (failures.length > 0) {
  console.error(`\nFirst-touch smoke failed (${failures.length}):\n- ${failures.join("\n- ")}`);
  process.exitCode = 1;
} else console.log("\nFirst-touch smoke passed.");

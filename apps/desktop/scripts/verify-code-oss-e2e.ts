// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalFetch:off globalTimers:off globalDate:off
// Reusable synthetic end-to-end verifier for Code OSS (coder/code-server) behind the shared
// local web gateway. Uses a private temporary root and synthetic project only: no personal
// profiles, no credentials, no external actions. Run only when cleared on the shared machine.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { chromium } from "playwright-core";
import { LOCAL_WEB_TOKEN_HEADER, startLocalWebGateway } from "../src/electron/LocalWebGateway.ts";
import type { LocalWebMod } from "../src/electron/LocalWebManifest.ts";
import {
  spawnLocalWebProcess,
  type ManagedLocalWebProcess,
} from "../src/electron/LocalWebProcess.ts";
import { intelMac } from "../src/electron/MacToolReleases.ts";
import { unpackPinnedTool, verifyTool } from "../src/electron/T3BuildTools.ts";
import {
  CODE_SERVER_SESSION_COOKIE,
  codeServer,
  prepareAskSelection,
  prepareRouteComments,
} from "../src/electron/localWeb/codeServer.ts";
import { startCodeReviews } from "../src/electron/localWeb/codeServerReviews.ts";
import { validateProjectFolder } from "../src/electron/localWeb/codeServerProject.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    "evidence-dir": { type: "string" },
    "runtime-cache": { type: "string" },
    browser: { type: "boolean", default: false },
  },
});

const evidenceDir = NodePath.resolve(
  values["evidence-dir"] ?? NodePath.join(NodeOS.tmpdir(), `code-oss-e2e-evidence-${Date.now()}`),
);
const withBrowser = values.browser === true;
// Visibly recolors the status bar so the custom edit and its undo can be checked on screen.
const CUSTOM_COLOR = "rgb(91, 33, 182)";
const CUSTOM_MARKER = `/* synthetic-e2e-custom-mod */ .part.statusbar { background-color: ${CUSTOM_COLOR} !important; }`;
const SAVE_MARKER = "// synthetic-code-oss-e2e-saved-line";

interface StepRecord {
  readonly name: string;
  readonly ok: boolean;
  readonly ms: number;
  readonly detail?: Record<string, unknown>;
}

async function mkdirPrivate(target: string) {
  await NodeFSP.mkdir(target, { recursive: true, mode: 0o700 });
  return NodeFSP.realpath(target);
}

function pingSocket(socketPath: string, pathname: string, signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    const req = NodeHttp.request({ socketPath, path: pathname, method: "GET", signal }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.setTimeout(2_000, () => req.destroy());
    req.on("error", () => resolve(false));
    req.end();
  });
}

async function installRelease(runtimeDir: string, signal: AbortSignal) {
  const release = codeServer.release[intelMac ? "x64" : "arm64"];
  if (!release) throw new Error("Code OSS release unavailable for this architecture.");
  const folder = NodePath.join(
    runtimeDir,
    intelMac ? `${codeServer.version}-x64` : codeServer.version,
  );
  const entry = NodePath.resolve(folder, release.entry);
  try {
    await verifyTool(entry, release.entrySha256, signal);
    return { entry, cached: true };
  } catch {
    // Missing or unverified: fetch pinned release into a private stage directory.
  }
  const stage = await NodeFSP.mkdtemp(NodePath.join(runtimeDir, ".setup-"));
  try {
    await unpackPinnedTool(
      stage,
      { title: codeServer.name, url: release.url, bytes: release.bytes, hash: release.sha256 },
      [...release.extract],
      signal,
    );
    const extracted = NodePath.resolve(stage, release.entry);
    await verifyTool(extracted, release.entrySha256, signal);
    await NodeFSP.chmod(extracted, 0o700);
    await NodeFSP.rm(NodePath.join(stage, "archive"), { force: true });
    await NodeFSP.rm(folder, { recursive: true, force: true });
    await NodeFSP.rename(stage, folder);
    return { entry, cached: false };
  } catch (error) {
    await NodeFSP.rm(stage, { recursive: true, force: true });
    throw error;
  }
}

async function main() {
  const steps: StepRecord[] = [];
  const startedAt = Date.now();
  await NodeFSP.mkdir(evidenceDir, { recursive: true });
  const scratch = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "an-code-oss-e2e-"));
  await NodeFSP.chmod(scratch, 0o700);
  const socketDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "anw-e2e-"));
  await NodeFSP.chmod(socketDir, 0o700);
  const socketPath = NodePath.join(socketDir, "s");

  let serverProcess: ManagedLocalWebProcess | undefined;
  let reviews: Awaited<ReturnType<typeof startCodeReviews>> | undefined;
  let gatewayClose: (() => Promise<void>) | undefined;

  async function record<T>(
    name: string,
    work: () => Promise<{ result: T; detail?: Record<string, unknown> }>,
  ): Promise<T> {
    const start = Date.now();
    try {
      const { result, detail } = await work();
      steps.push({ name, ok: true, ms: Date.now() - start, ...(detail ? { detail } : {}) });
      return result;
    } catch (error) {
      steps.push({
        name,
        ok: false,
        ms: Date.now() - start,
        detail: { error: error instanceof Error ? error.message : String(error) },
      });
      throw error;
    }
  }

  try {
    const runtimeRoot = values["runtime-cache"]
      ? await mkdirPrivate(NodePath.resolve(values["runtime-cache"]))
      : await mkdirPrivate(NodePath.join(scratch, "runtime"));
    const profile = await mkdirPrivate(NodePath.join(scratch, "profile"));
    const project = await mkdirPrivate(NodePath.join(scratch, "synthetic-project"));
    const validatedProject = await validateProjectFolder(project, scratch);
    const sampleFile = NodePath.join(validatedProject, "hello.ts");
    const reviewBlock = [
      "export function total(price: number) {",
      "  // @Claude Clamp negative totals.",
      "  return price;",
      "}",
    ].join("\n");
    await NodeFSP.writeFile(
      sampleFile,
      "export const greeting = 'hello';\n\n" + reviewBlock + "\n",
      "utf8",
    );
    await NodeFSP.writeFile(
      NodePath.join(validatedProject, "README.md"),
      "# Synthetic Code OSS Project\n",
      "utf8",
    );

    const { entry } = await record("install", async () => {
      const installed = await installRelease(runtimeRoot, AbortSignal.timeout(300_000));
      return {
        result: installed,
        detail: { cached: installed.cached, version: codeServer.version },
      };
    });

    const xdg = NodePath.join(profile, "xdg");
    const baseEnv: Record<string, string> = {
      HOME: NodePath.join(profile, "home"),
      XDG_DATA_HOME: NodePath.join(xdg, "data"),
      XDG_CONFIG_HOME: NodePath.join(xdg, "config"),
      XDG_STATE_HOME: NodePath.join(xdg, "state"),
      XDG_CACHE_HOME: NodePath.join(xdg, "cache"),
      TMPDIR: NodePath.join(profile, "tmp"),
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      SHELL: "/bin/zsh",
      LANG: "en_US.UTF-8",
    };
    await Promise.all(
      [
        ...Object.values(baseEnv).filter((dir) => dir.startsWith(profile)),
        ...(codeServer.run.folders ?? []).map((dir) => NodePath.join(profile, dir)),
      ].map(mkdirPrivate),
    );

    await prepareAskSelection(profile, withBrowser);
    await prepareRouteComments(profile, withBrowser);
    const routes: string[] = [];
    let onReview: ((body: string) => void) | undefined;
    const secret = NodeCrypto.randomBytes(32).toString("base64url");
    const context = {
      socket: socketPath,
      profile,
      runtime: runtimeRoot,
      secret,
      project: validatedProject,
    };
    const token = NodeCrypto.randomBytes(32).toString("base64url");
    const drafts: string[] = [];
    const themes: string[] = [];
    let activeMods: readonly LocalWebMod[] = [];

    let stderrTail = "";
    const launchServer = async (currentSocketDir: string) => {
      const currentSocketPath = NodePath.join(currentSocketDir, "s");
      const currentContext = {
        socket: currentSocketPath,
        profile,
        runtime: runtimeRoot,
        secret,
        project: validatedProject,
      };
      const reviewSocket = NodePath.join(currentSocketDir, "r");
      if (withBrowser) {
        reviews = await startCodeReviews(reviewSocket, (body) => {
          routes.push(body);
          onReview?.(body);
          return true;
        });
      }
      const proc = spawnLocalWebProcess(entry, [...codeServer.run.args(currentContext)], {
        cwd: profile,
        stderr: "pipe",
        env: {
          ...baseEnv,
          ...codeServer.run.env?.(currentContext),
          AGENT_NATIVE_REVIEW_SOCKET: reviewSocket,
        },
      });
      proc.stderr?.on("data", (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4_000);
      });
      const readySignal = AbortSignal.timeout(60_000);
      for (;;) {
        readySignal.throwIfAborted();
        if (proc.hasExited())
          throw new Error(`code-server exited before becoming ready: ${stderrTail.trim()}`);
        if (await pingSocket(currentSocketPath, codeServer.run.ready, readySignal)) break;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      const started = await startLocalWebGateway({
        socket: currentSocketPath,
        token,
        upstreamHeaders: codeServer.run.upstreamHeaders?.(currentContext) ?? {},
        websockets: true,
        hiddenCookies: codeServer.run.hiddenCookies ?? [],
        mods: () => activeMods,
        onCodeEvent: (body, action) => {
          if (!activeMods.some((mod) => mod.id === "modern-workbench")) return false;
          if (action === "theme") themes.push(body);
          else drafts.push(body);
          return true;
        },
      });
      console.error(
        JSON.stringify({
          event: "code-oss-live",
          host: NodeOS.hostname(),
          time: new Date().toISOString(),
          pid: proc.pid,
          origin: started.origin,
          profile,
          project: validatedProject,
        }),
      );
      return { proc, started, context: currentContext };
    };

    const gateway = await record("open-stock", async () => {
      const launched = await launchServer(socketDir);
      serverProcess = launched.proc;
      gatewayClose = launched.started.close;
      const started = launched.started;

      const unauth = await fetch(started.origin + "/");
      if (unauth.status !== 403)
        throw new Error(`Expected 403 without token, got ${unauth.status}`);
      await unauth.body?.cancel();

      const startPath = codeServer.run.startPath?.(context) ?? "/";
      const pageRes = await fetch(started.origin + startPath, {
        headers: {
          [LOCAL_WEB_TOKEN_HEADER]: token,
          accept: "text/html,application/xhtml+xml",
        },
        redirect: "follow",
      });
      const html = await pageRes.text();
      if (pageRes.status !== 200)
        throw new Error(`Expected 200 workbench HTML, got ${pageRes.status}`);
      const setCookie = pageRes.headers.get("set-cookie") ?? "";
      if (setCookie.includes(CODE_SERVER_SESSION_COOKIE))
        throw new Error("code-server-session cookie leaked to guest");
      if (!html.includes("open-vsx.org"))
        throw new Error("Open VSX gallery missing from workbench");
      if (/marketplace\.visualstudio\.com/i.test(html))
        throw new Error("Microsoft Marketplace URL appeared in workbench");
      if (html.includes("/__local-web/")) throw new Error("Unexpected mod tag in stock workbench");
      return {
        result: started,
        detail: { status: pageRes.status, startPath, bytes: html.length },
      };
    });

    const startPath = codeServer.run.startPath?.(context) ?? "/";
    const fetchPage = () =>
      fetch(gateway.origin + startPath, {
        headers: { [LOCAL_WEB_TOKEN_HEADER]: token, accept: "text/html" },
      });

    await record("apply-starter-mods", async () => {
      activeMods = codeServer.mods ?? [];
      const res = await fetchPage();
      const html = await res.text();
      for (const mod of activeMods) {
        for (const ext of ["css", "js"]) {
          const content = ext === "css" ? mod.style : mod.script;
          const path = `/__local-web/${mod.id}.${ext}`;
          if (html.includes(path) !== Boolean(content))
            throw new Error(`Incorrect starter mod tag for ${path}`);
          if (!content) continue;
          const asset = await fetch(gateway.origin + path, {
            headers: { [LOCAL_WEB_TOKEN_HEADER]: token },
          });
          if (!asset.ok || (await asset.text()) !== content)
            throw new Error(`Starter mod asset mismatch for ${path}`);
        }
      }
      return { result: true, detail: { mods: activeMods.map((m) => m.id) } };
    });

    await record("custom-edit-mod", async () => {
      const customMod: LocalWebMod = {
        id: "custom",
        name: "Your changes",
        description: "Synthetic prompt edit check",
        style: CUSTOM_MARKER,
      };
      activeMods = [...(codeServer.mods ?? []), customMod];
      const res = await fetchPage();
      const html = await res.text();
      if (!html.includes("/__local-web/custom.css"))
        throw new Error("Custom mod stylesheet tag missing");
      const cssRes = await fetch(`${gateway.origin}/__local-web/custom.css`, {
        headers: { [LOCAL_WEB_TOKEN_HEADER]: token },
      });
      const css = await cssRes.text();
      if (!css.includes("synthetic-e2e-custom-mod"))
        throw new Error("Custom mod CSS content mismatch");
      return { result: true, detail: { customCssBytes: css.length } };
    });

    await record("undo-all-mods", async () => {
      activeMods = [];
      const res = await fetchPage();
      const html = await res.text();
      if (html.includes("/__local-web/")) throw new Error("Mod tags persisted after undo");
      const removedRes = await fetch(`${gateway.origin}/__local-web/ask-selection.js`, {
        headers: { [LOCAL_WEB_TOKEN_HEADER]: token },
      });
      await removedRes.body?.cancel();
      if (removedRes.status !== 404)
        throw new Error(`Expected 404 for disabled mod, got ${removedRes.status}`);
      return { result: true };
    });

    if (withBrowser) {
      await record("browser-save-and-mods", async () => {
        const browser = await chromium.launch({ headless: true });
        try {
          const browserContext = await browser.newContext({
            viewport: { width: 1280, height: 800 },
            extraHTTPHeaders: { [LOCAL_WEB_TOKEN_HEADER]: token },
          });
          const page = await browserContext.newPage();
          const close = browser.close.bind(browser);
          browser.close = async (options) => {
            await page
              .screenshot({ path: NodePath.join(evidenceDir, "99-last.png") })
              .catch(() => undefined);
            await close(options);
          };
          await page.goto(gateway.origin + startPath, {
            waitUntil: "domcontentloaded",
            timeout: 45_000,
          });
          await page.locator(".monaco-workbench").waitFor({ state: "visible", timeout: 45_000 });
          // isVisible() never waits, and the trust dialog appears after the workbench does.
          const trustButton = page.getByRole("button", { name: /Yes, I trust the authors/i });
          await trustButton
            .click({ timeout: 10_000 })
            .catch(() => console.warn("No workspace trust dialog; continuing"));
          await page.screenshot({ path: NodePath.join(evidenceDir, "01-stock.png") });

          // Open synthetic hello.ts via Quick Open, type a line, save, and verify disk persistence.
          const lines = page
            .locator(".editor-instance .view-lines")
            .filter({ hasText: "greeting" });
          const openSample = async () => {
            await page.keyboard.press("ControlOrMeta+P");
            await page
              .locator(".quick-input-box input")
              .waitFor({ state: "visible", timeout: 15_000 });
            await page.keyboard.type("hello.ts");
            // Enter does nothing until the file search has returned its row.
            await page
              .locator(".quick-input-list .monaco-list-row", { hasText: "hello.ts" })
              .first()
              .waitFor({ state: "visible", timeout: 20_000 });
            await page.keyboard.press("Enter");
            await lines.waitFor({ state: "visible", timeout: 20_000 });
          };
          await openSample();
          await lines.locator(".view-line").first().click();
          await page.keyboard.press("End");
          await page.keyboard.press("Enter");
          await page.keyboard.type(SAVE_MARKER);
          await page.keyboard.press("ControlOrMeta+S");

          let saved = false;
          const deadline = Date.now() + 15_000;
          while (Date.now() < deadline) {
            const disk = await NodeFSP.readFile(sampleFile, "utf8");
            if (disk.includes(SAVE_MARKER)) {
              saved = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          if (!saved)
            throw new Error("Synthetic file edit did not persist to disk after Cmd/Ctrl+S");
          const statusColor = () =>
            page
              .locator(".part.statusbar")
              .evaluate((element) => getComputedStyle(element).backgroundColor);
          const stockColor = await statusColor();
          const stockWidth = await page
            .locator(".part.editor")
            .evaluate((editor) => editor.clientWidth);

          // Check all starter mods together with the user's CSS.
          activeMods = [
            ...(codeServer.mods ?? []),
            { id: "custom", name: "Your changes", description: "Synthetic", style: CUSTOM_MARKER },
          ];
          await browserContext.grantPermissions(["clipboard-read", "clipboard-write"], {
            origin: gateway.origin,
          });
          await page.reload({ waitUntil: "domcontentloaded", timeout: 45_000 });
          await page.locator(".part.statusbar").waitFor({ state: "visible" });
          if ((await statusColor()) !== CUSTOM_COLOR)
            throw new Error("Custom mod did not visibly change the status bar");

          // Select the first line of hello.ts and check the text the mod really copies.
          await openSample();
          const firstLine = page
            .locator(".editor-instance .view-line")
            .filter({ hasText: "greeting" });
          await firstLine.waitFor({ state: "visible", timeout: 20_000 });
          const selectGreeting = async () => {
            await firstLine.click();
            await page.keyboard.press("Home");
            await page.keyboard.press("Shift+End");
            // The highlight is drawn a frame after the keys; a person cannot act sooner than that.
            await page
              .locator(".editor-instance .selected-text")
              .first()
              .waitFor({ state: "attached" });
          };
          const editorColor = await page
            .locator(".monaco-workbench")
            .first()
            .evaluate((element) =>
              getComputedStyle(element).getPropertyValue("--vscode-editor-background").trim(),
            );
          if (!editorColor || JSON.parse(themes.at(-1) ?? "{}").background !== editorColor)
            throw new Error("The host did not receive the editor background");
          const prompt = page.locator(".an-code-prompt input");
          await selectGreeting();
          await page.keyboard.press("ControlOrMeta+K");
          await prompt.waitFor({ state: "visible", timeout: 5000 });
          await page.keyboard.press("Escape");
          if ((await prompt.isVisible()) || drafts.length)
            throw new Error("Escape did not cancel the draft");
          await page.keyboard.press("ControlOrMeta+K");
          await prompt.fill("Check this greeting");
          await page.keyboard.press("Enter");
          await prompt.waitFor({ state: "hidden", timeout: 5000 });
          if (
            drafts.length !== 1 ||
            drafts[0] !==
              JSON.stringify({
                location: "hello.ts:1",
                code: "export const greeting = 'hello';",
                question: "Check this greeting",
              })
          )
            throw new Error("Expected only the selected greeting in the host draft");
          await selectGreeting();
          await page.keyboard.press("ControlOrMeta+K");
          await page.keyboard.press("ControlOrMeta+C");
          await firstLine.filter({ hasText: "//" }).waitFor({ state: "visible", timeout: 5000 });
          await page.keyboard.press("ControlOrMeta+Z");
          await firstLine.filter({ hasNotText: "//" }).waitFor({ state: "visible", timeout: 5000 });
          const expectSelectionCopied = async (trigger: () => Promise<void>) => {
            await page.evaluate(() => navigator.clipboard.writeText("untouched"));
            await selectGreeting();
            const feedback = page
              .locator(".part.statusbar")
              .getByText("Selection copied. Paste it in chat.", { exact: true });
            await feedback.waitFor({ state: "hidden", timeout: 5_000 });
            await trigger();
            await feedback.waitFor({ state: "visible", timeout: 5_000 });
            const copied = await page.evaluate(() => navigator.clipboard.readText());
            if (
              !copied.includes("hello.ts") ||
              !copied.includes("export const greeting = 'hello';")
            )
              throw new Error(`Missing file or selection: ${JSON.stringify(copied)}`);
            if (copied.includes(SAVE_MARKER) || copied.includes(validatedProject))
              throw new Error("Copied more than the file name and selection");
          };
          await expectSelectionCopied(async () => {
            await page.keyboard.press("F1");
            await page.keyboard.type("Ask about selected code");
            await page
              .locator(".quick-input-list .monaco-list-row")
              .filter({ hasText: "Ask about selected code" })
              .first()
              .click();
          });
          await expectSelectionCopied(async () => {
            await firstLine.click({ button: "right", position: { x: 12, y: 6 } });
            await page
              .locator(".monaco-menu .action-label")
              .filter({ hasText: "Ask about selected code" })
              .hover();
            await page.keyboard.press("Enter");
          });

          await page
            .locator('html[data-an-vt-enabled="1"]')
            .waitFor({ state: "attached", timeout: 10_000 });
          await page
            .locator(".part.sidebar > .header.has-composite-bar")
            .waitFor({ state: "visible" });
          const modernWidth = await page
            .locator(".part.editor")
            .evaluate((editor) => editor.clientWidth);
          if (modernWidth <= stockWidth)
            throw new Error("Modern Workbench did not reclaim the activity bar width");
          const tabsFilter = page.locator('input[aria-label="Filter open tabs"]');
          if (!(await tabsFilter.isVisible())) await page.keyboard.press("Alt+Shift+KeyV");
          await tabsFilter.fill("hello.ts");
          const selectedTab = page
            .locator("[data-an-vt-key]")
            .filter({ hasText: "hello.ts" })
            .first();
          await selectedTab.waitFor({ state: "visible", timeout: 5_000 });
          await tabsFilter.fill("");
          await selectedTab.click();
          await firstLine.waitFor({ state: "visible", timeout: 5_000 });

          const nativeStrip = page.locator(".part.editor .title.tabs .tabs-container").first();
          const tabsVisible = () =>
            nativeStrip.evaluate((element) =>
              element.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
            );
          if (await tabsVisible())
            throw new Error("Native strip still visible behind vertical tabs");
          await page.locator('[data-an-vt-action="close-rail"]').click();
          if ((await tabsFilter.isVisible()) || !(await tabsVisible()))
            throw new Error("Closing Vertical Tabs did not restore the native tab strip");
          await page.keyboard.press("Alt+Shift+KeyV");
          await tabsFilter.waitFor({ state: "visible" });
          await page.keyboard.press("Alt+Shift+KeyV");
          if (!(await tabsVisible()))
            throw new Error("Shortcut did not restore the native tab strip");

          if (routes.length) throw new Error("Opening or saving a note started a review");
          const reviewLine = lines.locator(".view-line").filter({ hasText: "@Claude" });
          const original = await NodeFSP.readFile(sampleFile, "utf8");
          for (const [index, command] of ["Discard", "Apply", "Stale"].entries()) {
            await reviewLine.click();
            await page.keyboard.press("Home");
            await page.keyboard.press("ArrowRight");
            await page.keyboard.press("ControlOrMeta+.");
            const action = page.getByText("Review with Claude", { exact: true }).first();
            await action.waitFor({ state: "visible", timeout: 5000 });
            if (routes.length !== index) throw new Error("Showing Quick Fix started a review");
            const received = new Promise<string>((resolve) => {
              onReview = resolve;
            });
            await action.click();
            const draft = JSON.parse(
              await Promise.race([
                received,
                new Promise<never>((_, reject) =>
                  AbortSignal.timeout(5000).addEventListener("abort", () =>
                    reject(new Error("Missing review request")),
                  ),
                ),
              ]),
            );
            if (
              draft.code !== reviewBlock ||
              draft.provider !== "Claude" ||
              draft.question !== "Clamp negative totals."
            )
              throw new Error("Wrong review scope or recipient");
            const replacement = reviewBlock.replace(
              "  // @Claude Clamp negative totals.\n  return price;",
              "  return Math.max(price, 0);",
            );
            if (command === "Stale") {
              await reviewLine.click();
              await page.keyboard.press("End");
              await page.keyboard.type("!");
              await reviewLine.filter({ hasText: "totals.!" }).waitFor({ state: "visible" });
            }
            if (
              !reviews?.reply(draft.requestId, replacement) ||
              reviews.reply(draft.requestId, replacement)
            )
              throw new Error("Expected one response per request");
            if (command === "Stale") {
              await page
                .getByText("The file changed. Run Quick Fix again.", { exact: true })
                .first()
                .waitFor({ state: "visible", timeout: 5000 });
              await reviewLine.click();
              await page.keyboard.press("ControlOrMeta+Z");
              await page.keyboard.press("Escape");
              continue;
            }
            const button = page.locator('[aria-label="' + command + ' reviewed edit"]').first();
            await button.waitFor({ state: "visible", timeout: 10000 });
            if ((await NodeFSP.readFile(sampleFile, "utf8")) !== original)
              throw new Error("Diff preview wrote to the project");
            await button.click();
            await button.waitFor({ state: "hidden" });
            if (command === "Apply") {
              const changed = lines.locator(".view-line").filter({ hasText: "Math.max(price, 0)" });
              await changed.waitFor({ state: "visible" });
              await changed.click();
              await page.keyboard.press("ControlOrMeta+Z");
            }
            await reviewLine.waitFor({ state: "visible" });
          }
          await page.screenshot({ path: NodePath.join(evidenceDir, "02-mods-on.png") });
          await browserContext.close();

          // Cold reopen: shut down gateway + code-server supervisor completely, verify clean stop,
          // then start a fresh code-server + gateway + browser context on the same profile/project.
          reviews?.close();
          await gatewayClose?.();
          gatewayClose = undefined;
          const coldStopped = serverProcess ? await serverProcess.stop() : false;
          if (!coldStopped) throw new Error("Code OSS did not stop cleanly before cold reopen");
          await NodeFSP.rm(socketDir, { recursive: true, force: true });
          await NodeFSP.mkdir(socketDir, { recursive: true, mode: 0o700 });

          const reopened = await launchServer(socketDir);
          serverProcess = reopened.proc;
          gatewayClose = reopened.started.close;

          const reopenedContext = await browser.newContext({
            viewport: { width: 1280, height: 800 },
            extraHTTPHeaders: { [LOCAL_WEB_TOKEN_HEADER]: token },
          });
          const reopenedPage = await reopenedContext.newPage();
          await reopenedPage.goto(reopened.started.origin + startPath, {
            waitUntil: "domcontentloaded",
            timeout: 45_000,
          });
          await reopenedPage
            .locator(".monaco-workbench")
            .waitFor({ state: "visible", timeout: 45_000 });
          await reopenedPage.locator(".part.statusbar").waitFor({ state: "visible" });
          const reopenedStatusColor = () =>
            reopenedPage
              .locator(".part.statusbar")
              .evaluate((element) => getComputedStyle(element).backgroundColor);
          if ((await reopenedStatusColor()) !== CUSTOM_COLOR)
            throw new Error("Custom mod color did not persist across cold reopen");
          const reopenedLines = reopenedPage
            .locator(".editor-instance .view-lines")
            .filter({ hasText: SAVE_MARKER });

          const coldLine = reopenedLines
            .locator(".view-line")
            .filter({ hasText: "greeting" })
            .first();
          const coldPrompt = reopenedPage.locator(".an-code-prompt");
          const coldShortcut = async () => {
            await reopenedPage.keyboard.press("ControlOrMeta+P");
            await reopenedPage
              .locator(".quick-input-box input")
              .waitFor({ state: "visible", timeout: 15_000 });
            await reopenedPage.keyboard.type("hello.ts");
            await reopenedPage
              .locator(".quick-input-list .monaco-list-row", { hasText: "hello.ts" })
              .first()
              .waitFor({ state: "visible", timeout: 20_000 });
            await reopenedPage.keyboard.press("Enter");
            await reopenedLines.waitFor({ state: "visible", timeout: 20_000 });
            await coldLine.click();
            await reopenedPage.keyboard.press("Home");
            await reopenedPage.keyboard.press("Shift+End");
            await reopenedPage
              .locator(".editor-instance .selected-text")
              .first()
              .waitFor({ state: "attached" });
            await reopenedPage.keyboard.press("ControlOrMeta+K");
          };
          await coldShortcut();
          await coldPrompt.waitFor({ state: "visible", timeout: 5000 });
          await reopenedPage.keyboard.press("Escape");
          await reopenedLines.locator(".view-line").filter({ hasText: "@Claude" }).click();
          await reopenedPage.keyboard.press("ControlOrMeta+.");
          await reopenedPage
            .getByText("Review with Claude", { exact: true })
            .first()
            .waitFor({ state: "visible", timeout: 5000 });
          await reopenedPage.keyboard.press("Escape");
          await reopenedPage.screenshot({
            path: NodePath.join(evidenceDir, "02b-cold-reopen.png"),
          });

          // Undo all mods and check that no workbench changes survive the reload.
          activeMods = [];
          await prepareAskSelection(profile, false);
          await prepareRouteComments(profile, false);
          await reopenedPage.reload({ waitUntil: "domcontentloaded", timeout: 45_000 });
          await reopenedPage
            .locator(".monaco-workbench")
            .waitFor({ state: "visible", timeout: 45_000 });
          await reopenedPage.locator(".part.activitybar").waitFor({ state: "visible" });
          await reopenedPage.locator(".part.statusbar").waitFor({ state: "visible" });
          await reopenedPage
            .waitForFunction(
              (stock) => {
                const bar = document.querySelector(".part.statusbar");
                return bar && getComputedStyle(bar).backgroundColor === stock;
              },
              stockColor,
              { timeout: 10_000 },
            )
            .catch(async () => {
              throw new Error(
                `Status bar after undo: ${await reopenedStatusColor()}, expected ${stockColor}`,
              );
            });

          await coldShortcut();
          if (await coldPrompt.count()) throw new Error("Inline prompt survived undo");
          await reopenedPage.keyboard.press("Escape");
          if (
            await reopenedPage
              .locator('[data-an-vt-enabled], [data-an-vt-key], link[href*="/__local-web/"]')
              .count()
          )
            throw new Error("Editor redesign still present after undo");
          await reopenedPage.screenshot({ path: NodePath.join(evidenceDir, "03-reverted.png") });
          await reopenedContext.close();

          return {
            result: true,
            detail: {
              savedFile: sampleFile,
              reopenedOrigin: reopened.started.origin,
              reopenedPid: reopened.proc.pid,
              screenshots: [
                "01-stock.png",
                "02-mods-on.png",
                "02b-cold-reopen.png",
                "03-reverted.png",
              ],
            },
          };
        } finally {
          await browser.close();
        }
      });
    }
  } finally {
    reviews?.close();
    await gatewayClose?.().catch(() => {});
    const stopped = serverProcess ? await serverProcess.stop().catch(() => false) : true;
    if (!stopped) {
      process.exitCode = 1;
      steps.push({
        name: "teardown",
        ok: false,
        ms: 0,
        detail: { error: "Owned code-server process group remained alive after teardown" },
      });
    }
    if (stopped) {
      await NodeFSP.rm(socketDir, { recursive: true, force: true });
      await NodeFSP.rm(scratch, { recursive: true, force: true });
    }
    const receipt = {
      app: codeServer.id,
      version: codeServer.version,
      withBrowser,
      durationMs: Date.now() - startedAt,
      ok: steps.length > 0 && steps.every((s) => s.ok),
      steps,
    };
    await NodeFSP.writeFile(
      NodePath.join(evidenceDir, "evidence.json"),
      JSON.stringify(receipt, null, 2) + "\n",
      "utf8",
    );
    console.log(JSON.stringify(receipt, null, 2));
  }
}

await main();

// @effect-diagnostics nodeBuiltinImport:off -- The synthetic check installs and runs the real release in a temporary folder.
// @effect-diagnostics globalFetch:off -- The check calls the loopback gateway the way the app's own tab does.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import { chromium } from "playwright-core";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createLocalWebApp } from "./LocalWebApp.ts";
import type { LocalWebManifest } from "./LocalWebManifest.ts";

vi.mock("./AppTab.ts", () => ({ createAppTab: (app: unknown) => app }));

// Opt-in synthetic check of one real release in a temporary profile, with a pinned download.
// Run: LOCALWEB_E2E_APP=memos LOCALWEB_E2E_EVIDENCE=<empty folder> vp test run --maxWorkers=1
// --testTimeout=600000 LocalWebE2E.test.ts. Nothing outside the temporary folder is read.
const appId = process.env.LOCALWEB_E2E_APP;
const evidenceDir = process.env.LOCALWEB_E2E_EVIDENCE;

type Started = {
  readonly origin: string;
  readonly url: string;
  readonly guest: { readonly headers: Record<string, string> };
  stop(): Promise<void>;
};

const stops: Array<() => Promise<void>> = [];
const folders: string[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  for (const folder of folders.splice(0))
    await NodeFSP.rm(folder, { recursive: true, force: true });
});

it.skipIf(!appId || !evidenceDir)(
  "installs, opens, edits, observes and undoes changes in the real app",
  async () => {
    const module = (await import(`./localWeb/${appId}.ts`)) as Record<string, unknown>;
    const manifest = Object.values(module).find(
      (value): value is LocalWebManifest =>
        typeof value === "object" && value !== null && "release" in value && "run" in value,
    );
    expect(manifest, "no manifest exported by that app").toBeDefined();
    const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "localweb-e2e-"));
    folders.push(temp);
    const base = NodePath.join(temp, manifest!.id);
    const app = createLocalWebApp(base, manifest!);
    const evidence: Array<Record<string, unknown>> = [];
    const open = async (step: string) => {
      const server = await (
        app.tab as unknown as { start(signal: AbortSignal): Promise<Started> }
      ).start(new AbortController().signal);
      stops.push(server.stop);
      const response = await fetch(server.url, {
        headers: { ...server.guest.headers, accept: "text/html" },
      });
      const html = await response.text();
      const tags = [...html.matchAll(/\/__local-web\/([A-Za-z0-9._-]+\.(?:css|js))/g)].map(
        (match) => match[1]!,
      );
      const assets: Record<string, number> = {};
      for (const asset of tags)
        assets[asset] = (
          await fetch(new URL(`/__local-web/${asset}`, server.url), {
            headers: server.guest.headers,
          })
        ).status;
      const unauthenticated = (await fetch(server.url)).status;
      evidence.push({
        step,
        status: response.status,
        bytes: html.length,
        title: /<title>([^<]{0,80})<\/title>/.exec(html)?.[1] ?? null,
        modAssets: assets,
        withoutLaunchToken: unauthenticated,
      });
      await server.stop();
      stops.pop();
      return { response, tags, assets, unauthenticated };
    };

    // 1. Install and open with no mods: the real UI answers and the gate refuses a bare request.
    const baseline = await open("open, no mods");
    expect(baseline.response.status).toBe(200);
    expect(baseline.tags).toEqual([]);
    expect(baseline.unauthenticated).toBe(403);

    // 2. Each starter mod: on shows its asset on the next open, off removes it again.
    for (const mod of manifest!.mods ?? []) {
      await app.setMod(mod.id, true);
      const on = await open(`${mod.id} on`);
      expect(on.tags.some((tag) => tag.startsWith(mod.id + "."))).toBe(true);
      expect(Object.values(on.assets).every((status) => status === 200)).toBe(true);
      await app.setMod(mod.id, false);
      const off = await open(`${mod.id} undone`);
      expect(off.tags).toEqual([]);
    }

    // 3. An edit written to the custom folder is observed, and removing it is undone cleanly.
    const custom = NodePath.join(base, "custom");
    await NodeFSP.mkdir(custom, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(custom, "mod.css"),
      "html{outline:1px solid transparent}",
    );
    await app.setMod("custom", true);
    expect((await open("custom edit on")).tags).toContain("custom.css");
    await NodeFSP.rm(custom, { recursive: true, force: true });
    expect((await open("custom edit removed")).tags).toEqual([]);

    // 4. The data stays inside the temporary profile.
    const profile = await NodeFSP.readdir(NodePath.join(base, "profile"));
    evidence.push({ step: "profile folders", entries: profile.toSorted() });
    await NodeFSP.mkdir(evidenceDir!, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(evidenceDir!, `${manifest!.id}-e2e.json`),
      JSON.stringify({ app: manifest!.id, version: manifest!.version, evidence }, null, 2),
    );
  },
);

// Headless browser pass: LOCALWEB_E2E_BROWSER may name an executable. Each mod's visible effect is
// checked and rolled back, with a screenshot per state; a synthetic textarea stands in for the editor.
it.skipIf(!appId || !evidenceDir)(
  "shows each mod's visible effect in a real browser and rolls it back",
  async () => {
    const module = (await import(`./localWeb/${appId}.ts`)) as Record<string, unknown>;
    const manifest = Object.values(module).find(
      (value): value is LocalWebManifest =>
        typeof value === "object" && value !== null && "release" in value && "run" in value,
    )!;
    const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "localweb-e2e-"));
    folders.push(temp);
    const base = NodePath.join(temp, manifest.id);
    const app = createLocalWebApp(base, manifest);
    await NodeFSP.mkdir(evidenceDir!, { recursive: true });
    const browser = await chromium.launch({
      headless: true,
      ...(process.env.LOCALWEB_E2E_BROWSER
        ? { executablePath: process.env.LOCALWEB_E2E_BROWSER }
        : {}),
    });
    const observed: Array<Record<string, unknown>> = [];
    try {
      const look = async (
        step: string,
        act?: (page: import("playwright-core").Page) => Promise<unknown>,
      ) => {
        const server = await (
          app.tab as unknown as { start(signal: AbortSignal): Promise<Started> }
        ).start(new AbortController().signal);
        stops.push(server.stop);
        const context = await browser.newContext({ extraHTTPHeaders: server.guest.headers });
        try {
          const page = await context.newPage();
          await page.goto(server.url, { waitUntil: "load" });
          await page.waitForTimeout(500);
          const result = (await act?.(page)) ?? null;
          const style = await page.evaluate(() => ({
            fontSize: getComputedStyle(document.documentElement).fontSize,
            background: getComputedStyle(document.body).backgroundColor,
          }));
          await page.screenshot({
            path: NodePath.join(evidenceDir!, `${manifest.id}-${step.replaceAll(/\W+/g, "-")}.png`),
          });
          observed.push({ step, style, result });
          return { style, result };
        } finally {
          await context.close();
          await server.stop();
          stops.pop();
        }
      };
      const journal = async (page: import("playwright-core").Page) => {
        await page.evaluate(() => {
          const area = document.createElement("textarea");
          area.id = "e2e-editor";
          document.body.append(area);
          area.focus();
        });
        await page.keyboard.press("Alt+j");
        return page.inputValue("#e2e-editor");
      };

      const before = await look("baseline", journal);
      expect(before.result).toBe("");
      for (const mod of manifest.mods ?? []) {
        await app.setMod(mod.id, true);
        const on = await look(`${mod.id}-on`, journal);
        if (mod.style) {
          expect(on.style.fontSize).not.toBe(before.style.fontSize);
        }
        if (mod.script) {
          expect(on.result).toMatch(/^#journal\/\d{4}-\d{2}-\d{2} $/);
        }
        await app.setMod(mod.id, false);
        const off = await look(`${mod.id}-undone`, journal);
        expect(off.style).toEqual(before.style);
        expect(off.result).toBe("");
      }
      const custom = NodePath.join(base, "custom");
      await NodeFSP.mkdir(custom, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(custom, "mod.css"),
        "body{background-color:rgb(1,2,3)!important}",
      );
      await app.setMod("custom", true);
      expect((await look("custom-on")).style.background).toBe("rgb(1, 2, 3)");
      await NodeFSP.rm(custom, { recursive: true, force: true });
      expect((await look("custom-removed")).style).toEqual(before.style);
    } finally {
      await browser.close();
      await NodeFSP.writeFile(
        NodePath.join(evidenceDir!, `${manifest.id}-browser.json`),
        JSON.stringify({ app: manifest.id, version: manifest.version, observed }, null, 2),
      );
    }
  },
);

// Real Memos editor: a note that ends in a code block keeps its code and still saves the journal tag.
it.skipIf(appId !== "memos" || !evidenceDir)(
  "saves Option J's journal tag outside a trailing code block in the real Memos editor",
  async () => {
    const { memos } = await import("./localWeb/memos.ts");
    const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "localweb-e2e-"));
    folders.push(temp);
    const app = createLocalWebApp(NodePath.join(temp, memos.id), memos);
    await app.setMod("journal-shortcut", true);
    await NodeFSP.mkdir(evidenceDir!, { recursive: true });
    const browser = await chromium.launch({
      headless: true,
      ...(process.env.LOCALWEB_E2E_BROWSER
        ? { executablePath: process.env.LOCALWEB_E2E_BROWSER }
        : {}),
    });
    const server = await (
      app.tab as unknown as { start(signal: AbortSignal): Promise<Started> }
    ).start(new AbortController().signal);
    stops.push(server.stop);
    try {
      const context = await browser.newContext({ extraHTTPHeaders: server.guest.headers });
      const page = await context.newPage();
      await page.goto(server.url, { waitUntil: "load" });
      await page.locator('input[type="text"]').first().fill("e2e-user");
      await page
        .locator('input[type="password"]')
        .first()
        .fill(`e2e-${NodePath.basename(temp)}-Aa1!`);
      await page.getByRole("button", { name: "Create admin account" }).click();
      const skip = page.getByRole("button", { name: "Skip", exact: true });
      await skip.click({ timeout: 5_000 }).catch(() => {});
      const editor = page.locator('[role="textbox"][contenteditable="true"]').first();
      await editor.click();
      await page.keyboard.type("note with code");
      await page.keyboard.press("Enter");
      await page.keyboard.type("```js");
      await page.keyboard.press("Enter");
      await page.keyboard.type("const a = 1;");
      await page.keyboard.press("Alt+j");
      await expect
        .poll(() => editor.evaluate((node) => node.lastElementChild?.textContent ?? ""))
        .toMatch(/^#journal\/\d{4}-\d{2}-\d{2} $/);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      const database = () =>
        NodeChildProcess.execFileSync("find", [temp, "-name", "*.db"], { encoding: "utf8" })
          .trim()
          .split("\n")[0]!;
      await expect
        .poll(() =>
          NodeChildProcess.execFileSync(
            "sqlite3",
            [database(), "select content, payload from memo"],
            {
              encoding: "utf8",
            },
          ),
        )
        .toMatch(
          /```js\nconst a = 1;\n```[\s\S]*"tags":\["journal", "journal\/\d{4}-\d{2}-\d{2}"\]/,
        );
      await page.screenshot({ path: NodePath.join(evidenceDir!, "memos-journal-after-code.png") });
    } finally {
      await browser.close();
    }
  },
);

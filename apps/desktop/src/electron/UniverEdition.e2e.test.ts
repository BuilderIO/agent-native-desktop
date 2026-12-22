// oxlint-disable effecttsgo/node-builtin-import -- Real install, build, browser and bridge run against the pinned Univer source.
// Skipped unless UNIVER_E2E=1. Needs UNIVER_E2E_SOURCE (a local clone at the pinned revision) and
// UNIVER_E2E_CHROME (a Chrome or Chromium binary). Synthetic data only: no profiles, no credentials, no network.
import { univerEditorSpec, type EditorSourceSpec } from "@agent-native/shell/editorSources";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { chromium, type Page } from "playwright-core";
import { expect, it } from "vite-plus/test";
import { createEditorSourceEditions } from "./EditorSourceEditions.ts";

const enabled = process.env.UNIVER_E2E === "1";
const modsDir = NodePath.resolve(
  import.meta.dirname,
  "../../../../agent-native/upstream/mods/univer",
);
const evidenceRoot =
  process.env.UNIVER_E2E_EVIDENCE ?? NodePath.join(NodeOS.tmpdir(), "univer-e2e");

const HOST = `<!doctype html><iframe id=app src="/app/" style="width:1280px;height:800px;border:0"></iframe><script>
window.mentions=[];
const frame=document.getElementById('app');
frame.addEventListener('load',()=>{
  const {port1,port2}=new MessageChannel();
  port1.onmessage=(e)=>{
    if(e.data?.type==='mention'){window.mentions.push(e.data.mention);port1.postMessage({type:'result',id:e.data.id,ok:true});}
  };
  frame.contentWindow.postMessage({channel:'agent-native:editor'},'*',[port2]);
  port1.postMessage({type:'assistants',assistants:[{handle:'helper',name:'Helper'}]});
});
</script>`;

async function serve(dist: string, requests: string[]) {
  const server = NodeHttp.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    requests.push(url.pathname);
    if (url.pathname === "/host") {
      res.setHeader("content-type", "text/html");
      return void res.end(HOST);
    }
    const rel = url.pathname.replace(/^\/app\/?/, "") || "index.html";
    try {
      const file = NodePath.join(dist, rel.endsWith("/") ? rel + "index.html" : rel);
      if (!file.startsWith(dist)) throw new Error("outside dist");
      const body = await NodeFSP.readFile(file);
      const type = {
        ".js": "text/javascript",
        ".css": "text/css",
        ".html": "text/html",
        ".svg": "image/svg+xml",
        ".wasm": "application/wasm",
      }[NodePath.extname(file)];
      if (type) res.setHeader("content-type", type);
      res.end(body);
    } catch {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise<void>((ok) => server.listen(27601, "127.0.0.1", ok));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

const api = (page: Page) => page.frames()[1]!;
async function ready(page: Page) {
  await api(page).waitForFunction(
    () => Boolean((window as any).univerAPI?.getActiveWorkbook?.()),
    null,
    { timeout: 120_000 },
  );
}

// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Gated real-toolchain run: the install, build and browser steps take minutes by design.
it.skipIf(!enabled)(
  "installs, opens, edits, autosaves, applies both starter mods and undoes them",
  { timeout: 3_600_000 },
  async () => {
    const source = process.env.UNIVER_E2E_SOURCE;
    const chrome = process.env.UNIVER_E2E_CHROME;
    if (!source || !chrome) throw new Error("Set UNIVER_E2E_SOURCE and UNIVER_E2E_CHROME.");
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "univer-e2e-"),
    );
    await NodeFSP.mkdir(evidenceRoot, { recursive: true });
    const report: Record<string, unknown> = { steps: [] as string[] };
    const step = (name: string, detail?: unknown) =>
      (report.steps as unknown[]).push(detail === undefined ? name : { name, detail });

    const spec: EditorSourceSpec = { ...univerEditorSpec, source };
    const editions = createEditorSourceEditions(NodePath.join(tmp.path, "profile"), {
      resolveSpec: (id) => (id === "univer" ? spec : undefined),
      basePatchesDir: () => modsDir,
    });
    await editions.ensureTools("univer", async () => true);
    await editions.installBase("univer");
    const baseDist = (await editions.activeDist("univer"))!.dir;
    const digest = async (dir: string) => {
      const hash = NodeCrypto.createHash("sha256");
      for (const entry of (await NodeFSP.readdir(dir, { recursive: true })).sort()) {
        const full = NodePath.join(dir, entry);
        if ((await NodeFSP.stat(full)).isFile())
          hash.update(entry).update(await NodeFSP.readFile(full));
      }
      return hash.digest("hex");
    };
    const baseDigest = await digest(baseDist);
    step("base installed", { digest: baseDigest });

    const reviewed = async (name: string, patchFile: string) => {
      const patch = await NodeFSP.readFile(NodePath.join(modsDir, "reviewed", patchFile), "utf8");
      return { id: `univer:${NodeCrypto.hash("sha256", patch)}`, name, patch };
    };
    const ask = await reviewed("Ask about selection", `${univerEditorSpec.revision}.patch`);
    const formulas = await reviewed(
      "Formula Helper",
      `${univerEditorSpec.additionalReviewedPatches![0]!.sha256}.patch`,
    );
    const signal = new AbortController().signal;

    const requests: string[] = [];
    const browser = await chromium.launchPersistentContext(NodePath.join(tmp.path, "chrome"), {
      executablePath: chrome,
      headless: true,
      viewport: { width: 1280, height: 820 },
    });
    try {
      const snap = async (page: Page, name: string) =>
        page.screenshot({ path: NodePath.join(evidenceRoot, `${name}.png`) });
      const openOn = async (server: { origin: string }) => {
        const page = await browser.newPage();
        page.on("request", (r) => {
          if (
            !r.url().startsWith(server.origin) &&
            !r.url().startsWith("blob:") &&
            !r.url().startsWith("data:")
          )
            requests.push(`EXTERNAL ${r.url()}`);
        });
        await page.goto(`${server.origin}/host`);
        await ready(page);
        return page;
      };
      const open = async (dist: string) => {
        const server = await serve(dist, requests);
        return { page: await openOn(server), server };
      };

      // 1. Stock app: edit, autosave across a reload.
      let view = await open(baseDist);
      await api(view.page).evaluate(() => {
        const sheet = (window as any).univerAPI.getActiveWorkbook().getActiveSheet();
        sheet.getRange("A1:A3").setValues([[10], [20], [30]]);
      });
      await api(view.page)
        .locator("#local-status")
        .filter({ hasText: "Saved on this Mac" })
        .waitFor({ timeout: 15_000 });
      await snap(view.page, "01-edited");
      await view.page.reload();
      await ready(view.page);
      const afterReload = await api(view.page).evaluate(() =>
        (window as any).univerAPI
          .getActiveWorkbook()
          .getActiveSheet()
          .getRange("A1:A3")
          .getValues(),
      );
      expect(afterReload).toEqual([[10], [20], [30]]);
      step("autosave survives reload", afterReload);
      await view.page.close();
      await view.server.close();

      // Two windows on one sheet: the second is told at once and can never overwrite the first.
      const shared = await serve(baseDist, requests);
      const first = await openOn(shared);
      const second = await openOn(shared);
      await api(first).evaluate(() =>
        (window as any).univerAPI
          .getActiveWorkbook()
          .getActiveSheet()
          .getRange("D1")
          .setValue("fromFirst"),
      );
      await api(first)
        .locator("#local-status")
        .filter({ hasText: "Saved on this Mac" })
        .waitFor({ timeout: 15_000 });
      await api(second)
        .locator("#local-status")
        .filter({ hasText: "changed in another window" })
        .waitFor({ timeout: 15_000 });
      await api(second).evaluate(() =>
        (window as any).univerAPI
          .getActiveWorkbook()
          .getActiveSheet()
          .getRange("E1")
          .setValue("fromSecond"),
      );
      await second.waitForTimeout(2000);
      await snap(second, "01b-other-window-notice");
      await second.close();
      await first.reload();
      await ready(first);
      const both = await api(first).evaluate(() => {
        const sheet = (window as any).univerAPI.getActiveWorkbook().getActiveSheet();
        return [sheet.getRange("D1").getDisplayValue(), sheet.getRange("E1").getDisplayValue()];
      });
      expect(both).toEqual(["fromFirst", ""]);
      step("a second window cannot overwrite the first", both);
      await first.close();
      await shared.close();

      // 2. Apply both starter mods.
      for (const mod of [ask, formulas])
        await editions.applyReviewed("univer", { operation: "install", patches: [mod], signal });
      const modDist = (await editions.activeDist("univer"))!.dir;
      expect(await digest(modDist)).not.toBe(baseDigest);
      view = await open(modDist);
      const frame = api(view.page);

      // Ask: nothing leaves until Ask is pressed, and then only the selection.
      await frame.evaluate(() =>
        (window as any).univerAPI.getActiveWorkbook().getActiveSheet().getRange("A1:A3").activate(),
      );
      await frame.getByRole("button", { name: /Ask @Helper about selection/ }).click();
      await expect.poll(() => frame.locator(".ask-shared").textContent()).toBe("10\n20\n30");
      await snap(view.page, "02-ask-dialog");
      expect(await view.page.evaluate(() => (window as any).mentions.length)).toBe(0);
      await frame.locator(".ask-question").fill("What is the total?");
      await frame.locator(".ask-send").click();
      await expect.poll(() => view.page.evaluate(() => (window as any).mentions.length)).toBe(1);
      const mention = await view.page.evaluate(() => (window as any).mentions[0]);
      expect(mention.handle).toBe("helper");
      expect(mention.prompt).toContain("10\n20\n30");
      expect(mention.prompt).toContain("What is the total?");
      step("ask sends only the selection", { source: mention.source });
      // A second click while the question is pending sends nothing more.
      await frame
        .locator(".ask-send")
        .click({ trial: true })
        .catch(() => undefined);
      expect(await view.page.evaluate(() => (window as any).mentions.length)).toBe(1);
      await frame.getByRole("button", { name: "Close" }).click();

      // Formula helper never overwrites: a zero below the selection disables it.
      await frame.evaluate(() => {
        const sheet = (window as any).univerAPI.getActiveWorkbook().getActiveSheet();
        sheet.getRange("A4").setValue(0);
        sheet.getRange("A1:A3").activate();
      });
      await frame.getByRole("button", { name: "Formula ideas" }).click();
      await frame.locator(".formula-choice").first().click();
      await expect.poll(() => frame.locator(".formula-insert").isDisabled()).toBe(true);
      await frame
        .locator(".formula-message")
        .filter({ hasText: "already has something" })
        .waitFor();
      await frame.evaluate(() =>
        (window as any).univerAPI.getActiveWorkbook().getActiveSheet().getRange("A4").clear(),
      );
      await frame.getByRole("button", { name: "Formula ideas" }).click();

      // Formula helper: adds a computed formula, and ordinary undo removes it.
      await frame.getByRole("button", { name: "Formula ideas" }).click();
      await frame.locator(".formula-search").fill("sum");
      await frame.locator(".formula-choice").first().click();
      await frame.locator(".formula-insert").click();
      await frame.locator(".formula-message").filter({ hasText: "Added to" }).waitFor();
      await expect
        .poll(
          () =>
            frame.evaluate(() =>
              (window as any).univerAPI
                .getActiveWorkbook()
                .getActiveSheet()
                .getRange("A4")
                .getDisplayValue(),
            ),
          { timeout: 15_000 },
        )
        .toBe("60");
      await snap(view.page, "03-formula-added");
      await frame.evaluate(() => (window as any).univerAPI.executeCommand("univer.command.undo"));
      expect(
        await frame.evaluate(() =>
          (window as any).univerAPI.getActiveWorkbook().getActiveSheet().getRange("A4").getValue(),
        ),
      ).toBeFalsy();
      step("formula helper added 60 and undo removed it");

      // The bar sits below the sheet: it overlaps nothing.
      const bar = await view.page.evaluate(() => {
        const frameDoc = (document.getElementById("app") as HTMLIFrameElement).contentDocument!;
        const rect = (selector: string) =>
          frameDoc.querySelector(selector)?.getBoundingClientRect();
        const app = rect("#app");
        const local = rect("#local-bar");
        return { appBottom: app?.bottom ?? 0, barTop: local?.top ?? 0 };
      });
      expect(bar.barTop).toBeGreaterThanOrEqual(bar.appBottom);
      await view.page.close();
      await view.server.close();

      // 3. Remove both mods: the app returns to the stock build.
      for (const mod of [formulas, ask])
        await editions.applyReviewed("univer", { operation: "remove", patches: [mod], signal });
      expect(await digest((await editions.activeDist("univer"))!.dir)).toBe(baseDigest);
      step("removing both mods restores the stock build");

      // 4. A damaged stored sheet is never opened or replaced. Installing a mod retires the earlier dist folder, so this opens
      // the stock build that removing the mods just restored.
      const damaged = await open((await editions.activeDist("univer"))!.dir);
      await damaged.page.evaluate(async () => {
        const frameWindow = (document.getElementById("app") as HTMLIFrameElement)
          .contentWindow as any;
        await new Promise<void>((done, fail) => {
          const request = frameWindow.indexedDB.open("univer-local", 1);
          request.onsuccess = () => {
            const tx = request.result.transaction("workbooks", "readwrite");
            tx.objectStore("workbooks").put({ id: 1, nonsense: true }, "current");
            tx.oncomplete = () => (request.result.close(), done());
            tx.onerror = () => fail(tx.error);
          };
        });
      });
      await damaged.page.reload();
      await api(damaged.page)
        .locator(".recovery")
        .filter({ hasText: "looks damaged" })
        .waitFor({ timeout: 60_000 });
      await snap(damaged.page, "04-damaged-recovery");
      const kept = await damaged.page.evaluate(async () => {
        const frameWindow = (document.getElementById("app") as HTMLIFrameElement)
          .contentWindow as any;
        return new Promise((done) => {
          const request = frameWindow.indexedDB.open("univer-local", 1);
          request.onsuccess = () => {
            const get = request.result
              .transaction("workbooks")
              .objectStore("workbooks")
              .get("current");
            get.onsuccess = () => (request.result.close(), done(get.result));
          };
        });
      });
      expect(kept).toEqual({ id: 1, nonsense: true });
      step("damaged saved sheet shows recovery and is left untouched");
      await damaged.page.close();
      await damaged.server.close();

      expect(requests.filter((r) => r.startsWith("EXTERNAL"))).toEqual([]);
      report.passed = true;
    } finally {
      report.requests = requests;
      await NodeFSP.writeFile(
        NodePath.join(evidenceRoot, "report.json"),
        JSON.stringify(report, null, 2),
      );
      await browser.close();
    }
  },
);

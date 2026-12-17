// @effect-diagnostics nodeBuiltinImport:off -- Real launch of the pinned Syncthing release in a throwaway profile.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { chromium } from "playwright-core";
import { expect, it, vi } from "vite-plus/test";
import {
  gatewayClient,
  runLocalWebE2e,
  runModScript,
  type GatewayClient,
  type OpenApp,
} from "./localWebE2e.ts";
import { helpScript, summaryScript, syncthing } from "./syncthing.ts";

vi.mock("../AppTab.ts", () => ({ createAppTab: (app: unknown) => app }));

// Synthetic only: set LOCAL_WEB_E2E=1 and run on a machine cleared for it. It never reads a personal
// profile, adds no device, and shares only an empty folder inside its own temporary directory.
// The first run downloads the release, so on a slow connection pass --testTimeout=300000.
// Set LOCAL_WEB_E2E_SCREENSHOTS to a folder to also check the mods in headless Chromium.
const enabled = process.env.LOCAL_WEB_E2E === "1";
const screenshots = process.env.LOCAL_WEB_E2E_SCREENSHOTS;
const CUSTOM_COLOR = "rgb(91, 33, 182)";

// The page as a person sees it: stock, then both starter mods and a custom change, then stock again.
async function checkInBrowser(
  folder: string,
  open: () => Promise<OpenApp>,
  setMod: (id: string, enabled: boolean) => Promise<void>,
  custom: string,
) {
  await NodeFSP.mkdir(folder, { recursive: true });
  await NodeFSP.mkdir(custom, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(custom, "mod.css"),
    `nav.navbar { background-color: ${CUSTOM_COLOR} !important; }`,
  );
  const browser = await chromium.launch({ headless: true });
  try {
    const visit = async (name: string, mods: boolean) => {
      for (const id of ["sync-summary", "sync-help", "custom"]) await setMod(id, mods);
      const app = await open();
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        extraHTTPHeaders: { ...app.headers },
      });
      try {
        await context.grantPermissions(["clipboard-read", "clipboard-write"], {
          origin: app.origin,
        });
        const page = await context.newPage();
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.goto(app.url);
        await page.getByText("E2E sample").first().waitFor({ timeout: 30_000 });
        const color = await page
          .locator("nav.navbar")
          .first()
          .evaluate((element) => getComputedStyle(element).backgroundColor);
        const summary = page.getByRole("status").filter({ hasText: "folder" });
        const help = page.getByRole("button", { name: "Copy sync status for help" });
        if (mods) {
          await summary.waitFor({ timeout: 15_000 });
          await summary.filter({ hasText: "1 up to date" }).waitFor({ timeout: 15_000 });
          // The line must not sit underneath the app's own navigation bar.
          expect(
            await summary.evaluate((element) => {
              const box = element.getBoundingClientRect();
              return element.contains(
                document.elementFromPoint(box.left + 20, box.top + box.height / 2),
              );
            }),
          ).toBe(true);
          await help.click();
          await page.getByRole("button", { name: /^Copied/ }).waitFor({ timeout: 15_000 });
          const copied = await page.evaluate(() => navigator.clipboard.readText());
          expect(copied).toContain("Folder 1: idle");
          expect(copied).not.toContain("E2E sample");
        } else {
          expect(await summary.count()).toBe(0);
          expect(await help.count()).toBe(0);
        }
        await page.screenshot({ path: NodePath.join(folder, `${name}.png`) });
        expect(errors).toEqual([]);
        return color;
      } finally {
        await context.close();
        await app.stop();
      }
    };
    const stock = await visit("01-stock", false);
    expect(await visit("02-mods-on", true)).toBe(CUSTOM_COLOR);
    expect(await visit("03-undone", false)).toBe(stock);
  } finally {
    await browser.close();
  }
}

const exec = (file: string, args: readonly string[]) =>
  new Promise<string>((resolve) =>
    NodeChildProcess.execFile(file, [...args], (_error, stdout) => resolve(stdout)),
  );

async function expectPrivateByDefault(client: GatewayClient, home: string) {
  const options = JSON.parse((await client.get("/rest/config/options")).text);
  expect(options.globalAnnounceEnabled).toBe(false);
  expect(options.localAnnounceEnabled).toBe(false);
  expect(options.relaysEnabled).toBe(false);
  expect(options.natEnabled).toBe(false);
  expect(options.urAccepted).toBe(-1);
  expect(options.listenAddresses).toEqual(["tcp://127.0.0.1:0"]);
  expect(JSON.parse((await client.get("/rest/config/devices")).text)).toHaveLength(1);
  const processes = (await exec("/bin/ps", ["-axo", "pid=,command="])).split("\n");
  const pid = processes
    .find((line) => line.includes(`--home ${home}`))
    ?.trim()
    .split(" ")[0];
  expect(pid).toBeDefined();
  const sockets = (await exec("/usr/sbin/lsof", ["-nP", "-a", "-p", pid!, "-i"]))
    .split("\n")
    .slice(1)
    .filter(Boolean);
  expect(sockets.filter((line) => /UDP/.test(line))).toEqual([]);
  for (const line of sockets.filter((entry) => /LISTEN/.test(entry)))
    expect(line).toMatch(/127\.0\.0\.1:\d+ \(LISTEN\)/);
  for (const line of sockets.filter((entry) => /ESTABLISHED|SYN_SENT/.test(entry)))
    expect(line).toMatch(/127\.0\.0\.1:\d+->127\.0\.0\.1:\d+/);
  return pid!;
}

interface FolderStatus {
  readonly state: string;
  readonly localFiles: number;
  readonly localBytes: number;
  readonly localDeleted: number;
}

// Waits on the app's own event stream between reads, so it never sleeps on a clock.
async function waitStatus(
  client: GatewayClient,
  folder: string,
  done: (status: FolderStatus) => boolean,
) {
  let since = 0;
  for (let attempt = 0; attempt < 40; attempt++) {
    const status: FolderStatus = JSON.parse(
      (await client.get(`/rest/db/status?folder=${folder}`)).text,
    );
    if (status.state === "idle" && done(status)) return status;
    const events = JSON.parse(
      (
        await client.get(
          `/rest/events?events=StateChanged,LocalIndexUpdated&since=${since}&timeout=3`,
        )
      ).text,
    );
    since = events.at(-1)?.id ?? since;
  }
  throw new Error("The folder never reached the expected state.");
}

async function waitIdle(client: GatewayClient, folder: string) {
  let since = 0;
  for (let attempt = 0; attempt < 30; attempt++) {
    const status = JSON.parse((await client.get(`/rest/db/status?folder=${folder}`)).text);
    if (status.state === "idle") return;
    const events = JSON.parse(
      (await client.get(`/rest/events?events=StateChanged&since=${since}&timeout=5`)).text,
    );
    since = events.at(-1)?.id ?? since;
  }
  throw new Error("The folder never settled.");
}

it.skipIf(!enabled)(
  "installs, opens, edits, applies both starter mods and undoes them, all synthetic",
  async () => {
    const evidence = await runLocalWebE2e(syncthing, async ({ open, setMod, base, log }) => {
      const home = NodePath.join(await NodeFSP.realpath(base), "syncthing", "profile", "syncthing");

      let app = await open();
      let client = gatewayClient(app);
      await expectPrivateByDefault(client, home);
      log.step(
        "discovery, relays, port mapping and reporting off; only loopback sockets; no other device",
      );
      const page = await client.get("/");
      expect(page.status).toBe(200);
      expect(page.text).not.toContain("/__local-web/");
      log.step("opened the real GUI through the gateway", { status: page.status });

      const sample = NodePath.join(base, "sample-folder");
      await NodeFSP.mkdir(sample);
      const added = await client.send("POST", "/rest/config/folders", {
        id: "e2e",
        label: "E2E sample",
        path: sample,
        type: "sendreceive",
        devices: [],
      });
      expect(added.status).toBe(200);
      await waitIdle(client, "e2e");
      log.step("edited: added an empty synthetic folder with no devices; it scanned to idle");

      await app.stop();
      await setMod("sync-summary", true);
      await setMod("sync-help", true);
      app = await open();
      client = gatewayClient(app);
      const modded = await client.get("/");
      for (const id of ["sync-summary", "sync-help"])
        expect(modded.text).toContain(`/__local-web/${id}.js`);
      expect((await client.get("/__local-web/sync-summary.js")).text).toBe(summaryScript);
      expect((await client.get("/__local-web/sync-help.js")).text).toBe(helpScript);
      expect(JSON.parse((await client.get("/rest/config/folders")).text)).toHaveLength(1);
      log.step("both starter mods are served and added to the page; the edit survived the reopen");

      const summary = await runModScript(summaryScript, client);
      expect(summary.elements[0]?.textContent).toBe(
        "1 folder: 1 up to date, 0 working, 0 need attention.",
      );
      const help = await runModScript(helpScript, client);
      expect(help.copied()).toBe("");
      await help.click();
      expect(help.copied()).toBe(
        "Syncthing status for sync help:\nFolder 1: idle, 0 files to sync, 0 errors\nOther devices: 0 listed, 0 connected.\nRecent system errors: 0.",
      );
      for (const private_ of ["E2E sample", "e2e", sample, base])
        expect(help.copied()).not.toContain(private_);
      log.step(
        "summary line and help text read the real app; help copied only after its click; nothing private in it",
      );

      await app.stop();
      await setMod("sync-summary", false);
      await setMod("sync-help", false);
      if (screenshots) {
        await checkInBrowser(screenshots, open, setMod, NodePath.join(base, "syncthing", "custom"));
        log.step("in Chromium: both mods and a custom change showed, then undid to stock");
      }
      app = await open();
      client = gatewayClient(app);
      expect((await client.get("/")).text).not.toContain("/__local-web/");
      expect((await client.send("DELETE", "/rest/config/folders/e2e")).status).toBe(200);
      expect((await runModScript(summaryScript, client)).elements[0]?.textContent).toBe(
        "No folders are shared yet.",
      );
      await expectPrivateByDefault(client, home);
      log.step("undone: mods gone from the page, folder removed, defaults still private");
    });
    expect(evidence).toContain("local-web-e2e-syncthing");
  },
);

it.skipIf(!enabled)(
  "scans a real text file through edit, rename, delete and a restart, with no peers and no outside network",
  async () => {
    await runLocalWebE2e(syncthing, async ({ open, base, log }) => {
      const home = NodePath.join(await NodeFSP.realpath(base), "syncthing", "profile", "syncthing");
      const folder = NodePath.join(base, "notes-folder");
      await NodeFSP.mkdir(folder);
      await NodeFSP.writeFile(NodePath.join(folder, "a.txt"), "hello");

      let app = await open();
      let client = gatewayClient(app);
      const pid = await expectPrivateByDefault(client, home);
      log.step("opened, private by default", { pid: Number(pid) });
      const scan = async (done: (status: FolderStatus) => boolean) => {
        expect((await client.send("POST", "/rest/db/scan?folder=notes")).status).toBe(200);
        return waitStatus(client, "notes", done);
      };

      const added = await client.send("POST", "/rest/config/folders", {
        id: "notes",
        label: "Notes",
        path: folder,
        type: "sendreceive",
        devices: [],
      });
      expect(added.status).toBe(200);
      let status = await waitStatus(client, "notes", (next) => next.localFiles === 1);
      expect([status.localFiles, status.localBytes]).toEqual([1, 5]);
      log.step("added: scanned one text file", {
        files: status.localFiles,
        bytes: status.localBytes,
      });

      await NodeFSP.writeFile(NodePath.join(folder, "a.txt"), "hello world");
      status = await scan((next) => next.localBytes === 11);
      expect([status.localFiles, status.localBytes]).toEqual([1, 11]);
      log.step("edited: size change seen after a scan", { bytes: status.localBytes });

      await NodeFSP.rename(NodePath.join(folder, "a.txt"), NodePath.join(folder, "b.txt"));
      status = await scan((next) => next.localDeleted === 1);
      expect([status.localFiles, status.localBytes, status.localDeleted]).toEqual([1, 11, 1]);
      const file = async (name: string) =>
        JSON.parse((await client.get(`/rest/db/file?folder=notes&file=${name}`)).text);
      expect((await file("b.txt")).local.deleted).toBe(false);
      expect((await file("a.txt")).local.deleted).toBe(true);
      log.step("renamed: new name present, old name recorded as deleted", {
        files: status.localFiles,
        deleted: status.localDeleted,
      });

      await NodeFSP.rm(NodePath.join(folder, "b.txt"));
      status = await scan((next) => next.localFiles === 0);
      expect([status.localFiles, status.localBytes, status.localDeleted]).toEqual([0, 0, 2]);
      log.step("deleted: no files left, two deletions recorded", { deleted: status.localDeleted });

      await app.stop();
      await NodeFSP.writeFile(NodePath.join(folder, "c.txt"), "written while stopped");
      app = await open();
      client = gatewayClient(app);
      const restartedPid = await expectPrivateByDefault(client, home);
      status = await waitStatus(client, "notes", (next) => next.localFiles === 1);
      expect(status.localBytes).toBe("written while stopped".length);
      expect(restartedPid).not.toBe(pid);
      log.step("restarted: the start-up scan found the file written while stopped", {
        pid: Number(restartedPid),
        files: status.localFiles,
      });

      expect((await client.send("DELETE", "/rest/config/folders/notes")).status).toBe(200);
      expect(JSON.parse((await client.get("/rest/config/folders")).text)).toEqual([]);
      expect(await NodeFSP.readFile(NodePath.join(folder, "c.txt"), "utf8")).toBe(
        "written while stopped",
      );
      expect(JSON.parse((await client.get("/rest/config/devices")).text)).toHaveLength(1);
      await expectPrivateByDefault(client, home);
      log.step("undone: folder removed from the app, the text file left untouched, still no peers");
    });
  },
);

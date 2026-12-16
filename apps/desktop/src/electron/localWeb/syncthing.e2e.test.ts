// @effect-diagnostics nodeBuiltinImport:off -- Real launch of the pinned Syncthing release in a throwaway profile.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { gatewayClient, runLocalWebE2e, runModScript, type GatewayClient } from "./localWebE2e.ts";
import { helpScript, summaryScript, syncthing } from "./syncthing.ts";

vi.mock("../AppTab.ts", () => ({ createAppTab: (app: unknown) => app }));

// Synthetic only: set LOCAL_WEB_E2E=1 and run on a machine cleared for it. It never reads a personal
// profile, adds no device, and shares only an empty folder inside its own temporary directory.
const enabled = process.env.LOCAL_WEB_E2E === "1";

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
  { timeout: 300_000 },
  async () => {
    const evidence = await runLocalWebE2e(syncthing, async ({ open, setMod, base, log }) => {
      const home = NodePath.join(base, "syncthing", "profile", "syncthing");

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

import { expect, vi } from "vite-plus/test";
import { chromium } from "playwright";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Exercise actual archive and workbook files on the macOS runner.
import * as NodeFSP from "node:fs/promises";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Resolve the runner paths supplied to Playwright.
import * as NodePath from "node:path";
import { createLauncherPackages } from "../../desktop/src/electron/LauncherPackages.ts";

type GridCell = { value: number; formula: string | null; text: string; style: unknown };
type GridPage = typeof window & {
  gridcraft: {
    execute: (name: string, args: object) => Promise<unknown>;
  };
};

export async function proveGridCraftRelease(dir: string) {
  const output = NodePath.join(dir, "gridcraft-proof");
  const sipStatus = await NodeFSP.readFile(NodePath.join(output, "sip.txt"), "utf8");
  const id = "gridcraft";
  const origin = "https://desktop.invalid";
  const publisher = JSON.parse(
    await NodeFSP.readFile(NodePath.join(dir, "publisher.json"), "utf8"),
  );
  const maker = {
    id,
    web: { version: publisher.version, url: publisher.url, sha256: publisher.sha256 },
  };
  const upgrade = NodePath.join(dir, "update");
  let host = createLauncherPackages(upgrade, origin, [maker]);
  vi.stubGlobal("launcherPackages", {
    ensure: (appId: string, frequency: Parameters<typeof host.ensure>[1], closedVersion?: string) =>
      host.ensure(appId, frequency, undefined, closedVersion),
    status: (app: string) => host.status(app),
  });
  const library = await import("../src/components/launcher/library");
  const app = library.editors.find((entry) => entry.id === id)!;
  expect(app.web).toMatchObject({ version: "0.20.0", teamOnly: true });
  expect(publisher.version).toBe(app.web!.version);
  const browser = await chromium.launch();
  async function guest() {
    const page = await browser.newPage({ locale: "en-US" });
    await page.route("**/*", async (route) => {
      const url = route.request().url();
      if (new URL(url).hostname !== "gridcraft.artcraft.invalid") return route.abort();
      const response = await host.serve(new Request(url));
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    return page;
  }
  const migrated = await guest();
  let page = migrated;
  async function load(url: string) {
    await page.goto(url + "?control");
    await page.waitForFunction(() => typeof (window as GridPage).gridcraft?.execute === "function");
  }
  const command = <T = unknown>(name: string, args: object = {}) =>
    page.evaluate(({ name, args }) => (window as GridPage).gridcraft.execute(name, args), {
      name,
      args,
    }) as Promise<T>;
  const open = async (path: string) =>
    command("file.open", { name: "totals.xlsx", base64: await NodeFSP.readFile(path, "base64") });
  const save = async (path: string) => {
    const { base64 } = await command<{ base64: string }>("file.saveBytes", { format: "xlsx" });
    await NodeFSP.writeFile(path, Buffer.from(base64, "base64"));
  };
  const input = NodePath.join(output, "input.xlsx");
  async function roundTrip(label: string, url: string) {
    await load(url);
    await open(input);
    expect(await command<GridCell>("cell.get", { cell: "B1" })).toMatchObject({
      value: 6,
      text: "6.00",
    });
    await command("cell.set", { cell: "A1", input: "21" });
    const path = NodePath.join(output, label + ".xlsx");
    await save(path);
    await load(url);
    await open(path);
    const a = await command<GridCell>("cell.get", { cell: "A1" });
    const b = await command<GridCell>("cell.get", { cell: "B1" });
    expect(a.value).toBe(21);
    expect(b).toMatchObject({ value: 42, formula: "=A1*2", text: "42.00" });
    await page.screenshot({ path: NodePath.join(output, label + ".png") });
    const cells = [a, b].map(({ value, formula, text, style }) => ({
      value,
      formula,
      text,
      style,
    }));
    await NodeFSP.writeFile(NodePath.join(output, label + ".json"), JSON.stringify(cells, null, 2));
    return cells;
  }
  try {
    const { url } = await host.ensure(id, "weekly");
    await load(url);
    await command("file.new");
    await command("cell.set", { cell: "A1", input: "3" });
    await command("cell.set", { cell: "B1", input: "=A1*2" });
    await command("home.numberFormat", { range: "B1", code: "0.00" });
    await save(input);
    const reference = await roundTrip("publisher", url);
    await command("view.animations", { on: false });
    await page.waitForFunction(
      () => JSON.parse(localStorage.getItem("gridcraft.ui") ?? "{}").animations === false,
    );
    await page.goto("about:blank");
    const existing = await NodeFSP.readFile(input);
    const index = NodePath.join(upgrade, id, "installed.json");
    const before = await NodeFSP.readFile(index, "utf8");
    host.close();
    host = createLauncherPackages(upgrade, origin, [app]);
    const asset = NodePath.join(dir, "editors/gridcraft.zip");
    const hidden = asset + ".held";
    const requests: string[] = [];
    using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (target) => {
      requests.push(String(target));
      if (target !== app.web!.url) throw new Error("Unexpected download");
      try {
        return new Response(new Uint8Array(await NodeFSP.readFile(asset)));
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
        return new Response(null, { status: 404 });
      }
    });
    await NodeFSP.rename(asset, hidden);
    try {
      await expect(host.ensure(id, "now", undefined, publisher.version)).rejects.toThrow(
        "download failed",
      );
      expect(await NodeFSP.readFile(index, "utf8")).toBe(before);
      expect(await host.status(id)).toEqual({ canRollback: false });
      host.close();
      host = createLauncherPackages(NodePath.join(dir, "clean"), origin, [app]);
      await library.acquire(app, "get");
      expect(library.isAppInstalled(id)).toBe(false);
      expect(host.version(id)).toBeUndefined();
    } finally {
      await NodeFSP.rename(hidden, asset);
    }
    page = await guest();
    await library.acquire(app, "get");
    expect(library.activeEditor()).toBe(id);
    expect(library.isAppInstalled(id)).toBe(true);
    expect(await roundTrip("clean", url)).toEqual(reference);
    library.closeEditor(id);
    await page.close();
    page = migrated;
    host.close();
    host = createLauncherPackages(upgrade, origin, [app]);
    library.rememberNativeInstall(id, publisher.version);
    library.preferences(id, { schedule: "manual" });
    const updated = await library.applyPackageChange(app, new AbortController().signal);
    expect(updated).toMatchObject({ status: "ok", version: publisher.version, installed: true });
    expect(JSON.parse(await NodeFSP.readFile(index, "utf8")).sha256).toBe(app.web!.sha256);
    expect(await NodeFSP.readFile(input)).toEqual(existing);
    expect(await roundTrip("updated", url)).toEqual(reference);
    expect(
      await page.evaluate(() => JSON.parse(localStorage.getItem("gridcraft.ui")!).animations),
    ).toBe(false);
    expect(requests).toEqual(Array(4).fill(app.web!.url));
    await NodeFSP.writeFile(
      NodePath.join(output, "result.json"),
      JSON.stringify(
        {
          version: app.web!.version,
          sipStatus: sipStatus.trim(),
          checks: ["clean", "missing", "retry", "updated"],
          cells: reference,
        },
        null,
        2,
      ),
    );
  } finally {
    host.close();
    await browser.close();
  }
}

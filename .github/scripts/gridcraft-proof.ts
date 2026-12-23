// Staged beside library.test.ts on a clean macOS runner. Keep the installer and
// the two real web editors intact. Only the unpublished release asset is local.
import { expect, it, vi } from "vite-plus/test";
import { chromium } from "playwright";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { createLauncherPackages } from "../../../../desktop/src/electron/LauncherPackages.ts";

vi.mock("~/shortcuts/dispatcher", () => ({ dispatchMenuAction: vi.fn() }));
vi.mock("~/lib/analytics", () => ({
  trackDesktopEvent: vi.fn(),
  classifyErrorCategory: () => "unknown",
}));

it("compares the published GridCraft workbook with a clean Get and an update", async () => {
  const dir = process.env.RUNNER_TEMP!;
  const output = join(dir, "gridcraft-proof");
  await fs.mkdir(output);
  const id = "gridcraft";
  const origin = "https://desktop.invalid";
  const publisher = JSON.parse(await fs.readFile(join(dir, "publisher.json"), "utf8"));
  const maker = {
    id,
    web: { version: publisher.version, url: publisher.url, sha256: publisher.sha256 },
  };
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  const upgrade = join(dir, "update");
  let host = createLauncherPackages(upgrade, origin, [maker]);
  vi.stubGlobal("launcherPackages", {
    ensure: (...args: Parameters<typeof host.ensure>) => host.ensure(...args),
    status: (app: string) => host.status(app),
  });
  const library = await import("./library");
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
    await page.waitForFunction(() => !!window.gridcraft?.execute);
  }
  const command = (name: string, args = {}) =>
    page.evaluate(([name, args]) => window.gridcraft.execute(name, args), [name, args] as const);
  const open = async (path: string) =>
    command("file.open", { name: "totals.xlsx", base64: await fs.readFile(path, "base64") });
  const save = async (path: string) => {
    const { base64 } = await command("file.saveBytes", { format: "xlsx" });
    await fs.writeFile(path, Buffer.from(base64, "base64"));
  };
  const input = join(output, "input.xlsx");
  async function roundTrip(label: string, url: string) {
    await load(url);
    await open(input);
    expect(await command("cell.get", { cell: "B1" })).toMatchObject({ value: 6, text: "6.00" });
    await command("cell.set", { cell: "A1", input: "21" });
    const path = join(output, label + ".xlsx");
    await save(path);
    await load(url);
    await open(path);
    const a = await command("cell.get", { cell: "A1" });
    const b = await command("cell.get", { cell: "B1" });
    expect(a.value).toBe(21);
    expect(b).toMatchObject({ value: 42, formula: "=A1*2", text: "42.00" });
    await page.screenshot({ path: join(output, label + ".png") });
    const cells = [a, b].map(({ value, formula, text, style }) => ({
      value,
      formula,
      text,
      style,
    }));
    await fs.writeFile(join(output, label + ".json"), JSON.stringify(cells, null, 2));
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
    const existing = await fs.readFile(input);
    const index = join(upgrade, id, "installed.json");
    const before = await fs.readFile(index, "utf8");
    host.close();
    host = createLauncherPackages(upgrade, origin, [app]);
    const asset = join(dir, "editors/gridcraft.zip");
    const hidden = asset + ".held";
    const requests: string[] = [];
    using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (target) => {
      requests.push(String(target));
      if (target !== app.web!.url) throw new Error("Unexpected download");
      try {
        return new Response(await fs.readFile(asset));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return new Response(null, { status: 404 });
      }
    });
    await fs.rename(asset, hidden);
    try {
      await expect(host.ensure(id, "now", undefined, publisher.version)).rejects.toThrow(
        "download failed",
      );
      expect(await fs.readFile(index, "utf8")).toBe(before);
      expect(await host.status(id)).toEqual({ canRollback: false });
      host.close();
      host = createLauncherPackages(join(dir, "clean"), origin, [app]);
      await library.acquire(app, "get");
      expect(library.isAppInstalled(id)).toBe(false);
      expect(host.version(id)).toBeUndefined();
    } finally {
      await fs.rename(hidden, asset);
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
    const updated = await host.ensure(id, "now", undefined, publisher.version);
    expect(updated.url).toBe(url);
    expect(JSON.parse(await fs.readFile(index, "utf8")).sha256).toBe(app.web!.sha256);
    expect(await fs.readFile(input)).toEqual(existing);
    expect(await roundTrip("updated", updated.url)).toEqual(reference);
    expect(
      await page.evaluate(() => JSON.parse(localStorage.getItem("gridcraft.ui")!).animations),
    ).toBe(false);
    expect(requests).toEqual(Array(4).fill(app.web!.url));
    console.log("GridCraft 0.20.0 passed fresh Get, 404, retry, update and XLSX parity", reference);
  } finally {
    host.close();
    await browser.close();
    vi.unstubAllGlobals();
  }
});

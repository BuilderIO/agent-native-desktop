// oxlint-disable effecttsgo/node-builtin-import -- Exercise real zip streams and atomic file replacement in a temporary cache.
import { localModWorkActive } from "./LocalModActivity.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { packTar } from "modern-tar";
import { expect, it, vi } from "vite-plus/test";
import { presentonRequestGate, PRESENTON_FRAME_HEADER } from "./PosthogRequestGate.ts";
import { editorKeysScript } from "./EditorKeysGuest.ts";
import { downloadErrors } from "@agent-native/shell/storeDownload";
import { createLauncherPackages } from "./LauncherPackages.ts";

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
}));

function zip(files: Record<string, string>) {
  const records: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const name = Buffer.from(path);
    const data = Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(NodeZlib.crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    records.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...records, ...directory, end]);
}

function pin(data: Buffer, version: string) {
  return {
    version,
    url: `https://example.org/${version}.zip`,
    sha256: NodeCrypto.createHash("sha256").update(data).digest("hex"),
  };
}

const origin = "t3code-dev://app";
const day = 86_400_000;
const tempCache = () => NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "launcher-test-"));

it.each(["notecraft", "pdfcraft"])(
  "finishes an interrupted %s package switch on cold open after the saved build advanced",
  async (id) => {
    await using cache = await tempCache();
    const old = zip({ "index.html": "old package" });
    const next = zip({ "index.html": "new package" });
    const previous = pin(old, "0.0.34");
    const web = pin(next, "0.0.42");
    const directory = NodePath.join(cache.path, id);
    await NodeFSP.mkdir(directory);
    await NodeFSP.writeFile(NodePath.join(directory, previous.sha256 + ".zip"), old);
    await NodeFSP.writeFile(NodePath.join(directory, web.sha256 + ".zip"), next);
    const index = NodePath.join(directory, "installed.json");
    const now = 10 * day;
    await NodeFSP.writeFile(index, JSON.stringify({ ...previous, checkedAt: now }));
    let sourceVersion = previous.version;
    const start = () =>
      createLauncherPackages(cache.path, origin, [{ id, web }], () => now, {
        inspectStatus: () => ({ sourceVersion }),
      });
    const first = start();
    try {
      expect((await first.ensure(id, "open")).version).toBe(previous.version);
      sourceVersion = web.version;
      expect((await first.ensure(id, "open")).version).toBe(previous.version);
    } finally {
      first.close();
    }
    const reopened = start();
    try {
      const { url, version } = await reopened.ensure(id, "open");
      expect(version).toBe(web.version);
      expect(await (await reopened.serve(new Request(url))).text()).toContain("new package");
      expect(JSON.parse(await NodeFSP.readFile(index, "utf8"))).toMatchObject({
        version: web.version,
        previous: { version: previous.version, sha256: previous.sha256 },
      });
    } finally {
      reopened.close();
    }
  },
);

it("verifies and reopens a publisher tar.gz under the same origin as the previous ZIP", async () => {
  await using cache = await tempCache();
  const old = zip({ "index.html": "previous" });
  const data = NodeZlib.gzipSync(
    await packTar([
      { header: { name: "web/index.html", size: 5 }, body: "hello" },
      { header: { name: "web/app.js", size: 4 }, body: "next" },
    ]),
  );
  const app = { id: "mailcraft", web: pin(old, "0.17.1") };
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(old))
    .mockResolvedValueOnce(new Response(old))
    .mockResolvedValueOnce(new Response(data));
  const packages = createLauncherPackages(cache.path, origin, [app]);
  let url: string;
  try {
    url = (await packages.ensure(app.id, "now")).url;
    app.web = { ...pin(data, "0.19.0"), url: "https://example.org/web.tar.gz" };
    await expect(packages.ensure(app.id, "now")).rejects.toThrow(/SHA-256/);
    expect((await packages.ensure(app.id, "now")).url).toBe(url);
  } finally {
    packages.close();
  }
  const reopened = createLauncherPackages(cache.path, origin, [app]);
  try {
    expect((await reopened.ensure(app.id, "manual")).url).toBe(url);
    expect(await (await reopened.serve(new Request(url + "app.js"))).text()).toBe("next");
    expect(download).toHaveBeenCalledTimes(3);
  } finally {
    reopened.close();
  }
});

it("reclaims interrupted downloads before retry while leaving live transfers and other files alone", async () => {
  await using cache = await tempCache();
  const data = zip({ "index.html": "ready" });
  const app = { id: "editor", web: pin(data, "1") };
  const directory = NodePath.join(cache.path, app.id);
  await NodeFSP.mkdir(directory);
  const name = (pid: number) => `download-${pid}-${NodeCrypto.randomUUID()}.tmp`;
  const abandoned = name(2147483647);
  const prior = zip({ "index.html": "previous catalog" });
  const orphan = pin(prior, "0").sha256 + ".zip";
  await NodeFSP.writeFile(NodePath.join(directory, orphan), prior);
  const keep = [name(process.pid), "draft.tmp", "download-123-notes.tmp", "draft.zip"];
  for (const file of [abandoned, ...keep]) {
    await NodeFSP.writeFile(NodePath.join(directory, file), file);
  }
  const packages = createLauncherPackages(cache.path, origin, [app]);
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new Error("offline"))
    .mockImplementationOnce(async () => {
      // A different process publishes an archive during this download.
      const concurrent = pin(zip({ "index.html": "other" }), "2").sha256 + ".zip";
      await NodeFSP.writeFile(NodePath.join(directory, concurrent), concurrent);
      keep.push(concurrent);
      return new Response(data);
    });
  try {
    const open = () => packages.ensure(app.id, "daily");
    await Promise.all([
      expect(open()).rejects.toThrow("offline"),
      expect(open()).rejects.toThrow("offline"),
      expect(
        packages.ensure(app.id, "daily", {
          signal: AbortSignal.abort(),
          expectedVersion: null,
          onProgress: () => {},
        }),
      ).rejects.toMatchObject({ name: "AbortError" }),
    ]);
    expect(download).toHaveBeenCalledTimes(1);
    expect((await NodeFSP.readdir(directory)).sort()).toEqual([...keep, orphan].sort());
    const { url } = await open();
    expect(await NodeFSP.readdir(directory)).not.toContain(orphan);
    expect(await (await packages.serve(new Request(url))).text()).toBe("ready");
    expect(download).toHaveBeenCalledTimes(2);
    for (const file of keep) {
      expect(await NodeFSP.readFile(NodePath.join(directory, file), "utf8")).toBe(file);
    }
  } finally {
    packages.close();
  }
});

it("retries a blocked install without exposing the local path or replacing the file", async () => {
  await using cache = await tempCache();
  const data = zip({ "index.html": "installed" });
  const app = { id: "editor", web: pin(data, "1") };
  const blocked = NodePath.join(cache.path, app.id);
  await NodeFSP.writeFile(blocked, "keep me");
  const packages = createLauncherPackages(cache.path, origin, [app]);
  using download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(data));
  try {
    for (const frequency of ["weekly", "now"] as const) {
      await expect(packages.ensure(app.id, frequency)).rejects.toThrow(
        /^A file named "editor" blocks installation\. Move it out of launcher-packages and try again\.$/,
      );
    }
    expect(download).not.toHaveBeenCalled();
    expect(await NodeFSP.readFile(blocked, "utf8")).toBe("keep me");
    await NodeFSP.rename(blocked, blocked + ".saved");
    const { url } = await packages.ensure(app.id, "now");
    expect(await (await packages.serve(new Request(url))).text()).toBe("installed");
    expect(download).toHaveBeenCalledTimes(1);
  } finally {
    packages.close();
  }
});

it.each([
  ["ENOSPC", "Free up disk space and try again."],
  ["EACCES", "Check write permissions for the app folder and try again."],
])("explains %s during installation", async (code, message) => {
  await using cache = await tempCache();
  const app = { id: "editor", web: pin(zip({ "index.html": "first" }), "1") };
  const packages = createLauncherPackages(cache.path, origin, [app]);
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(
      Object.assign(new Error(code + " " + cache.path), { code, path: cache.path }),
    );
  try {
    await expect(packages.ensure(app.id, "weekly")).rejects.toMatchObject({ message });
    expect(download).toHaveBeenCalledTimes(1);
  } finally {
    packages.close();
  }
});

it("serializes installs, respects update cadence across restarts and keeps a verified copy on failure", async () => {
  await using cache = await tempCache();
  const first = zip({ "editor-v1/index.html": "first", "editor-v1/editor.wasm": "binary" });
  const second = zip({ "index.html": "second", "docs/index.html": "docs" });
  const app = { id: "editor", web: pin(first, "1") };
  let now = day;
  const packages = createLauncherPackages(cache.path, origin, [app], () => now);
  using download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(first));
  try {
    const open = () => packages.ensure(app.id, "weekly");
    const [installed, concurrent] = await Promise.all([open(), open()]);
    expect(concurrent).toEqual(installed);
    expect(download).toHaveBeenCalledTimes(1);
    const { url } = installed;
    const read = async () => (await packages.serve(new Request(url))).text();
    expect(await read()).toBe("first");
    const wasm = await packages.serve(new Request(url + "editor.wasm"));
    expect(wasm.headers.get("Content-Type")).toBe("application/wasm");
    expect(await wasm.text()).toBe("binary");
    packages.close();

    app.web = pin(second, "2");
    now += day;
    expect(await open()).toEqual(installed);
    expect(download).toHaveBeenCalledTimes(1);
    download.mockRejectedValueOnce(new Error("offline"));
    expect(await packages.ensure(app.id, "daily")).toEqual(installed);
    now += 6 * day;
    expect(await packages.ensure(app.id, "manual")).toEqual(installed);
    download.mockResolvedValueOnce(new Response(first));
    await expect(packages.ensure(app.id, "now")).rejects.toThrow("SHA-256");
    packages.close();
    expect(await packages.ensure(app.id, "manual")).toEqual(installed);
    expect(await read()).toBe("first");
    download.mockResolvedValueOnce(new Response(second));
    expect(await open()).toEqual(installed);
    expect(await packages.ensure(app.id, "now")).toEqual({ url, version: "2", checkedAt: now });
    expect(await read()).toBe("second");
    await packages.remove(app.id);
    expect((await packages.serve(new Request(url))).status).toBe(404);
    expect(await NodeFSP.readdir(cache.path)).toEqual([]);
  } finally {
    packages.close();
  }
});

it("opens the cached edition while a new pin downloads and keeps its assets until reopen", async () => {
  await using cache = await tempCache();
  const first = zip({ "index.html": "first", "editor.wasm": "original" });
  const second = zip({ "index.html": "second", "editor.wasm": "updated" });
  const app = { id: "editor", web: pin(first, "1") };
  let now = day;
  const packages = createLauncherPackages(cache.path, origin, [app], () => now);
  const blocked = Promise.withResolvers<Response>();
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected download"))
    .mockResolvedValueOnce(new Response(first))
    .mockReturnValueOnce(blocked.promise);
  try {
    const installed = await packages.ensure(app.id, "weekly");
    const readAsset = async () =>
      (await packages.serve(new Request(installed.url + "editor.wasm"))).text();
    app.web = pin(second, "2");
    now += 8 * day;
    expect(localModWorkActive()).toBe(false);
    expect(await packages.ensure(app.id, "weekly")).toEqual(installed);
    expect(localModWorkActive()).toBe(true);
    expect(await packages.ensure(app.id, "daily")).toEqual(installed);
    expect(await readAsset()).toBe("original");
    expect(packages.version(app.id)).toEqual("1");
    expect(await packages.ensure(app.id, "manual")).toEqual(installed);
    const activation = packages.ensure(app.id, "now");
    expect(localModWorkActive()).toBe(true);
    expect(await readAsset()).toBe("original");
    blocked.resolve(new Response(second));
    expect(await activation).toEqual({ ...installed, version: "2", checkedAt: now });
    expect(localModWorkActive()).toBe(false);
    packages.close();
    expect(await packages.ensure(app.id, "weekly")).toEqual({
      ...installed,
      version: "2",
      checkedAt: now,
    });
    expect(await readAsset()).toBe("updated");
    expect(download).toHaveBeenCalledTimes(2);
  } finally {
    blocked.resolve(new Response(second));
    packages.close();
  }
});

it("promotes a scheduled same-version download only after the last window closes", async () => {
  await using cache = await tempCache();
  const original = zip({ "index.html": "original" });
  const rebuilt = zip({ "index.html": "rebuilt" });
  const app = { id: "editor", web: pin(original, "2") };
  let now = day;
  let open = true;
  const onBeforeUpgrade = vi.fn();
  const packages = createLauncherPackages(cache.path, origin, [app], () => now, {
    isOpen: () => open,
    onBeforeUpgrade,
  });
  const staged = Promise.withResolvers<Response>();
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(original))
    .mockReturnValueOnce(staged.promise);
  try {
    await packages.ensure(app.id, "manual");
    now += 2 * day;
    app.web = pin(rebuilt, "2");
    const { url } = await packages.ensure(app.id, "open");
    expect(await (await packages.serve(new Request(url))).text()).toContain("original");
    const close = () => packages.ensure(app.id, "daily", undefined, "2");
    const first = close();
    staged.resolve(new Response(rebuilt));
    await expect(first).rejects.toThrow("still in use");
    expect(onBeforeUpgrade).not.toHaveBeenCalled();
    expect(await (await packages.serve(new Request(url))).text()).toContain("original");
    open = false;
    await close();
    expect(await (await packages.serve(new Request(url))).text()).toContain("rebuilt");
    expect(download).toHaveBeenCalledTimes(2);
    expect(onBeforeUpgrade).toHaveBeenCalledOnce();
  } finally {
    packages.close();
  }
});

it("moves an installed app to a new build of the same version at the next start, never while it is open", async () => {
  await using cache = await tempCache();
  const earlier = zip({ "index.html": "earlier" });
  const original = zip({ "index.html": "original" });
  const rebuilt = zip({ "index.html": "rebuilt" });
  const older = pin(earlier, "1");
  const installed = pin(original, "2");
  const build = { ...pin(rebuilt, "2"), url: "https://example.org/rebuilt.zip" };
  const directory = NodePath.join(cache.path, "editor");
  const index = NodePath.join(directory, "installed.json");
  await NodeFSP.mkdir(directory);
  await NodeFSP.writeFile(NodePath.join(directory, older.sha256 + ".zip"), earlier);
  await NodeFSP.writeFile(NodePath.join(directory, installed.sha256 + ".zip"), original);
  const receipt = JSON.stringify({ ...installed, checkedAt: day, previous: older });
  await NodeFSP.writeFile(index, receipt);
  const onBeforeUpgrade = vi.fn(async () => {
    throw new Error("A new build must not touch mods.");
  });
  const app = { id: "editor", web: build };
  const start = () =>
    createLauncherPackages(cache.path, origin, [app], () => 2 * day, { onBeforeUpgrade });
  using download = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  const settled = () => vi.waitFor(() => expect(localModWorkActive()).toBe(false));
  const page = async (packages: ReturnType<typeof start>, frequency: "open" | "manual") => {
    const { url } = await packages.ensure(app.id, frequency);
    return (await packages.serve(new Request(url))).text();
  };

  const first = start();
  try {
    expect(await page(first, "manual")).toContain("original");
    expect(download).not.toHaveBeenCalled();
    // Offline, then a damaged download: the working build and its receipt stay.
    expect(await page(first, "open")).toContain("original");
    await settled();
    download.mockResolvedValueOnce(new Response(original));
    expect(await page(first, "open")).toContain("original");
    await settled();
    expect(await NodeFSP.readFile(index, "utf8")).toBe(receipt);
    download.mockResolvedValueOnce(new Response(rebuilt));
    expect(await page(first, "open")).toContain("original");
    await settled();
    expect(await page(first, "open")).toContain("original");
    expect(download).toHaveBeenCalledTimes(3);
  } finally {
    first.close();
  }

  const optedOut = start();
  try {
    expect(await page(optedOut, "manual")).toContain("original");
  } finally {
    optedOut.close();
  }

  const second = start();
  try {
    expect(await page(second, "open")).toContain("rebuilt");
    expect(await second.status(app.id)).toMatchObject({ version: "2", previousVersion: "1" });
    expect(onBeforeUpgrade).not.toHaveBeenCalled();
    // A newer version still waits for its own update.
    app.web = pin(zip({ "index.html": "next version" }), "3");
    expect(await page(second, "open")).toContain("rebuilt");
    expect(download).toHaveBeenCalledTimes(3);
  } finally {
    second.close();
  }
});

it("keeps the earlier version available to restore when Check now applies a new build of the current version", async () => {
  await using cache = await tempCache();
  const v1 = zip({ "index.html": "version-1" });
  const v2a = zip({ "index.html": "version-2-a" });
  const v2b = zip({ "index.html": "version-2-b" });
  const app = { id: "editor", web: { ...pin(v1, "1.0.0"), url: "https://example.org/v1.zip" } };
  const onBeforeUpgrade = vi.fn(async () => {});
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(v1))
    .mockResolvedValueOnce(new Response(v2a))
    .mockResolvedValueOnce(new Response(v2b));

  const first = createLauncherPackages(cache.path, origin, [app], () => day, {
    desktopVersion: "0.2.2125",
    onBeforeUpgrade,
  });
  try {
    await first.ensure(app.id, "weekly");
    app.web = { ...pin(v2a, "2.0.0"), url: "https://example.org/v2a.zip" };
    await first.ensure(app.id, "now");
    expect(await first.status(app.id)).toMatchObject({
      version: "2.0.0",
      previousVersion: "1.0.0",
      canRollback: true,
    });
    expect(onBeforeUpgrade).toHaveBeenCalledTimes(1);
  } finally {
    first.close();
  }

  app.web = { ...pin(v2b, "2.0.0"), url: "https://example.org/v2b.zip" };
  const second = createLauncherPackages(cache.path, origin, [app], () => 2 * day, {
    desktopVersion: "0.2.2126",
    onBeforeUpgrade,
  });
  try {
    const { url } = await second.ensure(app.id, "now");
    expect(await (await second.serve(new Request(url))).text()).toContain("version-2-b");
    expect(onBeforeUpgrade).toHaveBeenCalledTimes(2);
    expect(onBeforeUpgrade).toHaveBeenLastCalledWith({
      id: app.id,
      automatic: false,
      from: { version: "2.0.0", sha256: pin(v2a, "2.0.0").sha256 },
      to: { version: "2.0.0", sha256: pin(v2b, "2.0.0").sha256 },
    });
    expect(await second.status(app.id)).toMatchObject({
      version: "2.0.0",
      previousVersion: "1.0.0",
      canRollback: true,
    });
    const restored = await second.rollback(app.id);
    expect(restored.version).toBe("1.0.0");
    expect(await (await second.serve(new Request(restored.url))).text()).toContain("version-1");
    expect(download).toHaveBeenCalledTimes(3);
  } finally {
    second.close();
  }
});

it("replaces a same-version build only from a newer Desktop, never bouncing between releases", async () => {
  await using cache = await tempCache();
  const oldBuild = zip({ "index.html": "old-build" });
  const newBuild = zip({ "index.html": "new-build" });
  const oldPin = { ...pin(oldBuild, "0.26.0"), url: "https://example.org/old.zip" };
  const newPin = { ...pin(newBuild, "0.26.0"), url: "https://example.org/new.zip" };
  const directory = NodePath.join(cache.path, "effectcraft");
  await NodeFSP.mkdir(directory);
  await NodeFSP.writeFile(NodePath.join(directory, oldPin.sha256 + ".zip"), oldBuild);
  // Older install written before desktopVersion existed.
  await NodeFSP.writeFile(
    NodePath.join(directory, "installed.json"),
    JSON.stringify({ version: oldPin.version, sha256: oldPin.sha256, checkedAt: day }),
  );
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(newBuild));
  const settled = () => vi.waitFor(() => expect(localModWorkActive()).toBe(false));
  const run = (desktopVersion: string, web: typeof newPin, time = 2 * day) =>
    createLauncherPackages(cache.path, origin, [{ id: "effectcraft", web }], () => time, {
      desktopVersion,
    });

  // Newer Desktop replaces the unversioned install once (stages in background, promotes on next start).
  const newer1 = run("0.2.2126", newPin);
  try {
    const { url } = await newer1.ensure("effectcraft", "open");
    expect(await (await newer1.serve(new Request(url))).text()).toContain("old-build");
    await settled();
  } finally {
    newer1.close();
  }
  const newer2 = run("0.2.2126", newPin);
  try {
    const { url } = await newer2.ensure("effectcraft", "open");
    expect(await (await newer2.serve(new Request(url))).text()).toContain("new-build");
  } finally {
    newer2.close();
  }

  // Older Desktop must not overwrite it on open, weekly, or Check now.
  const older = run("0.2.2125", oldPin, 10 * day);
  try {
    for (const freq of ["open", "weekly", "now"] as const) {
      const { url } = await older.ensure("effectcraft", freq);
      expect(await (await older.serve(new Request(url))).text()).toContain("new-build");
    }
  } finally {
    older.close();
  }

  // Newer Desktop again: already on the new build, still one download total.
  const newer3 = run("0.2.2126", newPin, 11 * day);
  try {
    const { url } = await newer3.ensure("effectcraft", "open");
    expect(await (await newer3.serve(new Request(url))).text()).toContain("new-build");
  } finally {
    newer3.close();
  }
  expect(download).toHaveBeenCalledTimes(1);
});

it("keeps a restored app off rebuilt packages of the version the person left until Check now or a newer version", async () => {
  await using cache = await tempCache();
  const v1 = zip({ "index.html": "version-1" });
  const v2a = zip({ "index.html": "version-2-a" });
  const v2b = zip({ "index.html": "version-2-b" });
  const v3 = zip({ "index.html": "version-3" });
  const app = { id: "editor", web: { ...pin(v1, "1.0.0"), url: "https://example.org/v1.zip" } };
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(v1))
    .mockResolvedValueOnce(new Response(v2a))
    .mockResolvedValueOnce(new Response(v2b))
    .mockResolvedValueOnce(new Response(v3));

  const first = createLauncherPackages(cache.path, origin, [app], () => day, {
    desktopVersion: "0.2.2125",
  });
  try {
    await first.ensure(app.id, "weekly");
    app.web = { ...pin(v2a, "2.0.0"), url: "https://example.org/v2a.zip" };
    await first.ensure(app.id, "now");
    await first.rollback(app.id);
    expect(await first.status(app.id)).toMatchObject({
      version: "1.0.0",
      skippedSha256: pin(v2a, "2.0.0").sha256,
      skippedVersion: "2.0.0",
    });
  } finally {
    first.close();
  }

  // A rebuilt v2 (same version, new sha256) must still be skipped by automatic checks.
  app.web = { ...pin(v2b, "2.0.0"), url: "https://example.org/v2b.zip" };
  const auto = createLauncherPackages(cache.path, origin, [app], () => 10 * day, {
    desktopVersion: "0.2.2126",
  });
  try {
    for (const freq of ["open", "daily", "weekly"] as const) {
      const { url, version } = await auto.ensure(app.id, freq);
      expect(version).toBe("1.0.0");
      expect(await (await auto.serve(new Request(url))).text()).toContain("version-1");
    }
    expect(download).toHaveBeenCalledTimes(2);

    // Check now installs the rebuilt v2 when asked directly.
    const { url, version } = await auto.ensure(app.id, "now");
    expect(version).toBe("2.0.0");
    expect(await (await auto.serve(new Request(url))).text()).toContain("version-2-b");
    expect(download).toHaveBeenCalledTimes(3);

    // Restore again, then a genuinely newer version v3 is picked up automatically.
    await auto.rollback(app.id);
  } finally {
    auto.close();
  }

  app.web = { ...pin(v3, "3.0.0"), url: "https://example.org/v3.zip" };
  const next = createLauncherPackages(cache.path, origin, [app], () => 20 * day, {
    desktopVersion: "0.2.2127",
  });
  const settled = () => vi.waitFor(() => expect(localModWorkActive()).toBe(false));
  try {
    await next.ensure(app.id, "daily");
    await settled();
    expect(download).toHaveBeenCalledTimes(4);
  } finally {
    next.close();
  }
});

it("records the highest Desktop version that verified an identical archive, even on open, and opens if the write fails", async () => {
  await using cache = await tempCache();
  const buildA = zip({ "index.html": "build-A" });
  const buildB = zip({ "index.html": "build-B" });
  const pinA = { ...pin(buildA, "0.26.0"), url: "https://example.org/a.zip" };
  const pinB = { ...pin(buildB, "0.26.0"), url: "https://example.org/b.zip" };
  const index = NodePath.join(cache.path, "effectcraft", "installed.json");
  using download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(buildA));
  const run = (desktopVersion: string, web: typeof pinA, time = day) =>
    createLauncherPackages(cache.path, origin, [{ id: "effectcraft", web }], () => time, {
      desktopVersion,
    });

  // Install A on 0.2.2099.
  const p2099 = run("0.2.2099", pinA, day);
  try {
    await p2099.ensure("effectcraft", "weekly");
    expect(JSON.parse(await NodeFSP.readFile(index, "utf8")).desktopVersion).toBe("0.2.2099");
  } finally {
    p2099.close();
  }

  // Opening the identical archive A on 0.2.10000 raises desktopVersion; a second open does not rewrite.
  const p10000 = run("0.2.10000", pinA, 2 * day);
  try {
    const { url } = await p10000.ensure("effectcraft", "open");
    expect(await (await p10000.serve(new Request(url))).text()).toContain("build-A");
    expect(JSON.parse(await NodeFSP.readFile(index, "utf8")).desktopVersion).toBe("0.2.10000");

    const writeSpy = vi.spyOn(NodeFSP, "writeFile");
    try {
      await p10000.ensure("effectcraft", "open");
      expect(writeSpy).not.toHaveBeenCalled();
    } finally {
      writeSpy.mockRestore();
    }
  } finally {
    p10000.close();
  }

  // Opening with B on older 0.2.2111 must not replace A.
  const p2111 = run("0.2.2111", pinB, 10 * day);
  try {
    for (const freq of ["open", "daily", "now"] as const) {
      const { url } = await p2111.ensure("effectcraft", freq);
      expect(await (await p2111.serve(new Request(url))).text()).toContain("build-A");
    }
  } finally {
    p2111.close();
  }

  // Check now with identical A on 0.2.20000 also raises desktopVersion, and a failed open write still opens.
  const p15000 = run("0.2.15000", pinA, 11 * day);
  try {
    using failWrite = vi.spyOn(NodeFSP, "writeFile").mockRejectedValueOnce(new Error("read-only"));
    const { url } = await p15000.ensure("effectcraft", "open");
    expect(failWrite).toHaveBeenCalledTimes(1);
    expect(await (await p15000.serve(new Request(url))).text()).toContain("build-A");
    expect(JSON.parse(await NodeFSP.readFile(index, "utf8")).desktopVersion).toBe("0.2.10000");
  } finally {
    p15000.close();
  }
  const p20000 = run("0.2.20000", pinA, 12 * day);
  try {
    await p20000.ensure("effectcraft", "now");
    expect(JSON.parse(await NodeFSP.readFile(index, "utf8")).desktopVersion).toBe("0.2.20000");
  } finally {
    p20000.close();
  }
  expect(download).toHaveBeenCalledTimes(1);
});

it("cancels a pending download on removal without recreating package files", async () => {
  await using cache = await tempCache();
  const first = zip({ "index.html": "first" });
  const app = { id: "editor", web: pin(first, "1") };
  let now = day;
  const packages = createLauncherPackages(cache.path, origin, [app], () => now);
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(first))
    .mockImplementationOnce(
      (_, options) =>
        new Promise((_, reject) =>
          options!.signal!.addEventListener("abort", () => reject(new Error("cancelled"))),
        ),
    );
  try {
    const installed = await packages.ensure(app.id, "daily");
    app.web = pin(zip({ "index.html": "second" }), "2");
    now += day;
    expect(await packages.ensure(app.id, "daily")).toEqual(installed);
    await packages.remove(app.id);
    expect(download.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    expect(packages.version(app.id)).toBeUndefined();
    expect(await NodeFSP.readdir(cache.path)).toEqual([]);
  } finally {
    packages.close();
  }
});

it("recovers verified bytes offline after an interrupted index write and checks again after a clock correction", async () => {
  await using cache = await tempCache();
  const first = zip({ "index.html": "editor" });
  const app = { id: "editor", web: pin(first, "1") };
  let now = day * 20;
  const packages = createLauncherPackages(cache.path, origin, [app], () => now);
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("offline"))
    .mockResolvedValueOnce(new Response(first));
  const dir = NodePath.join(cache.path, app.id);
  const metadata = NodePath.join(dir, "installed.json");
  try {
    const installed = await packages.ensure(app.id, "daily");
    packages.close();
    now -= 10 * day;
    expect(await packages.ensure(app.id, "manual")).toEqual(installed);
    expect(await packages.ensure(app.id, "weekly")).toEqual({ ...installed, checkedAt: now });
    packages.close();
    await NodeFSP.writeFile(metadata, "incomplete");
    const interrupted = `download-2147483647-${NodeCrypto.randomUUID()}.tmp`;
    const stale = zip({ "index.html": "old pin" });
    const orphan = pin(stale, "0").sha256 + ".zip";
    await NodeFSP.writeFile(NodePath.join(dir, orphan), stale);
    await NodeFSP.writeFile(NodePath.join(dir, interrupted), "partial index");
    expect(await packages.ensure(app.id, "daily")).toEqual({ ...installed, checkedAt: now });
    expect((await NodeFSP.readdir(dir)).sort()).toEqual([
      app.web.sha256 + ".zip",
      "installed.json",
    ]);
    expect(JSON.parse(await NodeFSP.readFile(metadata, "utf8")).sha256).toBe(app.web.sha256);
    await NodeFSP.rm(metadata);
    await NodeFSP.mkdir(metadata);
    now += day;
    expect(await packages.ensure(app.id, "daily")).toEqual({ ...installed, checkedAt: now - day });
    await expect(packages.ensure(app.id, "now")).rejects.toThrow("Check for conflicting files");
    expect(await (await packages.serve(new Request(installed.url))).text()).toBe("editor");
    expect(await NodeFSP.readdir(dir)).toHaveLength(2);
    expect(download).toHaveBeenCalledTimes(1);
  } finally {
    packages.close();
  }
});

it("binds the custom style adapter to the installed root and forgets it on removal", async () => {
  await using cache = await tempCache();
  const archive = zip({
    "index.html": "<body>Art</body>",
    "nested/index.html": "<body>nested</body>",
  });
  const packages = createLauncherPackages(cache.path, origin, [
    { id: "editor", web: pin(archive, "1") },
  ]);
  using download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(archive));
  try {
    expect(packages.version("editor")).toBeUndefined();
    const { url } = await packages.ensure("editor", "manual");
    expect(download).toHaveBeenCalledOnce();
    expect(packages.version("editor")).toBe("1");
    expect(await (await packages.serve(new Request(url))).text()).toContain("<script>");
    expect(await (await packages.serve(new Request(url + "nested/index.html"))).text()).toBe(
      "<body>nested</body>",
    );
    await packages.remove("editor");
    expect(packages.version("editor")).toBeUndefined();
  } finally {
    packages.close();
  }
});

it("allows a fresh Get after the package body times out without publishing a partial install", async () => {
  await using cache = await tempCache();
  const id = "excalidraw";
  const release = zip({ "index.html": "complete" });
  const web = {
    ...pin(release, "1"),
    teamOnly: true as const,
    url: "https://github.com/BuilderIO/agent-native-desktop-releases/releases/download/v0.2.111/excalidraw.zip",
  };
  const packages = createLauncherPackages(cache.path, origin, [{ id, web }]);
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout;
  using clock = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) =>
      ms === 120_000 && !deadline.signal.aborted ? deadline.signal : timeout(ms),
    );
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              deadline.abort(new DOMException("Deadline expired", "TimeoutError"));
              controller.error(new DOMException("Aborted", "AbortError"));
            },
          }),
        ),
    )
    .mockResolvedValueOnce(new Response(new Uint8Array(release)));
  try {
    await expect(packages.ensure(id, "manual")).rejects.toThrow(downloadErrors.timeout);
    expect(clock).toHaveBeenCalledWith(120_000);
    expect(download).toHaveBeenCalledOnce();
    expect(await NodeFSP.readdir(NodePath.join(cache.path, id))).not.toContain("installed.json");
    const { url } = await packages.ensure(id, "manual");
    expect(await (await packages.serve(new Request(url))).text()).toContain("complete");
    expect(download).toHaveBeenCalledTimes(2);
  } finally {
    packages.close();
  }
});

it("requires the team digest even for same-version installs and interrupted rollbacks", async () => {
  await using cache = await tempCache();
  const id = "gridcraft";
  const directory = NodePath.join(cache.path, id);
  const index = NodePath.join(directory, "installed.json");
  const publisher = zip({ "index.html": "publisher" });
  const release = zip({ "index.html": "team build" });
  const old = pin(publisher, "0.20.0");
  const team = {
    ...pin(release, old.version),
    teamOnly: true as const,
    url: "https://github.com/BuilderIO/agent-native-desktop-releases/releases/download/v0.2.111/gridcraft.zip",
  };
  const previous = pin(zip({ "index.html": "earlier" }), "0.19.0");
  await NodeFSP.mkdir(directory);
  const working = NodePath.join(directory, old.sha256 + ".zip");
  await NodeFSP.writeFile(working, publisher);
  const receipt = JSON.stringify({ ...old, checkedAt: 123 });
  await NodeFSP.writeFile(index, receipt);
  using download = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  const missing = createLauncherPackages(cache.path, origin, [
    { id, web: { ...old, teamOnly: true } },
  ]);
  try {
    await expect(missing.ensure(id, "weekly")).rejects.toThrow("download is unavailable");
    expect(download).not.toHaveBeenCalled();
  } finally {
    missing.close();
  }
  const packages = createLauncherPackages(cache.path, origin, [{ id, web: team }]);
  try {
    expect(await packages.status(id)).toEqual({ canRollback: false });
    await expect(packages.ensure(id, "manual")).rejects.toThrow("download failed");
    expect(await NodeFSP.readFile(working)).toEqual(publisher);
    expect(await NodeFSP.readFile(index, "utf8")).toBe(receipt);
    expect(packages.version(id)).toBeUndefined();
    const interrupted = JSON.stringify({
      ...team,
      checkedAt: 123,
      previous: { ...old, version: previous.version },
      pendingRollback: { ...old, version: previous.version },
    });
    await NodeFSP.writeFile(index, interrupted);
    await expect(packages.ensure(id, "weekly")).rejects.toThrow("saved versions");
    expect(await NodeFSP.readFile(index, "utf8")).toBe(interrupted);
    await NodeFSP.writeFile(
      index,
      JSON.stringify({ ...team, checkedAt: 123, previous: { ...old, version: previous.version } }),
    );
    expect(await packages.status(id)).toEqual({ canRollback: false });
    await expect(packages.rollback(id)).rejects.toThrow("No previous package");
    await NodeFSP.writeFile(index, receipt);
    download.mockResolvedValueOnce(new Response(publisher));
    await expect(packages.ensure(id, "now", undefined, old.version)).rejects.toThrow(
      "download failed",
    );
    expect(await NodeFSP.readFile(index, "utf8")).toBe(receipt);
    download.mockResolvedValueOnce(new Response(release));
    const { url } = await packages.ensure(id, "weekly");
    expect(await (await packages.serve(new Request(url))).text()).toContain("team build");
    expect(JSON.parse(await NodeFSP.readFile(index, "utf8")).sha256).toBe(team.sha256);
    expect(download.mock.calls.map(([url]) => url)).toEqual([team.url, team.url, team.url]);
  } finally {
    packages.close();
  }
  const offline = createLauncherPackages(cache.path, origin, [{ id, web: team }]);
  try {
    await offline.ensure(id, "manual");
    expect(download).toHaveBeenCalledTimes(3);
  } finally {
    offline.close();
  }
});

it("limits package hosts to the catalog and serves PhotoCraft's split files without rewriting them", async () => {
  await using cache = await tempCache();
  const archive = zip({
    "web/index.html": "ok",
    "web/app/photo.part-aa": "wasm",
    "web/snippets/a.js": "root snippet",
    "web/app/snippets/b.js": "nested snippet",
    "web/snippets/b.js": "other",
  });
  const catalog = ["photocraft", "figcraft"].map((id) => ({ id, web: pin(archive, "1") }));
  const packages = createLauncherPackages(cache.path, origin, catalog);
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(archive));
  try {
    await expect(packages.ensure("unknown", "now")).rejects.toThrow();
    await expect(packages.remove("../other")).rejects.toThrow();
    expect(download).not.toHaveBeenCalled();
    const photo = await packages.ensure("photocraft", "manual");
    const fig = await packages.ensure("figcraft", "manual");
    expect(new URL(photo.url).host).not.toBe(new URL(fig.url).host);
    const request = (path: string) => packages.serve(new Request(photo.url + path));
    const part = await request("app/photo.part-aa");
    expect(part.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(part.headers.get("Content-Security-Policy")).toContain(
      "sandbox allow-scripts allow-same-origin",
    );
    expect(await part.text()).toBe("wasm");
    expect(await (await request("app/snippets/a.js")).text()).toBe("root snippet");
    expect(await (await request("app/snippets/b.js")).text()).toBe("nested snippet");
    expect((await packages.serve(new Request(fig.url + "app/snippets/a.js"))).status).toBe(404);
    expect((await request("%2e%2e%2finstalled.json")).status).toBe(404);
    expect((await packages.serve(new Request(origin))).status).toBe(404);
  } finally {
    packages.close();
  }
});

it("lets only Skyline reach Telegram's web transport", async () => {
  await using cache = await tempCache();
  const archive = zip({ "index.html": "<body>chat</body>" });
  const catalog = ["skyline", "figcraft"].map((id) => ({ id, web: pin(archive, "1") }));
  const packages = createLauncherPackages(cache.path, origin, catalog);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(archive));
  try {
    const connect = async (id: string) => {
      const { url } = await packages.ensure(id, "manual");
      const policy = (await packages.serve(new Request(url))).headers.get(
        "Content-Security-Policy",
      );
      return /connect-src ([^;]*)/.exec(policy ?? "")?.[1];
    };
    expect(await connect("skyline")).toBe(
      "'self' blob: wss://*.web.telegram.org https://*.web.telegram.org",
    );
    expect(await connect("figcraft")).toBe("'self' blob:");
  } finally {
    packages.close();
  }
});

it("serves the pinned PhotoCraft archive and font licence offline without a prior index", async () => {
  await using cache = await tempCache();
  const font = "fonts/biz-ud-pgothic/BIZUDPGothic-Regular.ttf";
  const license = "fonts/biz-ud-pgothic/OFL.txt";
  const data = zip({
    "index.html": "editor",
    "fonts/manifest.txt": font,
    [font]: "offline font",
    [license]: "OFL",
  });
  const app = { id: "photocraft", web: pin(data, "0.24.6") };
  const dir = NodePath.join(cache.path, app.id);
  await NodeFSP.mkdir(dir, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(dir, app.web.sha256 + ".zip"), data);
  using download = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  const packages = createLauncherPackages(cache.path, origin, [app]);
  try {
    const { url } = await packages.ensure(app.id, "weekly");
    const marker = NodePath.join(cache.path, "editor-source", app.id, "served-edition");
    const get = (path: string) => packages.serve(new Request(url + path));
    expect((await get("")).status).toBe(200);
    expect(await (await get("fonts/manifest.txt")).text()).toBe(font);
    expect(await (await get(font)).text()).toBe("offline font");
    expect(await (await get(license)).text()).toBe("OFL");
    expect(await NodeFSP.readFile(marker, "utf8")).toBe("package:" + app.web.sha256);
    expect(download).not.toHaveBeenCalled();
  } finally {
    packages.close();
  }
});

it("does not fetch a missing PhotoCraft font or its manifest", async () => {
  await using cache = await tempCache();
  const data = zip({ "index.html": "upstream" });
  const app = { id: "photocraft", web: pin(data, "0.24.6") };
  using download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(data));
  const packages = createLauncherPackages(cache.path, origin, [app]);
  try {
    const { url } = await packages.ensure(app.id, "weekly");
    for (const name of ["fonts/manifest.txt", "fonts/biz-ud-pgothic/BIZUDPGothic-Regular.ttf"])
      expect((await packages.serve(new Request(url + name))).status).toBe(404);
    expect(download).toHaveBeenCalledOnce();
  } finally {
    packages.close();
  }
});

it("serves Super Productivity plugins only from verified stock even when the edited copy has its own files", async () => {
  await using cache = await tempCache();
  const dir = NodePath.join(cache.path, "saved");
  const stock = NodePath.join(cache.path, "stock");
  const plugin = "assets/bundled-plugins/automations/";
  for (const root of [dir, stock])
    await NodeFSP.mkdir(NodePath.join(root, plugin), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(dir, "index.html"), "saved edits");
  await NodeFSP.writeFile(NodePath.join(dir, plugin, "icon.svg"), "my icon");
  await NodeFSP.writeFile(NodePath.join(dir, plugin, "plugin.js"), "edited script");
  await NodeFSP.writeFile(NodePath.join(stock, plugin, "plugin.js"), "built-in");
  await NodeFSP.writeFile(NodePath.join(stock, "main.js"), "stock");
  await NodeFSP.writeFile(NodePath.join(dir, plugin, "index.html"), "edited page");
  await NodeFSP.writeFile(NodePath.join(stock, plugin, "index.html"), "verified page");
  const bundledPlugins = vi.fn(async () => ({
    dir: stock,
    verifyAsset: (name: string, bytes: Uint8Array) =>
      (name === plugin + "plugin.js" && new TextDecoder().decode(bytes) === "built-in") ||
      (name === plugin + "index.html" && new TextDecoder().decode(bytes) === "verified page"),
  }));
  const packages = createLauncherPackages(cache.path, origin, [], Date.now, {
    resolveEdition: async () => ({ dir, id: "saved", bundledPlugins, verifyAsset: () => true }),
  });
  const get = (path: string) =>
    packages.serve(
      new Request(new URL(origin).protocol + "//super-productivity.artcraft.invalid/" + path),
    );
  try {
    const page = await get("");
    expect(await page.text()).toContain("saved edits");
    const policy = page.headers.get("content-security-policy");
    expect(policy).toContain("frame-src 'self';");
    expect(policy).toContain("https://api.todoist.com/api/v1/sync");
    expect(policy).not.toMatch(/'unsafe-eval'|allow-popups|https: /);
    expect((await get("main.js")).status).toBe(404);
    expect(bundledPlugins).not.toHaveBeenCalled();
    expect(policy).toContain("allow-forms allow-modals");
    expect(policy).toContain("form-action 'none'");
    expect(await (await get(plugin + "index.html")).text()).toBe("verified page");
    expect((await get(plugin + "icon.svg")).status).toBe(404);
    await NodeFSP.writeFile(NodePath.join(stock, plugin, "index.html"), "changed");
    expect((await get(plugin + "index.html")).status).toBe(404);
    expect(await (await get(plugin + "plugin.js")).text()).toBe("built-in");
    expect(await (await get(plugin + "plugin.js?module")).text()).toContain(
      "export default function(plugin, PluginAPI",
    );
    await NodeFSP.writeFile(NodePath.join(stock, plugin, "plugin.js"), "changed");
    expect((await get(plugin + "plugin.js?module")).status).toBe(404);
    expect((await get(plugin + "plugin.js")).status).toBe(404);
  } finally {
    packages.close();
  }
});

it("serves PhotoCraft's downloaded manifest and font to a custom build, never downloaded code", async () => {
  await using cache = await tempCache();
  const edited = NodePath.join(cache.path, "edited");
  await NodeFSP.mkdir(edited);
  const font = "fonts/biz-ud-pgothic/BIZUDPGothic-Regular.ttf";
  const data = zip({
    "index.html": "stock",
    "agent-native.js": "stock",
    "fonts/manifest.txt": font,
    [font]: "offline font",
  });
  const app = { id: "photocraft", web: pin(data, "0.24.6") };
  using download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(data));
  const packages = createLauncherPackages(cache.path, origin, [app], Date.now, {
    resolveEdition: async () => ({ dir: edited, id: "modified" }),
  });
  try {
    const { url } = await packages.ensure(app.id, "weekly");
    const get = (path: string) => packages.serve(new Request(url + path));
    expect(await (await get("fonts/manifest.txt")).text()).toBe(font);
    expect(await (await get(font)).text()).toBe("offline font");
    expect((await get("agent-native.js")).status).toBe(404);
    expect((await get("index.html")).status).toBe(404);
    expect(download).toHaveBeenCalledOnce();
  } finally {
    packages.close();
  }
});

it("keeps PhotoCraft permission stable during parallel requests for pinned assets", async () => {
  await using cache = await tempCache();
  const dir = NodePath.join(cache.path, "editor-source", "photocraft");
  await NodeFSP.mkdir(dir, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(dir, "index.html"), "<body></body>");
  await NodeFSP.writeFile(NodePath.join(dir, "app.js"), "void 0");
  const marker = NodePath.join(dir, "served-edition");
  let id = "edition-abcdef";
  const packages = createLauncherPackages(cache.path, origin, [], Date.now, {
    resolveEdition: async () => ({ dir, id, verifyAsset: () => true }),
  });
  const request = (path: string) =>
    packages.serve(new Request(new URL(origin).protocol + "//photocraft.artcraft.invalid/" + path));
  try {
    expect((await request("")).status).toBe(200);
    const original = await NodeFSP.stat(marker);
    id = "edition-ghijkl";
    await Promise.all(
      Array.from({ length: 12 }, async () => {
        expect((await request("app.js")).status).toBe(200);
        expect(await NodeFSP.readFile(marker, "utf8")).toBe("edition-abcdef");
      }),
    );
    expect((await NodeFSP.stat(marker)).ino).toBe(original.ino);
    expect((await request("")).status).toBe(200);
    expect(await NodeFSP.readFile(marker, "utf8")).toBe(id);
  } finally {
    packages.close();
  }
});

it("loads offline PhotoCraft fonts across editions without falling back to bundled code", async () => {
  await using cache = await tempCache();
  const bundled = NodePath.join(cache.path, "bundled");
  const edited = NodePath.join(cache.path, "edited");
  const fonts = NodePath.join(bundled, "fonts");
  await NodeFSP.mkdir(fonts, { recursive: true });
  await NodeFSP.mkdir(edited);
  await NodeFSP.writeFile(NodePath.join(fonts, "manifest.txt"), "BIZ UDPGothic");
  await NodeFSP.writeFile(NodePath.join(fonts, "regular.ttf"), "offline font");
  await NodeFSP.writeFile(NodePath.join(bundled, "index.html"), "original");
  let active = bundled;
  const packages = createLauncherPackages(cache.path, origin, [], Date.now, {
    resolveEdition: async () => ({ dir: active, id: "test", bundledFonts: fonts }),
  });
  const request = (path: string, id = "photocraft") =>
    packages.serve(new Request(new URL(origin).protocol + "//" + id + ".artcraft.invalid/" + path));
  try {
    expect(await (await request("fonts/manifest.txt")).text()).toBe("BIZ UDPGothic");
    active = edited;
    expect(await (await request("fonts/manifest.txt")).text()).toBe("BIZ UDPGothic");
    expect(await (await request("fonts/regular.ttf")).text()).toBe("offline font");
    expect((await request("fonts/regular.ttf", "figcraft")).status).toBe(404);
    expect((await request("index.html")).status).toBe(404);
    expect((await request("fonts/..%2findex.html")).status).toBe(404);
    await NodeFSP.mkdir(NodePath.join(edited, "fonts"));
    await NodeFSP.writeFile(NodePath.join(edited, "fonts", "manifest.txt"), "custom");
    expect(await (await request("fonts/manifest.txt")).text()).toBe("custom");
  } finally {
    packages.close();
  }
});

it("rejects unsafe archives and rechecks the digest of cached bytes before mounting", async () => {
  await using cache = await tempCache();
  const unsafe = zip({ "web/index.html": "first", "../outside": "ignored" });
  const app = { id: "editor", web: pin(unsafe, "1") };
  const packages = createLauncherPackages(cache.path, origin, [app]);
  using download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(unsafe));
  try {
    await expect(packages.ensure(app.id, "now")).rejects.toThrow("invalid relative path");
    const archive = zip({ "index.html": "verified" });
    app.web = pin(archive, "2");
    download.mockResolvedValueOnce(new Response(archive));
    const { url } = await packages.ensure(app.id, "now");
    packages.close();
    await NodeFSP.writeFile(NodePath.join(cache.path, app.id, app.web.sha256 + ".zip"), "corrupt");
    download.mockRejectedValueOnce(new Error("offline"));
    await expect(packages.ensure(app.id, "manual")).rejects.toThrow("offline");
    expect((await packages.serve(new Request(url))).status).toBe(404);
  } finally {
    packages.close();
  }
});

it("keeps the active ZIP and index when verification cannot read the file", async () => {
  await using cache = await tempCache();
  const current = zip({ "index.html": "active" });
  const older = zip({ "index.html": "previous" });
  const app = { id: "editor", web: pin(current, "2") };
  const previous = pin(older, "1");
  const dir = NodePath.join(cache.path, app.id);
  const file = NodePath.join(dir, app.web.sha256 + ".zip");
  const index = NodePath.join(dir, "installed.json");
  const metadata = JSON.stringify({ ...app.web, previous, checkedAt: 0 });
  await NodeFSP.mkdir(dir);
  await NodeFSP.writeFile(file, current);
  await NodeFSP.writeFile(NodePath.join(dir, previous.sha256 + ".zip"), older);
  await NodeFSP.writeFile(index, metadata);
  let unreadable = true;
  const packages = createLauncherPackages(cache.path, origin, [app], Date.now, {
    verifyArchive({ version }) {
      if (version === "2" && unreadable) throw Object.assign(new Error("read"), { code: "EIO" });
    },
  });
  try {
    await expect(packages.status(app.id)).rejects.toMatchObject({ code: "EIO" });
    expect(await NodeFSP.readFile(index, "utf8")).toBe(metadata);
    expect(await NodeFSP.readFile(file)).toEqual(current);
    unreadable = false;
    expect(await packages.status(app.id)).toMatchObject({ version: "2", previousVersion: "1" });
  } finally {
    packages.close();
  }
});

it("checks a rejected cache once per release and still repairs a mismatched version offline", async () => {
  await using cache = await tempCache();
  const data = zip({ "index.html": "verified" });
  const app = { id: "editor", web: pin(data, "1") };
  const directory = NodePath.join(cache.path, app.id);
  await NodeFSP.mkdir(directory);
  await NodeFSP.writeFile(NodePath.join(directory, app.web.sha256 + ".zip"), data);
  await NodeFSP.writeFile(
    NodePath.join(directory, "installed.json"),
    JSON.stringify({ ...app.web, checkedAt: 0 }),
  );
  const checked: string[] = [];
  const packages = createLauncherPackages(cache.path, origin, [app], Date.now, {
    verifyArchive({ version }) {
      checked.push(version);
      if (version === "1") throw new Error("incompatible");
    },
  });
  using download = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  try {
    await expect(packages.ensure(app.id, "manual")).rejects.toThrow("offline");
    expect(checked).toEqual(["1"]);
    app.web = pin(data, "2");
    const result = await packages.ensure(app.id, "manual");
    expect(result.version).toBe("2");
    expect(checked).toEqual(["1", "1", "2"]);
    expect(download).toHaveBeenCalledTimes(1);
  } finally {
    packages.close();
  }
});

it("retains the previous verified release across clean upgrades, supports rollback, and guards against re-applying rolled-back builds", async () => {
  await using cache = await tempCache();
  const v1 = zip({ "index.html": '<canvas id="figcraft_canvas"></canvas>v1' });
  const v2 = zip({ "index.html": '<canvas id="figcraft_canvas"></canvas>v2' });
  const v3 = zip({ "index.html": '<canvas id="figcraft_canvas"></canvas>v3' });
  const app = { id: "figcraft", web: pin(v1, "0.19.0") };
  let now = day;
  const packages = createLauncherPackages(cache.path, origin, [app], () => now, {
    async verifyArchive({ readEntryText }) {
      const html = await readEntryText("index.html");
      if (!html.includes("figcraft_canvas")) throw new Error("Incompatible archive");
    },
  });
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(v1))
    .mockResolvedValueOnce(new Response(v2))
    .mockResolvedValueOnce(new Response(v3));
  try {
    const first = await packages.ensure(app.id, "manual");
    expect(await packages.status(app.id)).toEqual({
      version: "0.19.0",
      sha256: pin(v1, "0.19.0").sha256,
      canRollback: false,
    });

    app.web = pin(v2, "0.20.0");
    now += day;
    const upgraded = await packages.ensure(app.id, "now");
    expect(upgraded).toEqual({ url: first.url, version: "0.20.0", checkedAt: now });
    expect(await (await packages.serve(new Request(first.url))).text()).toContain("v2");
    expect(await packages.status(app.id)).toEqual({
      version: "0.20.0",
      sha256: app.web.sha256,
      previousVersion: "0.19.0",
      previousSha256: pin(v1, "0.19.0").sha256,
      canRollback: true,
    });

    // Rolling back restores v1 on the exact same origin and skips auto-reapplying v2.
    const restored = await packages.rollback(app.id);
    expect(restored).toEqual({ url: first.url, version: "0.19.0", checkedAt: now });
    expect(await (await packages.serve(new Request(first.url))).text()).toContain("v1");
    expect(await packages.status(app.id)).toEqual({
      version: "0.19.0",
      sha256: pin(v1, "0.19.0").sha256,
      canRollback: false,
      skippedSha256: app.web.sha256,
      skippedVersion: "0.20.0",
    });
    now += 10 * day;
    expect(await packages.ensure(app.id, "daily")).toEqual({
      url: first.url,
      version: "0.19.0",
      checkedAt: day * 2,
    });
    expect(download).toHaveBeenCalledTimes(2);

    // A newer release (v3) clears the skipped digest and upgrades cleanly, retaining only v1 + v3.
    app.web = pin(v3, "0.21.0");
    const newest = await packages.ensure(app.id, "now");
    expect(newest.version).toBe("0.21.0");
    expect(await packages.status(app.id)).toEqual({
      version: "0.21.0",
      sha256: app.web.sha256,
      previousVersion: "0.19.0",
      previousSha256: pin(v1, "0.19.0").sha256,
      canRollback: true,
    });
    const dirEntries = await NodeFSP.readdir(NodePath.join(cache.path, app.id));
    expect(dirEntries.filter((name) => name.endsWith(".zip")).length).toBe(2);
  } finally {
    packages.close();
  }
});

it("keeps the working version intact when a new update is incompatible, conflicts during mod replay, or corrupts on disk", async () => {
  await using cache = await tempCache();
  const v1 = zip({ "index.html": '<body><canvas id="photocraft_canvas"></canvas>v1</body>' });
  const incompatible = zip({ "index.html": "<div>renamed canvas</div>" });
  const conflicting = zip({ "index.html": '<canvas id="photocraft_canvas"></canvas>v2-conflict' });
  const app = { id: "photocraft", web: pin(v1, "0.24.5") };
  let now = day;
  let shouldConflict = true;
  const packages = createLauncherPackages(cache.path, origin, [app], () => now, {
    async verifyArchive({ readEntryText }) {
      const html = await readEntryText("index.html");
      if (!html.includes("photocraft_canvas")) {
        throw new Error("Incompatible photocraft package: missing #photocraft_canvas");
      }
    },
    async onBeforeUpgrade() {
      if (shouldConflict) throw new Error("Native mod patch conflict on upgrade");
    },
  });
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(v1))
    .mockResolvedValueOnce(new Response(incompatible))
    .mockResolvedValueOnce(new Response(conflicting));
  try {
    const first = await packages.ensure(app.id, "manual");
    const page = await (await packages.serve(new Request(first.url))).text();
    expect(page).toContain("v1");
    expect(page).toContain(editorKeysScript("photocraft"));

    // 1. Incompatible archive is rejected before activation; v1 stays active.
    app.web = pin(incompatible, "0.24.6-bad");
    await expect(packages.ensure(app.id, "now")).rejects.toThrow("missing #photocraft_canvas");
    expect(packages.version(app.id)).toBe("0.24.5");
    expect(await (await packages.serve(new Request(first.url))).text()).toContain("v1");

    // 2. Conflicting mod/source replay aborts activation; v1 stays active and intact.
    app.web = pin(conflicting, "0.24.6");
    await expect(packages.ensure(app.id, "now")).rejects.toThrow("Native mod patch conflict");
    expect(packages.version(app.id)).toBe("0.24.5");
    expect(await (await packages.serve(new Request(first.url))).text()).toContain("v1");

    // 3. Once conflict is resolved, upgrade succeeds using the staged verified archive; if v2 later corrupts offline, restart falls back to verified v1.
    shouldConflict = false;
    const upgraded = await packages.ensure(app.id, "now");
    expect(upgraded.version).toBe("0.24.6");
    expect(download).toHaveBeenCalledTimes(3);
    packages.close();

    await NodeFSP.writeFile(
      NodePath.join(cache.path, app.id, app.web.sha256 + ".zip"),
      "corrupted-v2-bytes",
    );
    const recovered = await packages.ensure(app.id, "manual");
    expect(recovered.version).toBe("0.24.5");
    expect(await (await packages.serve(new Request(first.url))).text()).toContain("v1");
  } finally {
    packages.close();
  }
});

it("serves verified built source editions with matching MIME types and never falls back to stock index.html", async () => {
  await using cache = await tempCache();
  const stock = zip({ "index.html": "<body>stock ↓69%</body>", "stock.wasm": "stock-wasm" });
  const app = { id: "figcraft", web: pin(stock, "0.20.0") };
  const editionDir = NodePath.join(cache.path, "built-edition");
  await NodeFSP.mkdir(editionDir, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(editionDir, "index.html"),
    `<body><canvas id="figcraft_canvas"></canvas>custom-build ↓69%</body>`,
  );
  await NodeFSP.writeFile(NodePath.join(editionDir, "figcraft-web.js"), "export const v = 1;");
  await NodeFSP.writeFile(NodePath.join(editionDir, "figcraft-web_bg.wasm"), "wasm-bytes");

  let active: { dir: string; id: string; verifyAsset?: () => boolean } | undefined = {
    dir: editionDir,
    id: "edition-123456",
  };
  const packages = createLauncherPackages(cache.path, origin, [app], Date.now, {
    resolveEdition: async (id) => (id === "figcraft" ? active : undefined),
  });
  using _download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(stock));
  try {
    const { url } = await packages.ensure("figcraft", "manual");
    const html = await packages.serve(new Request(url));
    expect(html.status).toBe(200);
    expect(html.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    const htmlText = await html.text();
    expect(htmlText).toContain("custom-build ↓69%");
    expect(htmlText).toContain("<script>");
    expect(htmlText).not.toContain("stock");

    const js = await packages.serve(new Request(url + "figcraft-web.js"));
    expect(js.headers.get("Content-Type")).toContain("javascript");
    expect(await js.text()).toBe("export const v = 1;");

    const wasm = await packages.serve(new Request(url + "figcraft-web_bg.wasm"));
    expect(wasm.headers.get("Content-Type")).toBe("application/wasm");
    expect(await wasm.text()).toBe("wasm-bytes");
    active.verifyAsset = () => false;
    expect((await packages.serve(new Request(url + "figcraft-web_bg.wasm"))).status).toBe(404);
    delete active.verifyAsset;

    expect((await packages.serve(new Request(url + "stock.wasm"))).status).toBe(404);
    expect((await packages.serve(new Request(url + "../installed.json"))).status).toBe(404);

    active = undefined;
    const stockHtml = await packages.serve(new Request(url));
    expect(stockHtml.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(await stockHtml.text()).toContain("stock ↓69%");
  } finally {
    packages.close();
  }
});

it("streams a local VectorCraft module larger than the download limit and keeps other files bounded", async () => {
  await using cache = await tempCache();
  const name = "vectorcraft-web_bg.wasm";
  const path = NodePath.join(cache.path, name);
  const magic = Buffer.from([0, 97, 115, 109]);
  await NodeFSP.writeFile(path, magic);
  const size = 359_600_000;
  await NodeFSP.truncate(path, size);
  const packages = createLauncherPackages(cache.path, origin, [], Date.now, {
    resolveEdition: async () => ({ dir: cache.path, id: "local" }),
  });
  const serve = (file: string, method = "GET") =>
    packages.serve(new Request(`t3code-dev://vectorcraft.artcraft.invalid/${file}`, { method }));
  try {
    const head = await serve(name, "HEAD");
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
    expect(head.headers.get("Content-Length")).toBe(String(size));
    const wasm = await serve(name);
    expect(wasm.status).toBe(200);
    expect(wasm.headers.get("Content-Type")).toBe("application/wasm");
    const reader = wasm.body!.getReader();
    try {
      const { value } = await reader.read();
      expect(value?.subarray(0, magic.length)).toEqual(new Uint8Array(magic));
      expect(value?.length).toBeLessThan(size);
    } finally {
      await reader.cancel();
    }
    await NodeFSP.rename(path, path + ".js");
    expect((await serve(name + ".js")).status).toBe(404);
    await NodeFSP.rename(path + ".js", path);
    await NodeFSP.truncate(path, 512 * 1024 * 1024 + 1);
    expect((await serve(name, "HEAD")).status).toBe(404);
  } finally {
    packages.close();
  }
});

it("persists fallback metadata after active archive truncation or removal so cold unmounted status never offers a duplicate restore", async () => {
  await using cache = await tempCache();
  const fig19 = zip({ "index.html": '<canvas id="figcraft_canvas"></canvas>fig-0.19.0' });
  const fig20 = zip({ "index.html": '<canvas id="figcraft_canvas"></canvas>fig-0.20.0' });
  const photo245 = zip({ "index.html": '<canvas id="photocraft_canvas"></canvas>photo-0.24.5' });
  const photo246 = zip({ "index.html": '<canvas id="photocraft_canvas"></canvas>photo-0.24.6' });

  const figApp = { id: "figcraft", web: pin(fig19, "0.19.0") };
  const photoApp = { id: "photocraft", web: pin(photo245, "0.24.5") };
  const byUrl = new Map<string, Uint8Array<ArrayBuffer>>([
    [figApp.web.url, fig19],
    [photoApp.web.url, photo245],
  ]);
  let now = day;
  const packages = createLauncherPackages(cache.path, origin, [figApp, photoApp], () => now);
  using _download = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const body = byUrl.get(String(input));
    if (!body) throw new Error(`Unexpected url: ${String(input)}`);
    return new Response(body);
  });

  try {
    // 1. Install 0.19.0 and 0.24.5, then update closed apps via Check now to 0.20.0 and 0.24.6.
    await packages.ensure("figcraft", "manual");
    await packages.ensure("photocraft", "manual");
    figApp.web = pin(fig20, "0.20.0");
    photoApp.web = pin(photo246, "0.24.6");
    byUrl.set(figApp.web.url, fig20);
    byUrl.set(photoApp.web.url, photo246);
    now += 1_000;
    expect((await packages.ensure("figcraft", "now")).version).toBe("0.20.0");
    expect((await packages.ensure("photocraft", "now")).version).toBe("0.24.6");

    // 2. Quit, truncate active FigCraft zip and move active PhotoCraft zip away.
    packages.close();
    const figActiveZip = NodePath.join(cache.path, "figcraft", figApp.web.sha256 + ".zip");
    const photoActiveZip = NodePath.join(cache.path, "photocraft", photoApp.web.sha256 + ".zip");
    await NodeFSP.truncate(figActiveZip, 0);
    await NodeFSP.rename(photoActiveZip, photoActiveZip + ".moved");

    // 3. Reopening both launches the previous verified versions AND persists repaired installed.json.
    const figRecovered = await packages.ensure("figcraft", "manual");
    const photoRecovered = await packages.ensure("photocraft", "manual");
    expect(figRecovered.version).toBe("0.19.0");
    expect(photoRecovered.version).toBe("0.24.5");
    expect(await (await packages.serve(new Request(figRecovered.url))).text()).toContain(
      "fig-0.19.0",
    );
    expect(await (await packages.serve(new Request(photoRecovered.url))).text()).toContain(
      "photo-0.24.5",
    );

    const figMeta = JSON.parse(
      await NodeFSP.readFile(NodePath.join(cache.path, "figcraft", "installed.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(figMeta).toMatchObject({
      version: "0.19.0",
      sha256: pin(fig19, "0.19.0").sha256,
      skippedSha256: figApp.web.sha256,
    });
    expect(figMeta.previous).toBeUndefined();
    await expect(NodeFSP.stat(figActiveZip)).rejects.toThrow();

    // 4. Quit again and visit Updates BEFORE reopening editors: unmounted status() reports no duplicate restore.
    packages.close();
    expect(packages.version("figcraft")).toBeUndefined();
    expect(packages.version("photocraft")).toBeUndefined();
    expect(await packages.status("figcraft")).toEqual({
      version: "0.19.0",
      sha256: pin(fig19, "0.19.0").sha256,
      canRollback: false,
      skippedSha256: figApp.web.sha256,
    });
    expect(await packages.status("photocraft")).toEqual({
      version: "0.24.5",
      sha256: pin(photo245, "0.24.5").sha256,
      canRollback: false,
      skippedSha256: photoApp.web.sha256,
    });
    await expect(packages.rollback("figcraft")).rejects.toThrow("No previous package version");
    await expect(packages.rollback("photocraft")).rejects.toThrow("No previous package version");

    // 5. Check now repairs both byte-for-byte and re-enables valid rollback to 0.19.0 / 0.24.5.
    now += 1_000;
    expect((await packages.ensure("figcraft", "now")).version).toBe("0.20.0");
    expect((await packages.ensure("photocraft", "now")).version).toBe("0.24.6");
    expect(await packages.status("figcraft")).toEqual({
      version: "0.20.0",
      sha256: figApp.web.sha256,
      previousVersion: "0.19.0",
      previousSha256: pin(fig19, "0.19.0").sha256,
      canRollback: true,
    });
    expect(await packages.status("photocraft")).toEqual({
      version: "0.24.6",
      sha256: photoApp.web.sha256,
      previousVersion: "0.24.5",
      previousSha256: pin(photo245, "0.24.5").sha256,
      canRollback: true,
    });
    await expect(packages.rollback("figcraft", "0.18.0")).rejects.toThrow("No previous");
    await expect(packages.ensure("figcraft", "now", undefined, "0.18.0")).rejects.toThrow(
      "installed package changed",
    );
    expect(await packages.status("figcraft")).toMatchObject({ version: "0.20.0" });
    expect((await packages.rollback("figcraft", "0.19.0")).version).toBe("0.19.0");
    expect((await packages.rollback("photocraft")).version).toBe("0.24.5");
  } finally {
    packages.close();
  }
});

it("reconciles unmounted status against disk corruption before editors reopen and declines invalid restores", async () => {
  await using cache = await tempCache();
  const v1 = zip({ "index.html": '<canvas id="figcraft_canvas"></canvas>v1' });
  const v2 = zip({ "index.html": '<canvas id="figcraft_canvas"></canvas>v2' });
  const app = { id: "figcraft", web: pin(v1, "0.19.0") };
  let now = day;
  const packages = createLauncherPackages(cache.path, origin, [app], () => now);
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(v1))
    .mockResolvedValueOnce(new Response(v2));

  try {
    await packages.ensure("figcraft", "manual");
    app.web = pin(v2, "0.20.0");
    now += 1_000;
    await packages.ensure("figcraft", "now");
    expect(download).toHaveBeenCalledTimes(2);

    // 1. Corrupt previous archive while active stays intact: status() verifies bytes and disables rollback.
    const v1Zip = NodePath.join(cache.path, "figcraft", pin(v1, "0.19.0").sha256 + ".zip");
    await NodeFSP.truncate(v1Zip, 0);
    expect(await packages.status("figcraft")).toEqual({
      version: "0.20.0",
      sha256: app.web.sha256,
      canRollback: false,
    });
    await expect(packages.rollback("figcraft")).rejects.toThrow("missing or corrupted");

    // Restore valid v1 archive, then corrupt active v2 and call unmounted status() BEFORE reopening editor.
    await NodeFSP.writeFile(v1Zip, v1);
    packages.close();
    const v2Zip = NodePath.join(cache.path, "figcraft", app.web.sha256 + ".zip");
    await NodeFSP.truncate(v2Zip, 0);
    expect(await packages.status("figcraft")).toEqual({
      version: "0.19.0",
      sha256: pin(v1, "0.19.0").sha256,
      canRollback: false,
      skippedSha256: app.web.sha256,
    });
    expect(packages.version("figcraft")).toBeUndefined();

    // 2. Self-referential previous digest in installed.json is rejected by readMetadata/status/rollback.
    await NodeFSP.writeFile(
      NodePath.join(cache.path, "figcraft", "installed.json"),
      JSON.stringify({
        version: "0.19.0",
        sha256: pin(v1, "0.19.0").sha256,
        checkedAt: now,
        previous: { version: "0.19.0", sha256: pin(v1, "0.19.0").sha256 },
      }),
    );
    expect(await packages.status("figcraft")).toEqual({
      version: "0.19.0",
      sha256: pin(v1, "0.19.0").sha256,
      canRollback: false,
    });
    await expect(packages.rollback("figcraft")).rejects.toThrow("No previous package version");
  } finally {
    packages.close();
  }
});

it("coordinates two-phase rollback with kept source editions, surfaces status blockers, and passes packageVersion to resolveEdition", async () => {
  await using cache = await tempCache();
  const v1 = zip({ "index.html": '<canvas id="figcraft_canvas"></canvas>stock-0.19.0' });
  const v2 = zip({ "index.html": '<canvas id="figcraft_canvas"></canvas>stock-0.20.0' });
  const app = { id: "figcraft", web: pin(v1, "0.19.0") };
  let now = day;

  const edition19Dir = NodePath.join(cache.path, "edition-19");
  const edition20Dir = NodePath.join(cache.path, "edition-20");
  await NodeFSP.mkdir(edition19Dir, { recursive: true });
  await NodeFSP.mkdir(edition20Dir, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(edition19Dir, "index.html"),
    '<body><canvas id="figcraft_canvas"></canvas>source-0.19.0</body>',
  );
  await NodeFSP.writeFile(
    NodePath.join(edition20Dir, "index.html"),
    '<body><canvas id="figcraft_canvas"></canvas>source-0.20.0</body>',
  );

  let sourceVersion: string | undefined = "0.20.0";
  let rollbackBlockedReason: string | undefined = "Keep or discard your active source preview.";
  const events: string[] = [];
  const resolveCalls: Array<{ id: string; packageVersion: string }> = [];

  const packages = createLauncherPackages(cache.path, origin, [app], () => now, {
    inspectStatus: async ({ previousVersion }) => ({
      sourceVersion,
      ...(previousVersion && rollbackBlockedReason ? { rollbackBlockedReason } : {}),
    }),
    resolveEdition: async (id, packageVersion) => {
      resolveCalls.push({ id, packageVersion });
      if (sourceVersion !== packageVersion) return undefined;
      return sourceVersion === "0.19.0"
        ? { dir: edition19Dir, id: "ed-19" }
        : { dir: edition20Dir, id: "ed-20" };
    },
    onBeforeRollback: async ({ from, to }) => {
      events.push(`preflight:${from.version}->${to.version}`);
      if (rollbackBlockedReason) throw new Error(rollbackBlockedReason);
      const before = sourceVersion;
      return {
        commit: async () => {
          const meta = JSON.parse(
            await NodeFSP.readFile(NodePath.join(cache.path, "figcraft", "installed.json"), "utf8"),
          ) as Record<string, unknown>;
          expect(meta.version).toBe("0.20.0");
          expect(meta.pendingRollback).toEqual(to);
          sourceVersion = to.version;
          events.push(`commit:${to.version}`);
        },
        revert: async () => {
          sourceVersion = before;
          events.push(`revert:${before}`);
        },
        finalize: async () => {
          events.push("finalize");
        },
      };
    },
  });

  using _download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(v1))
    .mockResolvedValueOnce(new Response(v2));

  try {
    // Even with no previousVersion, status() still surfaces sourceVersion for mismatch detection.
    await packages.ensure("figcraft", "manual");
    expect(await packages.status("figcraft")).toEqual({
      version: "0.19.0",
      sha256: pin(v1, "0.19.0").sha256,
      canRollback: false,
      sourceVersion: "0.20.0",
    });

    app.web = pin(v2, "0.20.0");
    now += 1_000;
    const upgraded = await packages.ensure("figcraft", "now");
    expect(upgraded.version).toBe("0.20.0");

    // 1. When blocked, status() disables canRollback while surfacing previousVersion, sourceVersion, and rollbackBlockedReason.
    expect(await packages.status("figcraft")).toEqual({
      version: "0.20.0",
      sha256: app.web.sha256,
      previousVersion: "0.19.0",
      previousSha256: pin(v1, "0.19.0").sha256,
      canRollback: false,
      sourceVersion: "0.20.0",
      rollbackBlockedReason: "Keep or discard your active source preview.",
    });
    await expect(packages.rollback("figcraft")).rejects.toThrow("active source preview");
    expect(packages.version("figcraft")).toBe("0.20.0");
    expect(sourceVersion).toBe("0.20.0");

    // 2. Unblock and execute coordinated two-phase rollback.
    rollbackBlockedReason = undefined;
    expect(await packages.status("figcraft")).toEqual({
      version: "0.20.0",
      sha256: app.web.sha256,
      previousVersion: "0.19.0",
      previousSha256: pin(v1, "0.19.0").sha256,
      canRollback: true,
      sourceVersion: "0.20.0",
    });
    const rolled = await packages.rollback("figcraft");
    expect(rolled.version).toBe("0.19.0");
    expect(sourceVersion).toBe("0.19.0");
    expect(events).toEqual([
      "preflight:0.20.0->0.19.0",
      "preflight:0.20.0->0.19.0",
      "commit:0.19.0",
      "finalize",
    ]);

    // 3. serve() passes packageVersion="0.19.0" to resolveEdition and serves the matching 0.19.0 source build.
    const body = await (await packages.serve(new Request(rolled.url))).text();
    expect(body).toContain("source-0.19.0");
    expect(resolveCalls.at(-1)).toEqual({ id: "figcraft", packageVersion: "0.19.0" });

    // 4. Clean stock install (onBeforeRollback returns void) rolls back directly without pendingRollback.
    app.web = pin(v2, "0.20.0");
    sourceVersion = undefined;
    const stockPackages = createLauncherPackages(cache.path, origin, [app], () => now, {
      onBeforeRollback: () => undefined,
    });
    try {
      _download.mockResolvedValueOnce(new Response(v2));
      await stockPackages.ensure("figcraft", "now");
      expect((await stockPackages.rollback("figcraft")).version).toBe("0.19.0");
      expect(_download).toHaveBeenCalledTimes(3);
    } finally {
      stockPackages.close();
    }
  } finally {
    packages.close();
  }
});

it("recovers cleanly from mid-commit failures, package write failures, and interrupted restores without losing either edition", async () => {
  await using cache = await tempCache();
  const v1 = zip({ "index.html": '<canvas id="figcraft_canvas"></canvas>stock-0.19.0' });
  const v2 = zip({ "index.html": '<canvas id="figcraft_canvas"></canvas>stock-0.20.0' });
  const v1Pin = pin(v1, "0.19.0");
  const v2Pin = pin(v2, "0.20.0");
  const app = { id: "figcraft", web: v1Pin };
  let now = day;

  let sourceVersion = "0.20.0";
  let failCommit = true;
  let finalizeCount = 0;
  const packages = createLauncherPackages(cache.path, origin, [app], () => now, {
    onBeforeRollback: ({ to }) => ({
      commit: () => {
        if (failCommit) throw new Error("Simulated source commit failure");
        sourceVersion = to.version;
      },
      finalize: () => {
        finalizeCount += 1;
      },
    }),
    reconcileRollback: ({ to }) => (sourceVersion === to.version ? "completed" : "reverted"),
  });

  using _download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(v1))
    .mockResolvedValueOnce(new Response(v2));

  try {
    await packages.ensure("figcraft", "manual");
    app.web = v2Pin;
    now += 1_000;
    await packages.ensure("figcraft", "now");

    const metaPath = NodePath.join(cache.path, "figcraft", "installed.json");
    const v1ZipPath = NodePath.join(cache.path, "figcraft", v1Pin.sha256 + ".zip");
    const v2ZipPath = NodePath.join(cache.path, "figcraft", v2Pin.sha256 + ".zip");

    const pending = { version: v1Pin.version, sha256: v1Pin.sha256 };
    const readIndex = async () =>
      JSON.parse(await NodeFSP.readFile(metaPath, "utf8")) as Record<string, unknown>;
    await expect(packages.rollback("figcraft")).rejects.toThrow("Simulated source commit failure");
    expect((await readIndex()).pendingRollback).toEqual(pending);
    expect(await packages.status("figcraft")).toEqual({
      version: v2Pin.version,
      sha256: v2Pin.sha256,
      previousVersion: v1Pin.version,
      previousSha256: v1Pin.sha256,
      canRollback: true,
    });
    expect((await readIndex()).pendingRollback).toBeUndefined();

    failCommit = false;
    const rename = NodeFSP.rename;
    {
      using _failPublication = vi.spyOn(NodeFSP, "rename").mockImplementation(async (from, to) => {
        if (to === metaPath && sourceVersion === v1Pin.version) throw new Error("rename failed");
        await rename(from, to);
      });
      await expect(packages.rollback("figcraft")).rejects.toThrow("rename failed");
      expect(sourceVersion).toBe(v1Pin.version);
      expect(finalizeCount).toBe(0);
      packages.close();
      await expect(packages.status("figcraft")).rejects.toThrow("rename failed");
      expect((await readIndex()).pendingRollback).toEqual(pending);
      expect(await NodeFSP.readFile(v1ZipPath)).toEqual(v1);
      expect(await NodeFSP.readFile(v2ZipPath)).toEqual(v2);
    }

    await NodeFSP.rename(v1ZipPath, v1ZipPath + ".offline");
    await expect(packages.ensure("figcraft", "now")).rejects.toThrow();
    expect((await readIndex()).pendingRollback).toEqual(pending);
    expect(await NodeFSP.readFile(v2ZipPath)).toEqual(v2);
    await NodeFSP.rename(v1ZipPath + ".offline", v1ZipPath);
    expect(await packages.status("figcraft")).toEqual({
      version: "0.19.0",
      sha256: v1Pin.sha256,
      canRollback: false,
      skippedSha256: v2Pin.sha256,
      skippedVersion: "0.20.0",
    });
    const afterCompletedReconcile = await readIndex();
    expect(afterCompletedReconcile).toMatchObject({
      version: "0.19.0",
      sha256: v1Pin.sha256,
      skippedSha256: v2Pin.sha256,
    });
    expect(afterCompletedReconcile.pendingRollback).toBeUndefined();
    expect(afterCompletedReconcile.previous).toBeUndefined();
    await expect(NodeFSP.stat(v2ZipPath)).rejects.toThrow();
  } finally {
    packages.close();
  }
});

it("propagates inspectStatus failures instead of falling back to stock Restore", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "pkg-inspect-"));
  const v1 = zip({ "index.html": '<!doctype html><canvas id="figcraft_canvas"></canvas>v1' });
  const v2 = zip({ "index.html": '<!doctype html><canvas id="figcraft_canvas"></canvas>v2' });
  const v1Pin = pin(v1, "0.19.0");
  const v2Pin = pin(v2, "0.20.0");
  const catalog = [{ id: "figcraft", web: v1Pin }];
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return new Response(new Uint8Array(url === v1Pin.url ? v1 : v2));
  });
  try {
    const dir = NodePath.join(tmp.path, "packages");
    const setup = createLauncherPackages(dir, origin, catalog, () => 1000);
    await setup.ensure("figcraft", "weekly");
    catalog[0] = { id: "figcraft", web: v2Pin };
    await setup.ensure("figcraft", "now");
    setup.close();

    const checked = createLauncherPackages(dir, origin, catalog, () => 2000, {
      inspectStatus: async () => {
        throw new Error("Corrupted local source state");
      },
    });
    try {
      await expect(checked.status("figcraft")).rejects.toThrow("Corrupted local source state");
    } finally {
      checked.close();
    }
  } finally {
    fetchSpy.mockRestore();
  }
});

it("serves JS Paint’s unsaved check as a same-origin script without changing its policy", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "paint-"));
  const policy = `<meta http-equiv="Content-Security-Policy" content="script-src 'self'">`;
  await NodeFSP.writeFile(NodePath.join(tmp.path, "index.html"), policy + "<body></body>");
  const packages = createLauncherPackages(tmp.path, origin, [], () => 1000, {
    resolveEdition: async () => ({ dir: tmp.path, id: "stock", original: true }),
  });
  try {
    const url = "t3code-dev://jspaint.artcraft.invalid/";
    const html = await (await packages.serve(new Request(url))).text();
    expect(html).toContain(policy);
    const src = html.match(/<script defer src="([^"]+)">/)?.[1];
    expect(src).toBeTruthy();
    const script = await packages.serve(new Request(new URL(src!, url)));
    expect(script.headers.get("content-type")).toContain("text/javascript");
    expect(await script.text()).toContain("agent-native:dirty");
  } finally {
    packages.close();
  }
});

it("serves an active source-built edition even when no stock release ZIP is mounted", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "pkg-src-only-"),
  );
  const editionDir = NodePath.join(tmp.path, "edition-dist");
  await NodeFSP.mkdir(editionDir, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(editionDir, "index.html"),
    "<!doctype html><body><div id='root'>Excalidraw Local</div></body>",
  );
  let active = true;
  const packages = createLauncherPackages(
    NodePath.join(tmp.path, "packages"),
    origin,
    [],
    () => 1000,
    {
      resolveEdition: async (id) =>
        active && id === "excalidraw" ? { dir: editionDir, id: "edition-1" } : undefined,
    },
  );
  try {
    const scheme = new URL(origin).protocol;
    const res = await packages.serve(new Request(`${scheme}//excalidraw.artcraft.invalid/`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(await res.text()).toContain("Excalidraw Local");
    active = false;
    const afterRollback = await packages.serve(
      new Request(`${scheme}//excalidraw.artcraft.invalid/`),
    );
    expect(afterRollback.status).toBe(404);
  } finally {
    packages.close();
  }
});

it("localizes Excalidraw CDN font URLs and strips Simple Analytics at serve time without weakening CSP", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "pkg-excal-local-"),
  );
  const editionDir = NodePath.join(tmp.path, "edition-dist");
  await NodeFSP.mkdir(NodePath.join(editionDir, "assets"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(editionDir, "fonts", "Assistant"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(editionDir, "fonts", "Assistant", "Assistant-Medium.woff2"),
    "woff2-medium",
  );
  await NodeFSP.writeFile(NodePath.join(editionDir, "Assistant-Regular.woff2"), "woff2-regular");
  await NodeFSP.writeFile(
    NodePath.join(editionDir, "index.html"),
    '<!doctype html><head><script>window.EXCALIDRAW_ASSET_PATH=["https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/","/"];</script><link rel="preload" href="https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Excalifont/Excalifont-Regular-a88b.woff2" as="font"/></head><body><div id="root">Excalidraw</div><script>var s=document.createElement("script");s.src="https://scripts.simpleanalyticscdn.com/latest.js";</script></body>',
  );
  await NodeFSP.writeFile(
    NodePath.join(editionDir, "assets", "index-test.css"),
    '@font-face{font-family:Assistant;src:url(https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Assistant/Assistant-Medium.woff2) format("woff2"),url(./Assistant-Medium.woff2) format("woff2");font-weight:500}@font-face{font-family:Assistant;src:url(https://excalidraw.nyc3.cdn.digitaloceanspaces.com/oss/fonts/Assistant/Assistant-Bold.woff2) format("woff2"),url(./Assistant-Bold.woff2) format("woff2");font-weight:700}',
  );
  const packages = createLauncherPackages(
    NodePath.join(tmp.path, "packages"),
    origin,
    [],
    () => 1000,
    {
      resolveEdition: async (id) =>
        id === "excalidraw" ? { dir: editionDir, id: "edition-1" } : undefined,
    },
  );
  try {
    const scheme = new URL(origin).protocol;
    const htmlRes = await packages.serve(new Request(`${scheme}//excalidraw.artcraft.invalid/`));
    expect(htmlRes.status).toBe(200);
    const csp = htmlRes.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("font-src 'self' data:");
    expect(csp).toContain("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'");
    const html = await htmlRes.text();
    expect(html).not.toContain("simpleanalyticscdn.com");
    expect(html).not.toContain("excalidraw.nyc3.cdn.digitaloceanspaces.com");
    expect(html).toContain('window.EXCALIDRAW_ASSET_PATH = ["./"]');
    expect(html).toContain('href="./fonts/Excalifont/Excalifont-Regular-a88b.woff2"');

    const cssRes = await packages.serve(
      new Request(`${scheme}//excalidraw.artcraft.invalid/assets/index-test.css`),
    );
    expect(cssRes.status).toBe(200);
    const css = await cssRes.text();
    expect(css).not.toContain("excalidraw.nyc3.cdn.digitaloceanspaces.com");
    expect(css).toContain('url(../fonts/Assistant/Assistant-Medium.woff2) format("woff2")');
    expect(css).toContain('url(../Assistant-Regular.woff2) format("woff2")');
  } finally {
    packages.close();
  }
});

it.each([
  ["photocraft", "fonts/manifest.txt"],
  ["pdfcraft", "models/text-detection.onnx"],
] as const)(
  "keeps %s data with its open document through update and rollback",
  async (id, path) => {
    await using cache = await tempCache();
    const dir = NodePath.join(cache.path, "edition");
    await NodeFSP.mkdir(dir);
    await NodeFSP.writeFile(NodePath.join(dir, "index.html"), "<body>edited</body>");
    const original = zip({ "index.html": "stock", [path]: "old" });
    const updated = zip({ "index.html": "stock", [path]: "new" });
    const app = { id, web: pin(original, "1") };
    const packages = createLauncherPackages(cache.path, origin, [app], Date.now, {
      resolveEdition: async () => ({ dir, id: "edited" }),
      isOpen: () => true,
    });
    using _download = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(original))
      .mockResolvedValueOnce(new Response(updated));
    try {
      const { url } = await packages.ensure(id, "manual");
      const read = async (file = "") => (await packages.serve(new Request(url + file))).text();
      expect(await read()).toContain("edited");
      app.web = pin(updated, "2");
      await packages.ensure(id, "now");
      expect(await read(path)).toBe("old");
      expect(await read()).toContain("edited");
      expect(await read(path)).toBe("new");
      await packages.rollback(id);
      expect(await read(path)).toBe("new");
      expect(await read()).toContain("edited");
      expect(await read(path)).toBe("old");
    } finally {
      packages.close();
    }
  },
);

it("falls back to the verified stock ZIP strictly for PdfCraft models/* assets while a managed edition is active", async () => {
  await using tmp = await tempCache();
  const stockArchive = zip({
    "pdfcraft-web-0.23.2/index.html": "<!doctype html><body>Stock PdfCraft</body>",
    "pdfcraft-web-0.23.2/app.js": "stock-js",
    "pdfcraft-web-0.23.2/models/text-detection.onnx": "verified-det-model",
  });
  const editionDir = NodePath.join(tmp.path, "pdfcraft-edition");
  await NodeFSP.mkdir(editionDir, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(editionDir, "index.html"),
    "<!doctype html><body><canvas id='pdfcraft'></canvas>Modded PdfCraft</body>",
  );
  const packages = createLauncherPackages(
    NodePath.join(tmp.path, "packages"),
    origin,
    [{ id: "pdfcraft", web: pin(stockArchive, "0.23.2") }],
    () => 1000,
    {
      resolveEdition: async (id) =>
        id === "pdfcraft" ? { dir: editionDir, id: "edition-pdf1" } : undefined,
    },
  );
  using _download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(stockArchive));
  try {
    await packages.ensure("pdfcraft", "manual");
    const scheme = new URL(origin).protocol;

    // Edition index is served from editionDir (never stock).
    const indexRes = await packages.serve(new Request(`${scheme}//pdfcraft.artcraft.invalid/`));
    expect(indexRes.status).toBe(200);
    expect(await indexRes.text()).toContain("Modded PdfCraft");

    // Verified static OCR models fall back to the pinned stock ZIP (GET and HEAD).
    const modelRes = await packages.serve(
      new Request(`${scheme}//pdfcraft.artcraft.invalid/models/text-detection.onnx`),
    );
    expect(modelRes.status).toBe(200);
    expect(await modelRes.text()).toBe("verified-det-model");

    const modelHead = await packages.serve(
      new Request(`${scheme}//pdfcraft.artcraft.invalid/models/text-detection.onnx`, {
        method: "HEAD",
      }),
    );
    expect(modelHead.status).toBe(200);

    // Missing app JS/WASM or traversal paths must NEVER fall back to stock while an edition is active.
    const missingJs = await packages.serve(
      new Request(`${scheme}//pdfcraft.artcraft.invalid/app.js`),
    );
    expect(missingJs.status).toBe(404);

    const traversalToStock = await packages.serve(
      new Request(`${scheme}//pdfcraft.artcraft.invalid/models/%2e%2e/app.js`),
    );
    expect(traversalToStock.status).toBe(404);

    const backslashTraversal = await packages.serve(
      new Request(`${scheme}//pdfcraft.artcraft.invalid/models/..%5capp.js`),
    );
    expect(backslashTraversal.status).toBe(404);

    const traversalToIndex = await packages.serve(
      new Request(`${scheme}//pdfcraft.artcraft.invalid/models/%2e%2e/index.html`),
    );
    expect(traversalToIndex.status).toBe(200);
    expect(await traversalToIndex.text()).toContain("Modded PdfCraft");
  } finally {
    packages.close();
  }
});

it("cancels a connector download before publication and refuses changes to the approved package", async () => {
  await using tmp = await tempCache();
  const data = zip({ "index.html": "test" });
  const packages = createLauncherPackages(tmp.path, origin, [
    { id: "editor", web: pin(data, "1") },
  ]);
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(async (_, options) => {
      started.resolve();
      return new Promise((_, reject) =>
        options!.signal!.addEventListener("abort", () => reject(new Error("cancelled"))),
      );
    })
    .mockResolvedValueOnce(new Response(data));
  try {
    const request = { signal: controller.signal, expectedVersion: null, onProgress: () => {} };
    const install = packages.ensure("editor", "manual", request);
    await started.promise;
    controller.abort();
    await expect(install).rejects.toThrow("cancelled");
    expect(await packages.status("editor")).toEqual({ canRollback: false });
    for (const cancel of [true, false]) {
      const late = new AbortController();
      download.mockResolvedValueOnce(new Response(data));
      await expect(
        packages.ensure("editor", "manual", {
          ...request,
          signal: late.signal,
          beforeApply: async () => {
            if (cancel) late.abort();
            else throw new Error("declined");
          },
        }),
      ).rejects.toThrow(cancel ? /abort/i : "declined");
      packages.close();
      expect(await packages.status("editor")).toEqual({ canRollback: false });
    }
    await packages.ensure("editor", "manual", { ...request, signal: new AbortController().signal });
    await expect(
      packages.ensure("editor", "manual", { ...request, signal: new AbortController().signal }),
    ).rejects.toThrow("changed");
    expect(download).toHaveBeenCalledTimes(4);
  } finally {
    packages.close();
  }
});

it("updates a closed package only while the reviewed request is still authorized", async () => {
  await using tmp = await tempCache();
  const old = zip({ "index.html": "old" });
  const next = zip({ "index.html": "next" });
  const app = { id: "editor", web: pin(old, "1") };
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(old))
    .mockResolvedValueOnce(new Response(next));
  const packages = createLauncherPackages(tmp.path, origin, [app]);
  const request = {
    signal: new AbortController().signal,
    expectedVersion: "1",
    onProgress: () => {},
  };
  try {
    await packages.ensure(app.id, "manual");
    app.web = pin(next, "2");
    await expect(packages.ensure(app.id, "now", request)).rejects.toThrow("in use");
    packages.close();
    await expect(
      packages.ensure(app.id, "now", {
        ...request,
        beforeApply: async () => {
          throw new Error("revoked");
        },
      }),
    ).rejects.toThrow("revoked");
    expect(await packages.status(app.id)).toMatchObject({ version: "1" });
    expect(packages.version(app.id)).toBeUndefined();
    expect(await packages.ensure(app.id, "now", request)).toMatchObject({ version: "2" });
    expect(await packages.status(app.id)).toMatchObject({
      version: "2",
      previousVersion: "1",
      canRollback: true,
    });
    expect(download).toHaveBeenCalledTimes(2);
  } finally {
    packages.close();
  }
});

it("routes only the active OpenDesign service paths and keeps source assets read-only", async () => {
  await using cache = await tempCache();
  await NodeFSP.writeFile(NodePath.join(cache.path, "index.html"), "<body>editor</body>");
  const handleRuntime = vi.fn(async () => new Response("daemon"));
  let active = true;
  const packages = createLauncherPackages(cache.path, origin, [], Date.now, {
    resolveEdition: async () =>
      active ? { dir: cache.path, id: "edition", handleRuntime } : undefined,
  });
  const serve = (id: string, path: string, method = "GET") =>
    packages.serve(new Request("t3code-dev://" + id + ".artcraft.invalid/" + path, { method }));
  for (const path of ["api/projects", "artifacts/deck", "frames/slide"]) {
    expect(await (await serve("opendesign", path)).text()).toBe("daemon");
  }
  expect((await serve("opendesign", "api/projects", "POST")).status).toBe(200);
  expect((await serve("opendesign", "index.html", "POST")).status).toBe(405);
  expect((await serve("opendesign", "api-other/projects", "POST")).status).toBe(405);
  expect((await serve("openpencil", "api/projects", "POST")).status).toBe(405);
  expect((await serve("openpencil", "")).headers.get("content-security-policy")).toContain(
    "frame-src 'none'",
  );
  expect((await serve("opendesign", "")).headers.get("content-security-policy")).toContain(
    "frame-src 'self' blob:",
  );
  active = false;
  expect((await serve("opendesign", "api/projects")).status).toBe(404);
  expect(handleRuntime).toHaveBeenCalledTimes(4);
});

it("hides the deck Export trigger only in Presenton HTML", async () => {
  await using cache = await tempCache();
  const html = "<html><head></head><body>Editor</body></html>";
  await NodeFSP.writeFile(NodePath.join(cache.path, "index.html"), html);
  const packages = createLauncherPackages(cache.path, origin, [], Date.now, {
    resolveEdition: async () => ({
      dir: cache.path,
      id: "edition",
      handleRuntime: async () => new Response(html, { headers: { "Content-Type": "text/html" } }),
    }),
  });
  const page = async (id: string) => {
    const reply = await packages.serve(new Request("t3code-dev://" + id + ".artcraft.invalid/"));
    expect(reply.status).toBe(200);
    return reply.text();
  };
  try {
    const selector =
      "#presentation-slides-wrapper button[aria-busy]:has(> svg.lucide-arrow-right-from-line)";
    expect(await page("presenton")).toContain(
      `<style>${selector} { display: none !important; }</style></head>`,
    );
    expect(await page("openpencil")).not.toContain(selector);
  } finally {
    packages.close();
  }
});

it("keeps Presenton server files private and only lets its editor use the local service", async () => {
  await using cache = await tempCache();
  const guest = "t3code-dev://presenton.artcraft.invalid";
  await NodeFSP.writeFile(NodePath.join(cache.path, "server.js"), "private");
  const handleRuntime = vi.fn(async (request: Request) => {
    expect(request.headers.has(PRESENTON_FRAME_HEADER)).toBe(false);
    if (["/", "/app_data/uploads/example.html"].includes(new URL(request.url).pathname))
      return new Response("<html><body>Deck</body></html>", {
        headers: { "Content-Type": "text/html" },
      });
    return new Response("saved");
  });
  const packages = createLauncherPackages(cache.path, origin, [], Date.now, {
    resolveEdition: async () => ({ dir: cache.path, id: "edition", handleRuntime }),
  });
  try {
    const index = await packages.serve(new Request(guest + "/"));
    expect(await index.text()).toContain("<script>");
    expect(index.headers.get("content-security-policy")).toContain("frame-ancestors");
    expect((await packages.serve(new Request(guest + "/server.js"))).status).toBe(403);
    const url = guest + "/api/v1/presentation";
    for (const frameUrl of [guest + "/", "t3code-dev://openpencil.artcraft.invalid/"]) {
      const headers = presentonRequestGate.stamp({
        url,
        requestHeaders: { [PRESENTON_FRAME_HEADER]: "forged" },
        frame: { url: frameUrl },
      });
      const result = await packages.serve(
        new Request(url, { method: "POST", headers, body: "test" }),
      );
      expect(result.status).toBe(frameUrl === guest + "/" ? 200 : 403);
    }
    const upload = guest + "/app_data/uploads/example.html";
    const uploadHeaders = presentonRequestGate.stamp({
      url: upload,
      frame: { url: guest + "/" },
      requestHeaders: {},
    });
    expect((await packages.serve(new Request(upload, { headers: uploadHeaders }))).status).toBe(
      403,
    );
    expect(handleRuntime).toHaveBeenCalledTimes(3);
  } finally {
    packages.close();
  }
});

it("exposes active sha256 in status and updates same-version packages when the pinned digest changes", async () => {
  await using cache = await tempCache();
  const original = zip({ "index.html": '<canvas id="lightcraft_canvas"></canvas>original' });
  const patched = zip({ "index.html": '<canvas id="lightcraft_canvas"></canvas>patched' });
  const origPin = pin(original, "0.23.0");
  const patchedPin = pin(patched, "0.23.0");
  const app = { id: "lightcraft", web: origPin };
  let now = day;
  let blockUpgrade = true;
  const upgradeCalls: Array<{ automatic: boolean; from: string; to: string }> = [];
  const packages = createLauncherPackages(cache.path, origin, [app], () => now, {
    async onBeforeUpgrade({ automatic, from, to }) {
      upgradeCalls.push({ automatic, from: from.sha256, to: to.sha256 });
      if (blockUpgrade) throw new Error("Saved edits conflict with update");
    },
  });
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(original))
    .mockResolvedValueOnce(new Response(patched));
  try {
    await packages.ensure(app.id, "manual");
    expect(await packages.status(app.id)).toEqual({
      version: "0.23.0",
      sha256: origPin.sha256,
      canRollback: false,
    });

    // When mod replay fails on an automatic same-version update, keep the working app and skip the digest.
    app.web = patchedPin;
    now += 2 * day;
    const skipped = await packages.ensure(app.id, "daily", undefined, "0.23.0");
    expect(skipped.version).toBe("0.23.0");
    expect(await packages.status(app.id)).toEqual({
      version: "0.23.0",
      sha256: origPin.sha256,
      canRollback: false,
      skippedSha256: patchedPin.sha256,
    });
    expect(await (await packages.serve(new Request(skipped.url))).text()).toContain("original");
    expect(upgradeCalls).toEqual([
      { automatic: true, from: origPin.sha256, to: patchedPin.sha256 },
    ]);

    // A later automatic check honors skippedSha256 without re-downloading or re-running onBeforeUpgrade.
    now += 10 * day;
    await packages.ensure(app.id, "daily", undefined, "0.23.0");
    expect(download).toHaveBeenCalledTimes(2);
    expect(upgradeCalls).toHaveLength(1);

    // Once resolved, a fresh digest upgrades cleanly on a due scheduled check, keeps the previous
    // same-version archive for rollback, and skips the rolled-back digest on future scheduled checks.
    const patched2 = zip({ "index.html": '<canvas id="lightcraft_canvas"></canvas>patched-2' });
    const patched2Pin = pin(patched2, "0.23.0");
    app.web = patched2Pin;
    blockUpgrade = false;
    download.mockResolvedValueOnce(new Response(patched2));
    const upgraded = await packages.ensure(app.id, "daily", undefined, "0.23.0");
    expect(upgraded.version).toBe("0.23.0");
    expect(await packages.status(app.id)).toEqual({
      version: "0.23.0",
      sha256: patched2Pin.sha256,
      previousVersion: "0.23.0",
      previousSha256: origPin.sha256,
      canRollback: true,
    });
    expect(await (await packages.serve(new Request(upgraded.url))).text()).toContain("patched-2");
    await expect(
      NodeFSP.access(NodePath.join(cache.path, app.id, origPin.sha256 + ".zip")),
    ).resolves.toBeUndefined();

    // Rolling back verifies the expected sha256, restores the earlier same-version archive,
    // and records the rolled-back digest as skipped so scheduled updates do not reinstall it.
    await expect(packages.rollback(app.id, "0.23.0", "f".repeat(64))).rejects.toThrow(
      "No previous package version",
    );
    const rolledBack = await packages.rollback(app.id, "0.23.0", origPin.sha256);
    expect(rolledBack.version).toBe("0.23.0");
    expect(await (await packages.serve(new Request(rolledBack.url))).text()).toContain("original");
    expect(await packages.status(app.id)).toEqual({
      version: "0.23.0",
      sha256: origPin.sha256,
      canRollback: false,
      skippedSha256: patched2Pin.sha256,
    });

    now += 10 * day;
    const afterRollback = await packages.ensure(app.id, "daily", undefined, "0.23.0");
    expect(download).toHaveBeenCalledTimes(3);
    expect(await (await packages.serve(new Request(afterRollback.url))).text()).toContain(
      "original",
    );
    expect(await packages.status(app.id)).toEqual({
      version: "0.23.0",
      sha256: origPin.sha256,
      canRollback: false,
      skippedSha256: patched2Pin.sha256,
    });
  } finally {
    packages.close();
  }
});

it("prunes blocked same-version updates across restarts while keeping active, previous, and in-progress installs", async () => {
  await using cache = await tempCache();
  const v0 = zip({ "index.html": '<canvas id="lightcraft_canvas"></canvas>v0' });
  const active = zip({ "index.html": '<canvas id="lightcraft_canvas"></canvas>active' });
  const p1 = zip({ "index.html": '<canvas id="lightcraft_canvas"></canvas>patch-1' });
  const p2 = zip({ "index.html": '<canvas id="lightcraft_canvas"></canvas>patch-2' });
  const p3 = zip({ "index.html": '<canvas id="lightcraft_canvas"></canvas>patch-3' });
  const p4 = zip({ "index.html": '<canvas id="lightcraft_canvas"></canvas>patch-4' });
  const p5 = zip({ "index.html": '<canvas id="lightcraft_canvas"></canvas>patch-5' });
  const v0Pin = pin(v0, "0.23.0");
  const activePin = pin(active, "0.23.0");
  const patches = [
    { bytes: p1, release: pin(p1, "0.23.0") },
    { bytes: p2, release: pin(p2, "0.23.0") },
    { bytes: p3, release: pin(p3, "0.23.0") },
  ];
  const app = { id: "lightcraft", web: v0Pin };
  let now = day;
  let blockUpgrade = false;
  const makePackages = () =>
    createLauncherPackages(cache.path, origin, [app], () => now, {
      async onBeforeUpgrade() {
        if (blockUpgrade) throw new Error("Saved edits conflict with update");
      },
    });
  const listZips = async () =>
    (await NodeFSP.readdir(NodePath.join(cache.path, app.id)))
      .filter((name) => name.endsWith(".zip"))
      .toSorted();

  // 1. Single install with no previous package: 3 blocked same-version patches across restarts leave only 1 ZIP.
  {
    let packages = makePackages();
    using download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(v0));
    try {
      await packages.ensure(app.id, "manual");
      packages.close();

      blockUpgrade = true;
      for (const patch of patches) {
        app.web = patch.release;
        now += 2 * day;
        download.mockResolvedValueOnce(new Response(patch.bytes));
        packages = makePackages();
        const kept = await packages.ensure(app.id, "daily", undefined, "0.23.0");
        expect(kept.version).toBe("0.23.0");
        expect(await (await packages.serve(new Request(kept.url))).text()).toContain("v0");
        packages.close();
      }
      expect(await listZips()).toEqual([v0Pin.sha256 + ".zip"]);
    } finally {
      packages.close();
    }
  }

  // 2. With a retained previous package (Restore) and an active .tmp download: 3 blocked patches
  // across restarts keep only active + previous + live .tmp, and a newer manual block replaces an older one.
  {
    app.web = activePin;
    blockUpgrade = false;
    now += 2 * day;
    let packages = makePackages();
    using download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(active));
    const liveTemp = NodePath.join(
      cache.path,
      app.id,
      `download-${process.pid}-11111111-1111-4111-8111-111111111111.tmp`,
    );
    try {
      await packages.ensure(app.id, "now");
      await NodeFSP.writeFile(liveTemp, "in-progress");
      packages.close();

      blockUpgrade = true;
      for (const patch of patches) {
        app.web = patch.release;
        now += 2 * day;
        download.mockResolvedValueOnce(new Response(patch.bytes));
        packages = makePackages();
        await packages.ensure(app.id, "daily", undefined, "0.23.0");
        packages.close();
      }
      expect(await listZips()).toEqual(
        [activePin.sha256 + ".zip", v0Pin.sha256 + ".zip"].toSorted(),
      );
      await expect(NodeFSP.access(liveTemp)).resolves.toBeUndefined();

      packages = makePackages();
      expect(await packages.status(app.id)).toEqual({
        version: "0.23.0",
        sha256: activePin.sha256,
        previousVersion: "0.23.0",
        previousSha256: v0Pin.sha256,
        canRollback: true,
        skippedSha256: patches[2]!.release.sha256,
      });

      // Manual Check now keeps only the latest blocked download for retry and removes replaced ones.
      const p4Pin = pin(p4, "0.23.0");
      const p5Pin = pin(p5, "0.23.0");
      app.web = p4Pin;
      download.mockResolvedValueOnce(new Response(p4));
      await expect(packages.ensure(app.id, "now")).rejects.toThrow("Saved edits conflict");
      expect(await listZips()).toEqual(
        [activePin.sha256 + ".zip", v0Pin.sha256 + ".zip", p4Pin.sha256 + ".zip"].toSorted(),
      );

      app.web = p5Pin;
      download.mockResolvedValueOnce(new Response(p5));
      await expect(packages.ensure(app.id, "now")).rejects.toThrow("Saved edits conflict");
      expect(await listZips()).toEqual(
        [activePin.sha256 + ".zip", v0Pin.sha256 + ".zip", p5Pin.sha256 + ".zip"].toSorted(),
      );
      await expect(NodeFSP.access(liveTemp)).resolves.toBeUndefined();
    } finally {
      packages.close();
    }
  }
});

it("limits the host print bridge to supported editors and keeps the editor sandbox unchanged", async () => {
  await using cache = await tempCache();
  await NodeFSP.writeFile(NodePath.join(cache.path, "index.html"), "<body>editor</body>");
  const packages = createLauncherPackages(cache.path, origin, [], Date.now, {
    resolveEdition: async () => ({ dir: cache.path, id: "edition" }),
  });
  const expectedBasePolicy = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self' blob:",
    "img-src 'self' blob: data:",
    "worker-src 'self' blob:",
    "media-src 'self' blob: data:",
    "font-src 'self' data:",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${origin}`,
    "sandbox allow-scripts allow-same-origin allow-downloads",
  ].join("; ");

  try {
    for (const id of [
      "wordcraft",
      "gridcraft",
      "pdfcraft",
      "deckcraft",
      "figcraft",
      "photocraft",
      "openpencil",
      "excalidraw",
    ]) {
      const reply = await packages.serve(new Request(`t3code-dev://${id}.artcraft.invalid/`));
      expect(reply.status).toBe(200);
      expect(reply.headers.get("content-security-policy")).toBe(expectedBasePolicy);
      expect(reply.headers.get("content-security-policy")).not.toContain("allow-modals");
      const html = await reply.text();
      expect(html.includes("artcraft:print")).toBe(
        ["wordcraft", "gridcraft", "pdfcraft"].includes(id),
      );
    }

    const opendesign = await packages.serve(
      new Request("t3code-dev://opendesign.artcraft.invalid/"),
    );
    expect(opendesign.headers.get("content-security-policy")).toBe(
      expectedBasePolicy.replace("frame-src 'none'", "frame-src 'self' blob:"),
    );
    expect(await opendesign.text()).not.toContain("artcraft:print");
  } finally {
    packages.close();
  }
});

it("checks for browser mail without starting the editor and keeps its original storage", async () => {
  await using cache = await tempCache();
  const data = zip({
    "index.html": "<html><head><script>start()</script></head><body></body></html>",
  });
  const app = { id: "mailcraft", web: pin(data, "0.19.0") };
  using _download = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(data));
  const packages = createLauncherPackages(cache.path, origin, [app]);
  try {
    const probe = await packages.serve(
      new Request("t3code-dev://mailcraft.artcraft.invalid/browser-mailbox"),
    );
    expect(await probe.text()).toContain('localStorage.getItem("mailcraft.mailbox.v1") !== null');
    const { url } = await packages.ensure("mailcraft", "now");
    const normal = await (await packages.serve(new Request(url))).text();
    expect(normal).not.toContain('Object.defineProperty(window, "localStorage"');
  } finally {
    packages.close();
  }
});

it("keeps the cached 0.17.1 MailCraft export page available offline after a failed build", async () => {
  await using cache = await tempCache();
  const old = zip({ "index.html": "<html><head></head><body>old mailbox</body></html>" });
  const app = { id: "mailcraft", web: pin(old, "0.17.1") };
  using download = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(old))
    .mockRejectedValue(new Error("offline"));
  const installed = createLauncherPackages(cache.path, origin, [app]);
  await installed.ensure(app.id, "now");
  installed.close();
  app.web = pin(Buffer.from("new release"), "0.19.0");
  const packages = createLauncherPackages(cache.path, origin, [app]);
  try {
    const cached = await packages.ensure(app.id, "manual");
    expect(cached.version).toBe("0.17.1");
    const page = await (await packages.serve(new Request(cached.url))).text();
    expect(page).toContain("old mailbox");
    expect(page).toContain("agent-native:dirty");
    expect(download).toHaveBeenCalledTimes(1);
  } finally {
    packages.close();
  }
});

// @effect-diagnostics nodeBuiltinImport:off -- Unit tests exercise temp directories and a mock loopback bridge.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  APPFLOWY_BRIDGE,
  APPFLOWY_EDITION_BUNDLE_ID,
  APPFLOWY_RELEASE,
  createAppFlowyApp,
  type AppFlowyRunner,
} from "./AppFlowyApp.ts";

const cleanupDirs: string[] = [];

async function makeTempDir() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "appflowy-app-test-"));
  cleanupDirs.push(dir);
  return dir;
}

async function createFakeBundle(
  appPath: string,
  version: string = APPFLOWY_RELEASE.version,
  bundleId: string = APPFLOWY_RELEASE.bundleId,
) {
  await NodeFSP.mkdir(NodePath.join(appPath, "Contents", "MacOS"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(appPath, "Contents", "MacOS", "AppFlowy"), "#!/bin/sh\n", {
    mode: 0o755,
  });
  await NodeFSP.writeFile(
    NodePath.join(appPath, "Contents", "Info.plist"),
    `<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${bundleId}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>`,
  );
}

const PERSONAL_DOMAIN = APPFLOWY_RELEASE.bundleId;
const KEY = "flutter.kCloudType";

/** Stands in for macOS preferences so tests never touch the real defaults database. */
function fakeDefaults(initial: Record<string, Record<string, string>> = {}) {
  const store = new Map(
    Object.entries(initial).map(([domain, keys]) => [domain, new Map(Object.entries(keys))]),
  );
  const calls: string[][] = [];
  const failure = { read: undefined as string | undefined };
  const handle = (file: string, args: readonly string[]) => {
    if (file !== "/usr/bin/defaults") return undefined;
    calls.push([...args]);
    const [verb, domain, key] = args;
    if (verb === "read") {
      if (failure.read) {
        throw Object.assign(new Error("Command failed: /usr/bin/defaults read"), {
          stderr: failure.read + "\n",
        });
      }
      const value = store.get(domain!)?.get(key!);
      if (value === undefined) {
        throw new Error(`The domain/default pair of (${domain}, ${key}) does not exist`);
      }
      return { stdout: `${value}\n`, stderr: "" };
    }
    if (verb === "write") {
      const keys = store.get(domain!) ?? new Map<string, string>();
      keys.set(key!, args[4]!);
      store.set(domain!, keys);
    }
    if (verb === "delete") store.delete(domain!);
    return { stdout: "", stderr: "" };
  };
  const snapshot = () =>
    JSON.stringify(
      [...store].toSorted().map(([domain, keys]) => [domain, [...keys].toSorted()] as const),
    );
  const mutations = () => calls.filter((call) => call[0] !== "read");
  return { store, calls, failure, handle, snapshot, mutations };
}

/** A personal AppFlowy with an account and unrelated settings, plus one unrelated app. */
function personalPreferences() {
  return fakeDefaults({
    [PERSONAL_DOMAIN]: {
      [KEY]: "2",
      "flutter.windowSize": '{"width":900}',
      "flutter.io.appflowy.appflowy_flutter.path_location": "/Users/someone/AppFlowyData",
    },
    "com.example.unrelated": { sentinel: "keep" },
  });
}

function codesignOk(file: string) {
  return file === "/usr/bin/codesign"
    ? {
        stdout: "",
        stderr: `Identifier=${APPFLOWY_RELEASE.bundleId}\nTeamIdentifier=${APPFLOWY_RELEASE.teamId}\n`,
      }
    : undefined;
}

function makeRunner(overrides: Partial<AppFlowyRunner> = {}): AppFlowyRunner {
  const defaults = fakeDefaults();
  return {
    execFile: async (file, args) => {
      const handled = defaults.handle(file, args);
      if (handled) return handled;
      if (file === "/usr/bin/codesign" && args[0] === "-dv") {
        return {
          stdout: "",
          stderr: `Identifier=${APPFLOWY_RELEASE.bundleId}\nTeamIdentifier=${APPFLOWY_RELEASE.teamId}\n`,
        };
      }
      return { stdout: "", stderr: "" };
    },
    spawn: () => ({ pid: process.pid }),
    fetchImpl: async () => new Response("not mocked", { status: 500 }),
    systemSearchPaths: [],
    readyTimeoutMs: 20,
    ...overrides,
  };
}

async function startBridge(
  handler: (path: string, body: Record<string, unknown>) => Record<string, unknown>,
) {
  const received: Array<{ path: string; auth: string | undefined; body: Record<string, unknown> }> =
    [];
  const server = NodeHttp.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      received.push({ path: req.url ?? "", auth: req.headers.authorization, body });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(handler(req.url ?? "", body)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  return {
    port: address.port,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function writeDescriptor(
  root: string,
  port: number,
  modVersion: string = APPFLOWY_BRIDGE.version,
) {
  const runtime = NodePath.join(root, "profile", "runtime");
  await NodeFSP.mkdir(runtime, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(runtime, "bridge.json"),
    JSON.stringify({ pid: process.pid, port, token: "t".repeat(40), modVersion }),
  );
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    await NodeFSP.rm(cleanupDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

describe("AppFlowyApp", () => {
  it("keeps the official release identity (signer, source commit) only to recognize an old copy", () => {
    expect(APPFLOWY_RELEASE.teamId).toBe("VHB67HRSZG");
    expect(APPFLOWY_RELEASE.commit).toMatch(/^[a-f0-9]{40}$/);
    expect(APPFLOWY_RELEASE.license).toBe("AGPL-3.0");
  });

  it("is unsupported off Apple silicon and never launches", async () => {
    const root = await makeTempDir();
    const app = createAppFlowyApp(root, false, makeRunner());
    expect((await app.status()).supported).toBe(false);
    await expect(app.launch()).rejects.toThrow(/Apple silicon/);
    await expect(app.action("claim_pending_mentions")).rejects.toThrow(/Apple silicon/);
  });

  it("finds a verified system app and refuses one with the wrong signer", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "AppFlowy.app");
    await createFakeBundle(systemApp);
    const verified = createAppFlowyApp(
      NodePath.join(root, "a"),
      true,
      makeRunner({ systemSearchPaths: [systemApp] }),
    );
    expect(await verified.status()).toMatchObject({
      installed: true,
      source: "system",
      verified: true,
      teamId: APPFLOWY_RELEASE.teamId,
      assistantAvailable: false,
    });

    const forged = createAppFlowyApp(
      NodePath.join(root, "b"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) =>
          file === "/usr/bin/codesign" && args[0] === "-dv"
            ? {
                stdout: "",
                stderr: `Identifier=${APPFLOWY_RELEASE.bundleId}\nTeamIdentifier=EVIL000000\n`,
              }
            : { stdout: "", stderr: "" },
      }),
    );
    expect(await forged.status()).toMatchObject({ installed: false, verified: false });
    await expect(forged.launch()).rejects.toThrow(/Build AppFlowy on this Mac/);
  });

  it("never launches the official release, and never reads or writes preferences to try", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "AppFlowy.app");
    await createFakeBundle(systemApp);
    const personal = personalPreferences();
    const before = personal.snapshot();
    let spawns = 0;
    const app = createAppFlowyApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) =>
          personal.handle(file, args) ?? codesignOk(file) ?? { stdout: "", stderr: "" },
        spawn: () => {
          spawns += 1;
          return { pid: 1 };
        },
      }),
    );
    expect(await app.status()).toMatchObject({ installed: true, source: "system", verified: true });
    await expect(app.launch()).rejects.toThrow(/official AppFlowy privately/);
    await expect(app.launch({ assistantEnabled: true })).rejects.toThrow(/official AppFlowy/);
    expect(spawns).toBe(0);
    expect(personal.calls).toEqual([]);
    expect(personal.snapshot()).toBe(before);
    // The signed bundle is never written to.
    expect(await NodeFSP.readdir(NodePath.join(systemApp, "Contents"))).toEqual([
      "Info.plist",
      "MacOS",
    ]);
  });

  it("status, launch attempt and remove leave every preference domain byte-identical", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "AppFlowy.app");
    await createFakeBundle(systemApp);
    const data = NodePath.join(root, "data");
    const personal = personalPreferences();
    const before = personal.snapshot();
    const app = createAppFlowyApp(
      data,
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) =>
          personal.handle(file, args) ?? codesignOk(file) ?? { stdout: "", stderr: "" },
      }),
    );
    expect((await app.status()).source).toBe("system");
    await app.launch().catch(() => {});
    const pages = NodePath.join(data, "profile", "home", "Library", "Application Support");
    await NodeFSP.mkdir(pages, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(pages, "note.md"), "my page");

    // A personal account created later, between install and remove, is not disturbed either.
    personal.store.get(PERSONAL_DOMAIN)!.set("flutter.kCloudType", "3");
    personal.store.get(PERSONAL_DOMAIN)!.set("flutter.later", "personal-account");
    const withLaterAccount = personal.snapshot();
    expect(withLaterAccount).not.toBe(before);

    await app.remove();
    expect(personal.calls).toEqual([]);
    expect(personal.snapshot()).toBe(withLaterAccount);
    expect(await NodeFSP.readFile(NodePath.join(pages, "note.md"), "utf8")).toBe("my page");
    expect(await NodeFSP.stat(systemApp).then(() => true)).toBe(true);
  });

  it("does not store a list of domains, and ignores one left in older or tampered state", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "AppFlowy.app");
    await createFakeBundle(systemApp);
    const fresh = NodePath.join(root, "fresh");
    const freshApp = createAppFlowyApp(fresh, true, makeRunner({ systemSearchPaths: [systemApp] }));
    await freshApp.setAssistant(true);
    const saved = JSON.parse(await NodeFSP.readFile(NodePath.join(fresh, "state.json"), "utf8"));
    expect(Object.keys(saved)).not.toContain("seededDomains");

    const poisonedStates = [
      { assistantEnabled: true, seededDomains: [PERSONAL_DOMAIN] },
      { seededDomains: ["NSGlobalDomain", "-g", "", "com.example.unrelated", "../escape"] },
      { seededDomains: PERSONAL_DOMAIN },
      { seededDomains: [42, null, { domain: PERSONAL_DOMAIN }] },
      "not json at all {",
      [],
    ];
    for (const [index, state] of poisonedStates.entries()) {
      const dir = NodePath.join(root, `poisoned-${index}`);
      await NodeFSP.mkdir(dir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(dir, "state.json"),
        typeof state === "string" ? state : JSON.stringify(state),
      );
      const note = NodePath.join(dir, "profile", "home", "note.md");
      await NodeFSP.mkdir(NodePath.dirname(note), { recursive: true });
      await NodeFSP.writeFile(note, "my page");
      const personal = personalPreferences();
      const before = personal.snapshot();
      const app = createAppFlowyApp(
        dir,
        true,
        makeRunner({
          systemSearchPaths: [systemApp],
          execFile: async (file, args) =>
            personal.handle(file, args) ?? codesignOk(file) ?? { stdout: "", stderr: "" },
        }),
      );
      await app.remove();
      expect(personal.calls, `state ${index}`).toEqual([]);
      expect(personal.snapshot(), `state ${index}`).toBe(before);
      expect(await NodeFSP.readFile(note, "utf8")).toBe("my page");
      await expect(NodeFSP.stat(NodePath.join(dir, "state.json"))).rejects.toThrow();
    }
  });

  it("limits selection to the opted-in edition with matching launch and bridge records", async () => {
    const root = await makeTempDir();
    const appPath = NodePath.join(root, "edition", "AppFlowy.app");
    await createFakeBundle(appPath, "0.15.3", APPFLOWY_EDITION_BUNDLE_ID);
    let executable = "/Applications/AppFlowy.app/Contents/MacOS/AppFlowy";
    const app = createAppFlowyApp(
      root,
      true,
      makeRunner({
        edition: async () => ({ appPath }),
        execFile: async () => ({ stdout: executable, stderr: "" }),
      }),
    );
    await writeDescriptor(root, 5500);
    const file = NodePath.join(root, "profile", "runtime", "app.pid");
    await NodeFSP.writeFile(file, String(process.pid));
    expect(await app.selectionPid()).toBeUndefined();
    await NodeFSP.writeFile(
      NodePath.join(root, "state.json"),
      JSON.stringify({ assistantEnabled: true }),
    );
    expect(await app.selectionPid()).toBeUndefined();
    executable = NodePath.join(appPath, "Contents", "MacOS", "AppFlowy");
    expect(await app.selectionPid()).toBe(process.pid);
    await NodeFSP.writeFile(file, String(process.pid + 1));
    expect(await app.selectionPid()).toBeUndefined();
  });

  it("starts the bridge for mentions alone and preserves export on disable", async () => {
    const root = await makeTempDir();
    const appPath = NodePath.join(root, "AppFlowy.app");
    await createFakeBundle(appPath, "0.15.3", APPFLOWY_EDITION_BUNDLE_ID);
    let mentions = false;
    const environments: NodeJS.ProcessEnv[] = [];
    const app = createAppFlowyApp(
      root,
      true,
      makeRunner({
        edition: async () => ({ appPath, markdown: true, mentions }),
        spawn: (_file, _args, env) => {
          environments.push(env);
          return { pid: 1 };
        },
      }),
    );
    await expect(app.setMentions(true)).rejects.toThrow(/Get Agent mentions/);
    mentions = true;
    await app.setMarkdown(true);
    await app.setMentions(true);
    expect(await app.launch()).toMatchObject({ assistantEnabled: false, mentionsEnabled: true });
    expect(environments[0]?.AGENT_NATIVE_APPFLOWY_MENTIONS).toBe("1");
    expect(environments[0]?.AGENT_NATIVE_APPFLOWY_TOOLBAR).toBeUndefined();
    expect(environments[0]?.AGENT_NATIVE_APPFLOWY_TOKEN).toBeTruthy();
    await app.setMentions(false);
    await app.launch();
    expect(environments[1]?.AGENT_NATIVE_APPFLOWY_TOKEN).toBeUndefined();
    expect(environments[1]?.AGENT_NATIVE_APPFLOWY_MENTIONS).toBeUndefined();
    expect(environments[1]?.AGENT_NATIVE_APPFLOWY_MARKDOWN).toBe("1");
  });

  it("only enables export on a matching edition, independently of the assistant", async () => {
    const root = await makeTempDir();
    const appPath = NodePath.join(root, "AppFlowy.app");
    await createFakeBundle(appPath, "0.15.3", APPFLOWY_EDITION_BUNDLE_ID);
    let markdown = false;
    const environments: NodeJS.ProcessEnv[] = [];
    const runner = makeRunner({
      edition: async () => ({ appPath, markdown }),
      spawn: (_file, _args, env) => {
        environments.push(env);
        return { pid: 1 };
      },
    });
    const app = createAppFlowyApp(root, true, runner);
    await expect(app.setMarkdown(true)).rejects.toThrow(/Get Export Markdown/);
    markdown = true;
    expect((await app.status()).markdownEnabled).toBe(false);
    await app.setMarkdown(true);
    const restarted = createAppFlowyApp(root, true, runner);
    expect((await restarted.launch()).markdownEnabled).toBe(true);
    expect(environments[0]?.AGENT_NATIVE_APPFLOWY_MARKDOWN).toBe("1");
    expect(environments[0]?.AGENT_NATIVE_APPFLOWY_TOKEN).toBeUndefined();
    await restarted.setAssistant(true);
    expect(await restarted.setMarkdown(false)).toMatchObject({
      assistantEnabled: true,
      markdownEnabled: false,
    });
    await restarted.launch();
    expect(environments[1]?.AGENT_NATIVE_APPFLOWY_MARKDOWN).toBeUndefined();
    expect(environments[1]?.AGENT_NATIVE_APPFLOWY_TOKEN).toBeTruthy();
  });

  it("launches a kept source edition under its own bundle id with an opt-in bridge", async () => {
    const root = await makeTempDir();
    const edition = NodePath.join(root, "edition", "AppFlowy.app");
    await createFakeBundle(edition, "0.15.3", APPFLOWY_EDITION_BUNDLE_ID);
    const spawned: Array<{ env: NodeJS.ProcessEnv; args: readonly string[] }> = [];
    const defaults = personalPreferences();
    defaults.store.set(APPFLOWY_EDITION_BUNDLE_ID, new Map([["flutter.windowSize", "kept"]]));
    const personalBefore = JSON.stringify([...defaults.store.get(PERSONAL_DOMAIN)!].toSorted());
    const app = createAppFlowyApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        edition: async () => ({ appPath: edition }),
        execFile: async (file, args) => defaults.handle(file, args) ?? { stdout: "", stderr: "" },
        spawn: (_file, args, env) => {
          spawned.push({ env, args });
          return { pid: 1 };
        },
      }),
    );
    expect(await app.status()).toMatchObject({
      source: "edition",
      installed: true,
      verified: false,
      assistantAvailable: true,
    });
    await app.launch({ assistantEnabled: true });
    expect(spawned[0]?.args).toEqual([]);
    expect(spawned[0]?.env.AGENT_NATIVE_APPFLOWY_TOKEN).toMatch(/^[a-f0-9]{64}$/);
    expect(spawned[0]?.env.AGENT_NATIVE_APPFLOWY_BRIDGE_FILE).toBe(
      NodePath.join(root, "data", "profile", "runtime", "bridge.json"),
    );
    // Only the edition's own domain is written, and only that one key; nothing else is changed.
    expect(defaults.mutations()).toEqual([
      ["write", APPFLOWY_EDITION_BUNDLE_ID, KEY, "-string", "0"],
    ]);
    expect(defaults.store.get(APPFLOWY_EDITION_BUNDLE_ID)).toEqual(
      new Map([
        ["flutter.windowSize", "kept"],
        [KEY, "0"],
      ]),
    );
    expect(JSON.stringify([...defaults.store.get(PERSONAL_DOMAIN)!].toSorted())).toBe(
      personalBefore,
    );
    expect(defaults.store.get("com.example.unrelated")?.get("sentinel")).toBe("keep");
    await expect(app.launch({ preview: true })).rejects.toThrow(/preview/);

    // A second launch finds local mode already set and writes nothing; Remove leaves the domain alone.
    const afterFirst = defaults.snapshot();
    const writesAfterFirst = defaults.mutations().length;
    await app.launch();
    await app.remove();
    expect(defaults.mutations()).toHaveLength(writesAfterFirst);
    expect(defaults.snapshot()).toBe(afterFirst);
  });

  it.each([
    `Error: Domain '${APPFLOWY_EDITION_BUNDLE_ID}' not found.`,
    `Error: Could not find key '${KEY}' in domain '${APPFLOWY_EDITION_BUNDLE_ID}'.`,
  ])("initializes local mode once on retry after defaults reports %s", async (missing) => {
    const root = await makeTempDir();
    const edition = NodePath.join(root, "edition", "AppFlowy.app");
    await createFakeBundle(edition, "0.15.3", APPFLOWY_EDITION_BUNDLE_ID);
    const defaults = personalPreferences();
    let spawns = 0;
    const app = createAppFlowyApp(
      root,
      true,
      makeRunner({
        edition: async () => ({ appPath: edition }),
        execFile: async (file, args) => defaults.handle(file, args) ?? { stdout: "", stderr: "" },
        spawn: () => {
          spawns += 1;
          return { pid: 1 };
        },
      }),
    );
    defaults.failure.read = "Operation not permitted";
    await expect(app.launch()).rejects.toThrow(/Could not read/);
    expect(defaults.mutations()).toEqual([]);
    expect(spawns).toBe(0);

    defaults.failure.read = missing;
    await app.launch();
    defaults.failure.read = undefined;
    await app.launch();
    expect(spawns).toBe(2);
    expect(defaults.mutations()).toEqual([
      ["write", APPFLOWY_EDITION_BUNDLE_ID, KEY, "-string", "0"],
    ]);
  });

  it("stops an edition launch when its settings are unreadable or already hold an account", async () => {
    const root = await makeTempDir();
    const edition = NodePath.join(root, "edition", "AppFlowy.app");
    await createFakeBundle(edition, "0.15.3", APPFLOWY_EDITION_BUNDLE_ID);
    let spawns = 0;
    const build = (defaults: ReturnType<typeof fakeDefaults>, name: string) =>
      createAppFlowyApp(
        NodePath.join(root, name),
        true,
        makeRunner({
          edition: async () => ({ appPath: edition }),
          execFile: async (file, args) => defaults.handle(file, args) ?? { stdout: "", stderr: "" },
          spawn: () => {
            spawns += 1;
            return { pid: 1 };
          },
        }),
      );

    const unreadable = personalPreferences();
    const unreadableBefore = unreadable.snapshot();
    const app = build(unreadable, "a");
    for (const diagnostic of [
      "Operation not permitted",
      `Error: Domain '${PERSONAL_DOMAIN}' not found.`,
      `Error: Could not find key 'other' in domain '${APPFLOWY_EDITION_BUNDLE_ID}'.`,
      "The preferences directory does not exist",
    ]) {
      unreadable.failure.read = diagnostic;
      await expect(app.launch()).rejects.toThrow(/Could not read/);
      expect(unreadable.mutations()).toEqual([]);
      expect(unreadable.snapshot()).toBe(unreadableBefore);
    }

    const withAccount = fakeDefaults({ [APPFLOWY_EDITION_BUNDLE_ID]: { [KEY]: "2" } });
    await expect(build(withAccount, "b").launch()).rejects.toThrow(
      /already set up with an account/,
    );
    expect(withAccount.mutations()).toEqual([]);
    expect(withAccount.store.get(APPFLOWY_EDITION_BUNDLE_ID)?.get(KEY)).toBe("2");
    expect(spawns).toBe(0);
  });

  it("reads status and forwards only allow-listed actions through the verified bridge", async () => {
    const root = await makeTempDir();
    const bridge = await startBridge((path, body) =>
      path === "/health"
        ? { ok: true, modVersion: APPFLOWY_BRIDGE.version, pendingMentionCount: 1, assistants: [] }
        : { ok: true, echoed: body.action },
    );
    try {
      const data = NodePath.join(root, "data");
      await writeDescriptor(data, bridge.port);
      const app = createAppFlowyApp(data, true, makeRunner({ fetchImpl: fetch }));
      await app.setAssistant(true);
      expect(await app.status()).toMatchObject({
        running: true,
        bridge: { pendingMentionCount: 1 },
      });
      expect(await app.action("claim_pending_mentions")).toMatchObject({
        echoed: "claim_pending_mentions",
      });
      expect(bridge.received.at(-1)?.auth).toBe(`Bearer ${"t".repeat(40)}`);
      await expect(app.action("read_page")).rejects.toThrow(/not available/);
      await expect(app.action("execute")).rejects.toThrow(/not available/);
      expect(bridge.received.some((entry) => entry.body.action === "read_page")).toBe(false);
    } finally {
      await bridge.close();
    }
  });

  it("ignores a bridge from another version", async () => {
    const root = await makeTempDir();
    const bridge = await startBridge(() => ({ ok: true, modVersion: "0.0.1" }));
    try {
      const data = NodePath.join(root, "data");
      await writeDescriptor(data, bridge.port, "0.0.1");
      const app = createAppFlowyApp(data, true, makeRunner({ fetchImpl: fetch }));
      await app.setAssistant(true);
      expect((await app.status()).running).toBe(false);
      expect(bridge.received).toHaveLength(0);
      await expect(app.action("claim_pending_mentions")).rejects.toThrow(/not connected/);
    } finally {
      await bridge.close();
    }
  });

  it("remove keeps the user's pages", async () => {
    const root = await makeTempDir();
    const data = NodePath.join(root, "data");
    await createFakeBundle(NodePath.join(data, "AppFlowy.app"));
    const pages = NodePath.join(data, "profile", "home", "Library", "Application Support");
    await NodeFSP.mkdir(pages, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(pages, "note.md"), "my page");
    const app = createAppFlowyApp(data, true, makeRunner());
    expect((await app.status()).installed).toBe(true);
    await app.remove();
    expect((await app.status()).installed).toBe(false);
    expect(await NodeFSP.readFile(NodePath.join(pages, "note.md"), "utf8")).toBe("my page");
  });

  it("shows a copy installed by an earlier version as legacy, removes only that, and keeps the edition", async () => {
    const root = await makeTempDir();
    const data = NodePath.join(root, "data");
    const systemApp = NodePath.join(root, "System", "AppFlowy.app");
    const edition = NodePath.join(root, "edition", "AppFlowy.app");
    await createFakeBundle(NodePath.join(data, "AppFlowy.app"));
    await createFakeBundle(systemApp);
    await createFakeBundle(edition, "0.15.3", APPFLOWY_EDITION_BUNDLE_ID);
    const personal = personalPreferences();
    const before = personal.snapshot();
    const app = createAppFlowyApp(
      data,
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        edition: async () => ({ appPath: edition }),
        execFile: async (file, args) =>
          personal.handle(file, args) ?? codesignOk(file) ?? { stdout: "", stderr: "" },
      }),
    );
    // The edition is what Launch opens; the old copy is still reported so it can be removed.
    expect(await app.status()).toMatchObject({ source: "edition", legacyManaged: true });

    const settings = NodePath.join(data, "state.json");
    await NodeFSP.writeFile(settings, JSON.stringify({ assistantEnabled: true }));
    await app.removeLegacy();
    expect(await NodeFSP.readFile(settings, "utf8")).toBe(
      JSON.stringify({ assistantEnabled: true }),
    );
    expect(await app.status()).toMatchObject({ source: "edition", legacyManaged: false });
    await expect(NodeFSP.stat(NodePath.join(data, "AppFlowy.app"))).rejects.toThrow();
    expect(await NodeFSP.stat(edition).then(() => true)).toBe(true);
    expect(await NodeFSP.stat(systemApp).then(() => true)).toBe(true);
    expect(personal.calls).toEqual([]);
    expect(personal.snapshot()).toBe(before);
  });

  it("never reports a copy in Applications as removable or launchable", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "System", "AppFlowy.app");
    await createFakeBundle(systemApp);
    const app = createAppFlowyApp(
      NodePath.join(root, "data"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file) => codesignOk(file) ?? { stdout: "", stderr: "" },
      }),
    );
    expect(await app.status()).toMatchObject({ source: "system", legacyManaged: false });
    await expect(app.launch()).rejects.toThrow(/official AppFlowy privately/);
    await app.remove();
    expect(await NodeFSP.stat(systemApp).then(() => true)).toBe(true);
  });
});

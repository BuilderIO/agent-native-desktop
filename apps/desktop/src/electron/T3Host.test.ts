// oxlint-disable effecttsgo/node-builtin-import -- Validate atomic staging and cancellation with a real temporary install directory.
import * as NodeSqlite from "node:sqlite";
import { localModWorkActive } from "./LocalModActivity.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it, vi } from "vite-plus/test";
import { downloadErrors } from "@agent-native/shell/storeDownload";
import { fetchStoreDownload } from "./StoreDownload.ts";
import {
  createT3Host,
  configureFirstLaunch,
  sanitizeT3Output,
  T3LaunchError,
  type T3RuntimeSpec,
} from "./T3Host.ts";

vi.mock("node:os", { spy: true });

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    autoUpdater: new EventEmitter(),
    net: { fetch: vi.fn() },
    dialog: { showMessageBox: vi.fn() },
  };
});

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

async function makeRuntimeTarball(
  dir: string,
  version: string,
  options?: { crashOnBoot?: boolean; profileLock?: boolean; checkHomes?: boolean },
): Promise<{ tarball: Buffer; spec: T3RuntimeSpec }> {
  const pkgDir = NodePath.join(dir, `t3-${version}`);
  await NodeFSP.mkdir(NodePath.join(pkgDir, "client"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(pkgDir, "node_modules"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(pkgDir, "resource-monitor"), { recursive: true });
  const script = options?.crashOnBoot
    ? "#!/bin/sh\necho 'boom' >&2\nexit 1\n"
    : [
        "#!/bin/sh",
        ...(options?.profileLock
          ? [
              'LOCK="$T3CODE_HOME/userdata.lock"',
              'mkdir -p "$T3CODE_HOME"',
              'if ! mkdir "$LOCK" 2>/dev/null; then',
              '  echo "ServerAlreadyRunningError: A T3 Code server already owns $T3CODE_HOME/userdata. token=secret-pairing-value" >&2',
              "  exit 78",
              "fi",
              `trap 'rmdir "$LOCK"; exit 0' TERM INT`,
              'mkdir -p "$T3CODE_HOME/userdata"',
              'exec 3>>"$T3CODE_HOME/userdata/server-owner.sqlite"',
              `printf '{"version":1,"pid":%s,"port":%s,"origin":"http://127.0.0.1:%s","ownerId":"test-%s"}' "$$" "$6" "$6" "$$" > "$T3CODE_HOME/userdata/server-runtime.json"`,
              // The detached fixture closes the parent's pipe only after taking the lock.
              'if [ "$T3_TEST_DETACHED" = 1 ]; then exec >/dev/null; fi',
            ]
          : []),
        ...(options?.checkHomes
          ? [
              'test "$AGENT_NATIVE_PROFILE_ROOT" = "$HOME" || exit 72',
              'test "$CODEX_HOME" = "$HOME/.codex" && test -d "$CODEX_HOME" || exit 70',
              'test "$CLAUDE_CONFIG_DIR" = "$HOME/.claude" && test -d "$CLAUDE_CONFIG_DIR" || exit 71',
            ]
          : []),
        'PORT=""',
        'while [ "$#" -gt 0 ]; do',
        '  if [ "$1" = "--port" ]; then PORT="$2"; shift 2; continue; fi',
        "  shift",
        "done",
        'if grep -q "kept-mod" "$(dirname "$0")/client/index.html" 2>/dev/null; then CLIENT_TAG="kept"; else CLIENT_TAG="stock"; fi',
        `printf 'Pairing URL: http://127.0.0.1:%s/pair#token=${version}-%s\\n' "$PORT" "$CLIENT_TAG"`,
        ...(options?.profileLock ? [] : ["trap 'exit 0' TERM INT"]),
        "while true; do sleep 0.1; done",
        "",
      ].join("\n");
  const execPath = NodePath.join(pkgDir, "t3");
  const clientPath = NodePath.join(pkgDir, "client", "index.html");
  await NodeFSP.writeFile(execPath, script, { mode: 0o755 });
  await NodeFSP.writeFile(clientPath, `<!doctype html><title>${version}</title>`);
  const tarPath = NodePath.join(dir, `t3-${version}.tar.gz`);
  await execFile("/usr/bin/tar", ["-czf", tarPath, "-C", dir, `t3-${version}`]);
  const tarball = await NodeFSP.readFile(tarPath);
  return {
    tarball,
    spec: {
      version,
      archive: `https://example.org/t3-${version}-darwin-arm64.tar.gz`,
      archiveHash: NodeCrypto.createHash("sha256").update(tarball).digest("hex"),
      executableHash: NodeCrypto.createHash("sha256").update(script).digest("hex"),
      clientHash: NodeCrypto.createHash("sha256")
        .update(`<!doctype html><title>${version}</title>`)
        .digest("hex"),
    },
  };
}

async function fixture() {
  const root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-host-test-"));
  const platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  const architecture = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("arm64");
  const download = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", download);
  const host = createT3Host(root.path);
  return {
    host,
    root: root.path,
    download,
    async [Symbol.asyncDispose]() {
      await host.stop();
      vi.unstubAllGlobals();
      platform.mockRestore();
      architecture.mockRestore();
      await root.remove();
    },
  };
}

it("rejects unbuilt replacements and never publishes a corrupt runtime", async () => {
  await using test = await fixture();
  await expect(test.host.open(test.root)).rejects.toThrow("built T3");
  expect(test.download).not.toHaveBeenCalled();
  test.download.mockResolvedValueOnce(new Response("not a release"));
  await expect(test.host.open()).rejects.toThrow("SHA-256");
  expect(await NodeFSP.readdir(NodePath.join(test.root, "runtime"))).toEqual([]);
});

it("checks the extracted client before publishing the runtime", async () => {
  await using test = await fixture();
  const { spec, tarball } = await makeRuntimeTarball(test.root, "0.1.30");
  const host = createT3Host(test.root, { ...spec, clientHash: "0".repeat(64) });
  test.download.mockResolvedValueOnce(new Response(new Uint8Array(tarball)));
  try {
    await expect(host.open()).rejects.toThrow("SHA-256");
    expect(await NodeFSP.readdir(NodePath.join(test.root, "runtime"))).toEqual([]);
  } finally {
    await host.stop();
  }
});

it("runs an edition's changed server with Node beside the release's packages", async () => {
  await using test = await fixture();
  const { spec, tarball } = await makeRuntimeTarball(test.root, "0.1.34");
  const client = NodePath.join(test.root, "edition", "dist");
  const server = NodePath.join(test.root, "edition", "server");
  await NodeFSP.mkdir(client, { recursive: true });
  await NodeFSP.mkdir(server);
  await NodeFSP.writeFile(NodePath.join(client, "index.html"), "kept-mod");
  await NodeFSP.writeFile(
    NodePath.join(server, "bin.mjs"),
    `const port = process.argv[process.argv.indexOf("--port") + 1];
console.log("Pairing URL: http://127.0.0.1:" + port + "/pair#token=modded-server");
setInterval(() => {}, 1000);
`,
  );
  const host = createT3Host(test.root, spec);
  try {
    test.download.mockResolvedValueOnce(new Response(new Uint8Array(tarball)));
    await expect(host.open(client)).resolves.toContain("#token=modded-server");
    await host.stop();
    await expect(host.open()).resolves.toContain("#token=0.1.34");
  } finally {
    await host.stop();
  }
});

it("repairs a damaged install on retry without replacing it on failed download or losing a draft", async () => {
  await using test = await fixture();
  const { spec, tarball } = await makeRuntimeTarball(test.root, "0.1.31");
  const runtime = NodePath.join(test.root, "runtime", spec.version);
  const client = NodePath.join(runtime, "client", "index.html");
  const draft = NodePath.join(test.root, "Workspace", "draft.txt");
  const host = createT3Host(test.root, spec);
  try {
    test.download.mockResolvedValueOnce(new Response(new Uint8Array(tarball)));
    await host.open();
    await host.stop();
    await NodeFSP.writeFile(draft, "unsent");
    const original = await NodeFSP.readFile(client, "utf8");
    await NodeFSP.writeFile(client, "damaged");
    test.download.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(host.open()).rejects.toThrow("503");
    expect(await NodeFSP.readFile(client, "utf8")).toBe("damaged");
    test.download.mockResolvedValueOnce(new Response(new Uint8Array(tarball)));
    await host.open();
    expect(host.activeVersion()).toBe(spec.version);
    expect(await NodeFSP.readFile(client, "utf8")).toBe(original);
    expect(await NodeFSP.readFile(draft, "utf8")).toBe("unsent");
    expect(test.download).toHaveBeenCalledTimes(3);
  } finally {
    await host.stop();
  }
});

it("removes only the embedded runtime on uninstall and can install again", async () => {
  await using test = await fixture();
  const { spec, tarball } = await makeRuntimeTarball(test.root, "0.1.33");
  const host = createT3Host(test.root, spec);
  const runtime = NodePath.join(test.root, "runtime");
  const draft = NodePath.join(test.root, "Workspace", "draft.txt");
  const data = NodePath.join(test.root, "profile", "history");
  test.download.mockResolvedValueOnce(new Response(new Uint8Array(tarball)));
  try {
    await host.open();
    await expect(host.removeRuntime()).rejects.toThrow("still running");
  } finally {
    await host.stop();
  }
  await NodeFSP.writeFile(draft, "unsent");
  await NodeFSP.writeFile(data, "chats");
  const neighbor = NodePath.join(runtime, "unrelated");
  await NodeFSP.mkdir(neighbor);
  await NodeFSP.writeFile(NodePath.join(neighbor, "note"), "kept");
  expect(await NodeFSP.readdir(runtime)).toContain(spec.version);
  await host.removeRuntime();
  await host.removeRuntime();
  await expect(NodeFSP.stat(NodePath.join(runtime, spec.version))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(NodeFSP.stat(NodePath.join(runtime, "installed.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await NodeFSP.readFile(draft, "utf8")).toBe("unsent");
  expect(await NodeFSP.readFile(data, "utf8")).toBe("chats");
  expect(await NodeFSP.readFile(NodePath.join(neighbor, "note"), "utf8")).toBe("kept");
  test.download.mockResolvedValueOnce(new Response(new Uint8Array(tarball)));
  expect(await host.install(new AbortController().signal, () => {})).toBe(spec.version);
  expect(test.download).toHaveBeenCalledTimes(2);
  const moved = NodePath.join(test.root, "moved");
  await NodeFSP.rename(runtime, moved);
  await NodeFSP.symlink(moved, runtime, "dir");
  await expect(host.removeRuntime()).rejects.toThrow();
  expect((await NodeFSP.stat(NodePath.join(moved, spec.version, "t3"))).isFile()).toBe(true);
});

it("reclaims only interrupted staging directories whose owner has exited before retry", async () => {
  await using test = await fixture();
  const base = NodePath.join(test.root, "runtime");
  const keep = [`.install-${process.pid}-sF003b`, ".install-xY4389", ".install-2147483647-notes"];
  for (const name of [".install-2147483647-Ab123C", ...keep]) {
    await NodeFSP.mkdir(NodePath.join(base, name), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(base, name, "release.tar.gz"), "partial");
  }
  test.download.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(test.host.open()).rejects.toThrow("503");
  expect((await NodeFSP.readdir(base)).sort()).toEqual(keep.sort());
});

it("cancels a background T3 Get during transfer, then verifies and reuses the retry without launching", async () => {
  await using test = await fixture();
  const { spec, tarball } = await makeRuntimeTarball(test.root, "0.1.32");
  const host = createT3Host(test.root, spec);
  const runtime = NodePath.join(test.root, "runtime");
  const old = NodePath.join(runtime, "older");
  await NodeFSP.mkdir(old, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(old, "client"), "kept");
  const controller = new AbortController();
  const pulling = Promise.withResolvers<void>();
  const publish = vi.fn();
  test.download.mockResolvedValueOnce(
    new Response(
      new ReadableStream<Uint8Array>({
        start(stream) {
          stream.enqueue(new Uint8Array(tarball.subarray(0, 64)));
        },
        pull() {
          pulling.resolve();
        },
      }),
    ),
  );
  const job = host.install(controller.signal, publish);
  await pulling.promise;
  controller.abort();
  await expect(job).rejects.toThrow();
  expect(test.download.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(publish).not.toHaveBeenCalled();
  expect(await NodeFSP.readdir(runtime)).toEqual(["older"]);
  test.download.mockResolvedValueOnce(new Response(new Uint8Array(tarball)));
  const retry = new AbortController();
  expect(await host.install(retry.signal, publish)).toBe(spec.version);
  expect(await host.install(retry.signal, publish)).toBe(spec.version);
  expect(test.download).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(host.activeVersion()).toBeUndefined();
  expect(await NodeFSP.readFile(NodePath.join(old, "client"), "utf8")).toBe("kept");
  expect((await NodeFSP.readdir(runtime)).sort()).toEqual([spec.version, "older"]);
});

it("aborts installation and all queued opens on stop, then allows a fresh open", async () => {
  await using test = await fixture();
  const started = Promise.withResolvers<void>();
  test.download.mockImplementationOnce(
    (_, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("download aborted")), {
          once: true,
        });
        started.resolve();
      }),
  );
  const opens = Promise.allSettled([test.host.open(), test.host.open()]);
  await started.promise;
  await test.host.stop();
  expect((await opens).map((result) => result.status)).toEqual(["rejected", "rejected"]);
  expect(test.download).toHaveBeenCalledTimes(1);
  expect(await NodeFSP.readdir(NodePath.join(test.root, "runtime"))).toEqual([]);
  test.download.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(test.host.open()).rejects.toThrow("503");
  expect(test.download).toHaveBeenCalledTimes(2);
});

it.each(["profile root", "isolated launcher", "isolated proof"])(
  "keeps provider homes inside the guest on cold open with %s",
  async (mode) => {
    await using test = await fixture();
    const runtime = await makeRuntimeTarball(test.root, "0.1.16", { checkHomes: true });
    const host = createT3Host(test.root, runtime.spec);
    const profile = NodePath.join(test.root, "profile");
    const file = NodePath.join(profile, "userdata", "settings.json");
    using account = vi.spyOn(NodeOS, "userInfo").mockImplementation(() => {
      throw new Error("Unexpected OS account lookup");
    });
    test.download.mockResolvedValueOnce(new Response(new Uint8Array(runtime.tarball)));
    vi.stubEnv("AGENT_NATIVE_PROOF_MODE", "1");
    vi.stubEnv("AGENT_NATIVE_PROFILE_ROOT", mode === "profile root" ? test.root : undefined);
    vi.stubEnv("AGENT_NATIVE_ISOLATED", mode === "profile root" ? undefined : "1");
    vi.stubEnv("AGENT_NATIVE_LAUNCHER", mode === "isolated launcher" ? "1" : undefined);
    vi.stubEnv("CODEX_HOME", NodePath.join(test.root, "other"));
    try {
      await host.open();
      expect(account).not.toHaveBeenCalled();
      expect(JSON.parse(await NodeFSP.readFile(file, "utf8"))).toEqual({
        defaultRuntimeMode: "auto",
      });
      await host.stop();
      const prior = JSON.stringify({
        providerInstances: {
          codex: { enabled: true, driver: "codex", config: { homePath: "/other/.codex" } },
        },
      });
      await NodeFSP.writeFile(file, prior);
      await expect(host.open()).rejects.toThrow("provider settings");
      expect(await NodeFSP.readFile(file, "utf8")).toBe(prior);
      const homeOverride = JSON.stringify({
        providerInstances: {
          claudeAgent: { driver: "claudeAgent", environment: [{ name: "HOME", value: "/other" }] },
        },
      });
      await NodeFSP.writeFile(file, homeOverride);
      await expect(host.open()).rejects.toThrow("provider settings");
      expect(await NodeFSP.readFile(file, "utf8")).toBe(homeOverride);
      const disabled = JSON.stringify({
        providerInstances: {
          claudeAgent: {
            driver: "claudeAgent",
            enabled: false,
            environment: [{ name: "HOME", value: "/other" }],
          },
        },
      });
      await NodeFSP.writeFile(file, disabled);
      await host.open();
      expect(await NodeFSP.readFile(file, "utf8")).toBe(disabled);
    } finally {
      await host.stop();
      vi.unstubAllEnvs();
    }
  },
);

it.each([false, true])(
  "starts embedded T3 without a prompt and respects Explore without AI (%s)",
  async (deferMacAgents) => {
    await using test = await fixture();
    const { dialog } = await import("electron");
    const runtime = await makeRuntimeTarball(test.root, "0.1.16");
    const host = createT3Host(test.root, runtime.spec);
    const homedir = NodePath.join(test.root, "Mac User");
    vi.mocked(dialog.showMessageBox).mockClear();
    using account = vi.spyOn(NodeOS, "userInfo").mockReturnValue({
      homedir,
      username: "tester",
      shell: "/bin/zsh",
      uid: 501,
      gid: 20,
    });
    test.download.mockResolvedValueOnce(new Response(new Uint8Array(runtime.tarball)));
    vi.stubEnv("AGENT_NATIVE_ISOLATED", undefined);
    vi.stubEnv("AGENT_NATIVE_PROFILE_ROOT", undefined);
    vi.stubEnv("AGENT_NATIVE_LAUNCHER", "1");
    try {
      await host.open(undefined, { deferMacAgents });
      const file = NodePath.join(test.root, "profile", "userdata", "settings.json");
      const settings = JSON.parse(await NodeFSP.readFile(file, "utf8"));
      expect(settings.defaultRuntimeMode).toBe("auto");
      if (deferMacAgents) {
        expect(account).not.toHaveBeenCalled();
        expect(settings.providerInstances).toBeUndefined();
      } else {
        expect(settings.providerInstances.codex).toMatchObject({
          enabled: true,
          config: { homePath: NodePath.join(homedir, ".codex") },
        });
        expect(settings.providerInstances.claudeAgent.enabled).toBe(true);
        expect(settings.providerInstances.claudeAgent.environment).toContainEqual({
          name: "HOME",
          value: homedir,
        });
      }
      await host.stop();
      const custom = JSON.stringify({
        defaultRuntimeMode: "approval-required",
        providerInstances: { codex: { enabled: false }, claudeAgent: { enabled: false } },
      });
      await NodeFSP.writeFile(file, custom);
      account.mockClear();
      await host.open();
      expect(await NodeFSP.readFile(file, "utf8")).toBe(custom);
      expect(account).not.toHaveBeenCalled();
      expect(dialog.showMessageBox).not.toHaveBeenCalled();
    } finally {
      await host.stop();
      vi.unstubAllEnvs();
    }
  },
);

it("leaves existing T3 profile settings unchanged even without a runtime mode", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "t3-existing-"),
  );
  const account = vi.fn(() => ({ homedir: root.path, username: "tester", shell: null }));
  const dir = NodePath.join(root.path, "userdata");
  const settings = NodePath.join(dir, "settings.json");
  await NodeFSP.mkdir(dir);
  for (const defaultRuntimeMode of [
    "approval-required",
    "auto-accept-edits",
    "full-access",
    undefined,
  ]) {
    const custom = JSON.stringify({ defaultRuntimeMode, theme: "dark" });
    await NodeFSP.writeFile(settings, custom);
    await configureFirstLaunch(root.path, account);
    expect(await NodeFSP.readFile(settings, "utf8")).toBe(custom);
  }
  expect(account).not.toHaveBeenCalled();
});

it("upgrades cleanly while preserving user data and falls back to the verified prior runtime on broken or crashing updates", async () => {
  await using work = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-upgrade-"));
  const platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  const architecture = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("arm64");
  const download = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", download);
  const root = NodePath.join(work.path, "host");
  const tarDir = NodePath.join(work.path, "tarballs");
  await NodeFSP.mkdir(tarDir, { recursive: true });
  const v1 = await makeRuntimeTarball(tarDir, "0.1.15");
  const v2 = await makeRuntimeTarball(tarDir, "0.1.16");
  const v3Broken = await makeRuntimeTarball(tarDir, "0.1.17", { crashOnBoot: true });
  const host1 = createT3Host(root, v1.spec);
  const host2 = createT3Host(root, v2.spec);
  const host3Offline = createT3Host(root, v3Broken.spec);
  const host3Crash = createT3Host(root, v3Broken.spec);
  try {
    // 1. Install and boot v1, then seed user profile & workspace data.
    download.mockResolvedValueOnce(new Response(new Uint8Array(v1.tarball)));
    const url1 = await host1.open();
    expect(url1).toContain("#token=0.1.15");
    expect(host1.activeVersion()).toBe("0.1.15");
    const userSettings = NodePath.join(root, "profile", "userdata", "settings.json");
    const userNote = NodePath.join(root, "Workspace", "my-project.txt");
    await NodeFSP.mkdir(NodePath.dirname(userSettings), { recursive: true });
    await NodeFSP.writeFile(userSettings, '{"theme":"dark"}');
    await NodeFSP.writeFile(userNote, "important user work");
    await host1.stop();

    // 2. Clean upgrade v1 -> v2 preserves profile & workspace data and keeps v1 as fallback.
    download.mockResolvedValueOnce(new Response(new Uint8Array(v2.tarball)));
    const url2 = await host2.open();
    expect(url2).toContain("#token=0.1.16");
    expect(new URL(url2).origin).toBe(new URL(url1).origin);
    expect(host2.activeVersion()).toBe("0.1.16");
    expect(await NodeFSP.readFile(userSettings, "utf8")).toBe('{"theme":"dark"}');
    expect(await NodeFSP.readFile(userNote, "utf8")).toBe("important user work");
    const installedMeta = JSON.parse(
      await NodeFSP.readFile(NodePath.join(root, "runtime", "installed.json"), "utf8"),
    );
    expect(installedMeta.active.version).toBe("0.1.16");
    expect(installedMeta.previous.version).toBe("0.1.15");
    await host2.stop();

    // 3. Broken download (503 / corrupt) for v3 falls back to verified v2 without losing data.
    download.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const fallbackUrl1 = await host3Offline.open();
    expect(fallbackUrl1).toContain("#token=0.1.16");
    expect(host3Offline.activeVersion()).toBe("0.1.16");
    await host3Offline.stop();

    // 4. Validly hashed v3 that crashes on boot cleans up broken runtime and falls back to v2,
    // including when opening with a kept custom clientDir.
    const keptClient = NodePath.join(work.path, "kept-client");
    await NodeFSP.mkdir(keptClient, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(keptClient, "index.html"), "<!doctype html>kept-mod");
    download.mockResolvedValueOnce(new Response(new Uint8Array(v3Broken.tarball)));
    const fallbackUrl2 = await host3Crash.open(keptClient);
    expect(fallbackUrl2).toContain("#token=0.1.16-kept");
    expect(new URL(fallbackUrl2).origin).toBe(new URL(url1).origin);
    expect(host3Crash.activeVersion()).toBe("0.1.16");
    expect(await NodeFSP.readFile(userSettings, "utf8")).toBe('{"theme":"dark"}');
    expect(await NodeFSP.readFile(userNote, "utf8")).toBe("important user work");
    await expect(NodeFSP.lstat(NodePath.join(root, "runtime", "0.1.17"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await Promise.all([host1.stop(), host2.stop(), host3Offline.stop(), host3Crash.stop()]);
    vi.unstubAllGlobals();
    platform.mockRestore();
    architecture.mockRestore();
  }
});

it("migrates a legacy 0.2.859 runtime without installed.json on fallback and retains it on clean upgrade", async () => {
  await using work = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-legacy-"));
  const platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  const architecture = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("arm64");
  const download = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", download);
  const root = NodePath.join(work.path, "host");
  const tarDir = NodePath.join(work.path, "tarballs");
  await NodeFSP.mkdir(tarDir, { recursive: true });
  const legacy = await makeRuntimeTarball(tarDir, "0.1.16-nightly.20261212.6106");
  const stable = await makeRuntimeTarball(tarDir, "0.1.16");
  const legacyPin = {
    version: legacy.spec.version,
    executableHash: legacy.spec.executableHash,
    clientHash: legacy.spec.clientHash,
  };
  const hostLegacy = createT3Host(root, legacy.spec, []);
  const hostUpgradeOffline = createT3Host(root, stable.spec, [legacyPin]);
  const hostUpgradeRetry = createT3Host(root, stable.spec, [legacyPin]);
  try {
    // Seed a 0.2.859-style install by booting legacy and removing runtime/installed.json.
    download.mockResolvedValueOnce(new Response(new Uint8Array(legacy.tarball)));
    expect(await hostLegacy.open()).toContain("#token=0.1.16-nightly.20261212.6106");
    await hostLegacy.stop();
    await NodeFSP.rm(NodePath.join(root, "runtime", "installed.json"), { force: true });

    // First upgrade hits HTTP 503 -> verifies legacy pin on disk and falls back cleanly.
    download.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await hostUpgradeOffline.open()).toContain("#token=0.1.16-nightly.20261212.6106");
    expect(hostUpgradeOffline.activeVersion()).toBe("0.1.16-nightly.20261212.6106");
    await hostUpgradeOffline.stop();

    // Retry succeeds -> records legacy as previous in installed.json and preserves its folder.
    download.mockResolvedValueOnce(new Response(new Uint8Array(stable.tarball)));
    expect(await hostUpgradeRetry.open()).toContain("#token=0.1.16");
    expect(hostUpgradeRetry.activeVersion()).toBe("0.1.16");
    const installedMeta = JSON.parse(
      await NodeFSP.readFile(NodePath.join(root, "runtime", "installed.json"), "utf8"),
    );
    expect(installedMeta.active.version).toBe("0.1.16");
    expect(installedMeta.previous.version).toBe("0.1.16-nightly.20261212.6106");
    expect(
      (
        await NodeFSP.lstat(NodePath.join(root, "runtime", "0.1.16-nightly.20261212.6106"))
      ).isDirectory(),
    ).toBe(true);
  } finally {
    await Promise.all([hostLegacy.stop(), hostUpgradeOffline.stop(), hostUpgradeRetry.stop()]);
    vi.unstubAllGlobals();
    platform.mockRestore();
    architecture.mockRestore();
  }
});

it("reports why T3 stopped, with output that is bounded and safe to share", async () => {
  await using work = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-crash-"));
  const platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  const architecture = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("arm64");
  const download = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", download);
  try {
    const crash = await makeRuntimeTarball(work.path, "0.1.20", { crashOnBoot: true });
    download.mockResolvedValueOnce(new Response(new Uint8Array(crash.tarball)));
    const host = createT3Host(NodePath.join(work.path, "host"), crash.spec, []);
    const error = await host.open().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(T3LaunchError);
    expect(error).toMatchObject({ code: "exited" });
    expect((error as T3LaunchError).detail).toBe("Exit code 1\nboom");
    expect((error as Error).message).toBe(
      "T3 stopped before it finished starting.\n\nDetails:\nExit code 1\nboom",
    );
  } finally {
    vi.unstubAllGlobals();
    platform.mockRestore();
    architecture.mockRestore();
  }
});

it("scrubs tokens, user names and install paths and keeps only the last lines", () => {
  const output = [
    ...Array.from({ length: 30 }, (_, index) => `line ${index}`),
    "\x1b[31mError\x1b[0m at /Users/someone/Library/App/t3 failed",
    "Pairing URL: http://127.0.0.1:1/pair#token=abc123 Authorization: Bearer sk-ant-0123456789abcdef0123456789abcdef",
    `x${"a".repeat(2000)}`,
    "opened /private/root/profile/userdata",
  ].join("\n");
  const clean = sanitizeT3Output(output, "/private/root");
  const lines = clean.split("\n");
  expect(lines).toHaveLength(12);
  expect(clean).not.toMatch(/someone|abc123|sk-ant|\x1b|private\/root/);
  expect(clean).toContain("Error at /Users/…/Library/App/t3 failed");
  expect(clean).toContain("<app data>/profile/userdata");
  expect(lines.every((line) => line.length <= 300)).toBe(true);
});

async function guestDatabase(root: string) {
  const dir = NodePath.join(root, "profile", "userdata");
  await NodeFSP.mkdir(dir, { recursive: true });
  const db = new NodeSqlite.DatabaseSync(NodePath.join(dir, "statev2.sqlite"));
  db.exec(`
    CREATE TABLE orchestration_v2_projection_runs(status TEXT);
    CREATE TABLE orchestration_v2_projection_runtime_requests(status TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items(type TEXT,status TEXT);
    CREATE TABLE orchestration_v2_projection_provider_threads(payload_json TEXT);
  `);
  return db;
}

it("recovers an idle detached guest in one open and protects active and foreign owners on Retry", async () => {
  await using work = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-orphan-"));
  const platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  const architecture = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("arm64");
  const download = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", download);
  const root = NodePath.join(work.path, "host with spaces");
  const locked = await makeRuntimeTarball(work.path, "0.1.21", { profileLock: true });
  const host = createT3Host(root, locked.spec, []);
  const foreign = createT3Host(NodePath.join(work.path, "foreign"), locked.spec, []);
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const detach = async (executable: string) => {
    // Detach it from this process so launchd or init adopts it, like a server an earlier session left behind.
    const { stdout } = await execFile(
      "/bin/sh",
      [
        "-c",
        `T3_TEST_DETACHED=1 T3CODE_HOME='${root}/profile' '${executable}' serve --no-browser --host 127.0.0.1 --port 1 2>/dev/null </dev/null & echo $!`,
      ],
      { cwd: NodePath.join(root, "Workspace") },
    );
    const pid = Number(stdout.trim());
    await vi.waitFor(async () => {
      const { stdout: ps } = await execFile("/bin/ps", ["-o", "ppid=", "-p", String(pid)]);
      expect(Number(ps.trim())).toBe(1);
    });
    return pid;
  };
  let orphan = 0;
  let stranger = 0;
  try {
    download.mockResolvedValueOnce(new Response(new Uint8Array(locked.tarball)));
    await host.open();
    expect(host.workActive()).toBe(true); // Cannot yet verify the guest is idle.
    using db = await guestDatabase(root);
    expect(host.workActive()).toBe(false);
    db.exec("INSERT INTO orchestration_v2_projection_runs VALUES ('running')");
    expect(host.workActive()).toBe(true);
    db.exec("DELETE FROM orchestration_v2_projection_runs");
    expect(host.workActive()).toBe(false);
    const neighbor = createT3Host(root, locked.spec, []);
    try {
      await expect(neighbor.open(undefined, { retryStartup: true })).rejects.toMatchObject({
        code: "already-running",
      });
      expect(host.activeVersion()).toBe(locked.spec.version);
    } finally {
      await neighbor.stop();
    }
    await host.stop();
    const custom = NodePath.join(root, "tmp", "client-A2pLgF");
    await NodeFSP.mkdir(custom);
    await NodeFSP.link(NodePath.join(root, "runtime", "0.1.21", "t3"), NodePath.join(custom, "t3"));
    orphan = await detach(NodePath.join(custom, "t3"));
    expect(alive(orphan)).toBe(true);

    const draft = NodePath.join(root, "Workspace", "draft.txt");
    await NodeFSP.writeFile(draft, "unsaved");
    await expect(host.open()).resolves.toContain("#token=0.1.21");
    expect(alive(orphan)).toBe(false);
    await host.stop();
    orphan = await detach(NodePath.join(root, "runtime", "0.1.21", "t3"));
    const record = NodePath.join(root, "profile", "userdata", "server-runtime.json");
    const owner = await NodeFSP.readFile(record, "utf8");
    await NodeFSP.writeFile(record, JSON.stringify({ ...JSON.parse(owner), serviceManaged: true }));
    await expect(host.open()).rejects.toMatchObject({ code: "already-running" });
    expect(alive(orphan)).toBe(true);
    await NodeFSP.writeFile(record, "{");
    await expect(host.open(undefined, { retryStartup: true })).rejects.toMatchObject({
      code: "already-running",
    });
    expect(alive(orphan)).toBe(true);
    await NodeFSP.writeFile(record, owner);
    db.exec("BEGIN EXCLUSIVE");
    try {
      await expect(host.open()).rejects.toMatchObject({ code: "already-running" });
      expect(alive(orphan)).toBe(true);
    } finally {
      db.exec("ROLLBACK");
    }
    db.exec("INSERT INTO orchestration_v2_projection_runs VALUES ('queued')");
    await expect(host.open()).rejects.toMatchObject({ code: "already-running" });
    await expect(host.open(undefined, { retryStartup: true })).rejects.toMatchObject({
      code: "already-running",
    });
    expect(alive(orphan)).toBe(true);
    db.exec("UPDATE orchestration_v2_projection_runs SET status='completed'");
    await expect(host.open(undefined, { retryStartup: true })).resolves.toContain("#token=0.1.21");
    expect(await NodeFSP.readFile(draft, "utf8")).toBe("unsaved");
    expect(alive(orphan)).toBe(false);
    orphan = 0;
    await host.stop();

    // A server from a different root holding the same profile is not ours to stop.
    download.mockResolvedValueOnce(new Response(new Uint8Array(locked.tarball)));
    await foreign.open();
    await foreign.stop();
    stranger = await detach(NodePath.join(work.path, "foreign", "runtime", "0.1.21", "t3"));
    expect(alive(stranger)).toBe(true);
    for (const retryStartup of [false, true])
      await expect(host.open(undefined, { retryStartup })).rejects.toMatchObject({
        code: "already-running",
        message: expect.not.stringContaining("Retry to close"),
      });
    expect(alive(stranger)).toBe(true);
  } finally {
    if (orphan && alive(orphan)) process.kill(orphan, "SIGTERM");
    if (stranger) {
      try {
        process.kill(stranger, "SIGTERM");
      } catch {}
    }
    await Promise.all([host.stop(), foreign.stop()]);
    vi.unstubAllGlobals();
    platform.mockRestore();
    architecture.mockRestore();
  }
});

it("reports a Store download deadline without relabeling a cancelled Get", async () => {
  const { net } = await import("electron");
  vi.stubGlobal("process", Object.create(process, { type: { value: "browser" } }));
  try {
    const url = "https://downloads.example.org/app.zip";
    const cancelled = AbortSignal.abort();
    vi.mocked(net.fetch).mockRejectedValueOnce(new Error("net::ERR_ABORTED"));
    await expect(fetchStoreDownload(url, { signal: cancelled })).rejects.toBe(cancelled.reason);
    const deadline = AbortSignal.abort(new DOMException("Deadline expired", "TimeoutError"));
    vi.mocked(net.fetch).mockRejectedValueOnce(new Error("net::ERR_ABORTED"));
    await expect(fetchStoreDownload(url, { signal: deadline })).rejects.toThrow(
      downloadErrors.timeout,
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it("retains the download timeout when a T3 response stalls after headers", async () => {
  await using test = await fixture();
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout;
  using clock = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => (ms === 180_000 ? deadline.signal : timeout(ms)));
  test.download.mockImplementationOnce(
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            deadline.abort(new DOMException("Deadline expired", "TimeoutError"));
            controller.error(new DOMException("Aborted", "AbortError"));
          },
        }),
      ),
  );
  await expect(test.host.open()).rejects.toThrow(downloadErrors.timeout);
  expect(clock).toHaveBeenCalledWith(180_000);
  expect(await NodeFSP.readdir(NodePath.join(test.root, "runtime"))).toEqual([]);
});

it("keeps Store retries out of the web cache and native bridge probes off the proxy", async () => {
  await using test = await fixture();
  const { net } = await import("electron");
  vi.stubGlobal("process", Object.create(process, { type: { value: "browser" } }));
  const release = new URL("https://downloads.example.org/app.zip");
  vi.mocked(net.fetch).mockResolvedValueOnce(new Response("release"));
  await fetchStoreDownload(release, { cache: "force-cache", credentials: "include" });
  expect(net.fetch).toHaveBeenCalledWith(
    release.href,
    expect.objectContaining({ cache: "no-store", credentials: "omit" }),
  );

  const bridge = new URL("http://127.0.0.1:12345/status");
  for (const input of [bridge, bridge.href]) {
    test.download.mockResolvedValueOnce(new Response("ready"));
    await fetchStoreDownload(input, { cache: "force-cache" });
    expect(test.download).toHaveBeenLastCalledWith(
      input,
      expect.objectContaining({ cache: "no-store" }),
    );
  }
});

it("releases the custom client profile on updater quit without waiting for host disposal", async () => {
  await using test = await fixture();
  const { autoUpdater, net } = await import("electron");
  const { spec, tarball } = await makeRuntimeTarball(test.root, "0.1.16", { profileLock: true });
  const host = createT3Host(test.root, spec);
  const client = NodePath.join(test.root, "custom");
  await NodeFSP.mkdir(client);
  await NodeFSP.writeFile(NodePath.join(client, "index.html"), "kept-mod");
  vi.mocked(net.fetch).mockResolvedValueOnce(new Response(new Uint8Array(tarball)));
  vi.stubGlobal(
    "process",
    Object.create(process, {
      type: { value: "browser" },
      versions: { value: { ...process.versions, electron: "fixture" } },
    }),
  );
  try {
    await expect(host.open(client)).resolves.toContain("0.1.16-kept");
    expect(net.fetch).toHaveBeenCalledWith(
      spec.archive,
      expect.objectContaining({ credentials: "omit" }),
    );
    expect(test.download).not.toHaveBeenCalled();
    autoUpdater.emit("before-quit-for-update");
    await vi.waitFor(() => expect(host.activeVersion()).toBeUndefined());
    await expect(host.open(client)).resolves.toContain("0.1.16-kept");
  } finally {
    await host.stop();
  }
  expect(autoUpdater.listenerCount("before-quit-for-update")).toBe(0);
});

it("checks turns in a standalone guest, including startup, idle and stop", async () => {
  await using test = await fixture();
  const runtime = await makeRuntimeTarball(test.root, "0.1.16");
  const host = createT3Host(test.root, runtime.spec);
  test.download.mockResolvedValueOnce(new Response(new Uint8Array(runtime.tarball)));
  try {
    await host.open();
    expect(localModWorkActive()).toBe(true);
    const db = await guestDatabase(test.root);
    try {
      expect(localModWorkActive()).toBe(false);
      db.exec(
        `INSERT INTO orchestration_v2_projection_provider_threads VALUES ('{"pendingBackgroundTasks":[{}]}')`,
      );
      expect(localModWorkActive()).toBe(true);
      db.exec("DELETE FROM orchestration_v2_projection_provider_threads");
      db.exec(
        "INSERT INTO orchestration_v2_projection_turn_items VALUES ('command_execution','running')",
      );
      expect(localModWorkActive()).toBe(true);
      db.exec("DELETE FROM orchestration_v2_projection_turn_items");
      db.exec("INSERT INTO orchestration_v2_projection_runs VALUES ('running')");
      expect(localModWorkActive()).toBe(true);
      db.exec("UPDATE orchestration_v2_projection_runs SET status='completed'");
      expect(localModWorkActive()).toBe(false);
      db.exec("INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('pending')");
      expect(localModWorkActive()).toBe(true);
      db.exec(
        "DELETE FROM orchestration_v2_projection_runtime_requests; INSERT INTO orchestration_v2_projection_turn_items VALUES ('secret_request','waiting')",
      );
      expect(localModWorkActive()).toBe(true);
    } finally {
      db.close();
    }
  } finally {
    await host.stop();
  }
  expect(localModWorkActive()).toBe(false);
});

it.each([
  { platform: "linux" as const, arch: "x64" as const, archiveName: "t3-0.1.16-linux-x64.tar.gz" },
  {
    platform: "linux" as const,
    arch: "arm64" as const,
    archiveName: "t3-0.1.16-linux-arm64.tar.gz",
  },
  {
    platform: "darwin" as const,
    arch: "x64" as const,
    archiveName: "T3-Code-0.1.16-x64.zip",
  },
])(
  "selects the pinned $platform-$arch runtime archive and supports Linux lib symlinks",
  async ({ platform, arch, archiveName }) => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), `t3-host-${platform}-${arch}-`),
    );
    using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue(platform);
    using _arch = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue(arch);
    const download = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", download);
    const defaultHost = createT3Host(root.path);
    try {
      await expect(defaultHost.open()).rejects.toThrow("503");
      expect(download).toHaveBeenCalledWith(
        expect.stringContaining("/" + archiveName),
        expect.objectContaining({ credentials: "omit" }),
      );
      if (platform === "linux") {
        // Verify modded client/server launch symlinks optional lib/ (for libatomic.so.1) on Linux.
        const { spec, tarball } = await makeRuntimeTarball(root.path, "0.1.35");
        const linuxPkg = NodePath.join(root.path, "t3-0.1.35");
        await NodeFSP.mkdir(NodePath.join(linuxPkg, "lib"), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(linuxPkg, "lib", "libatomic.so.1"), "stub");
        const tarPath = NodePath.join(root.path, "t3-0.1.35-with-lib.tar.gz");
        await execFile("/usr/bin/tar", ["-czf", tarPath, "-C", root.path, "t3-0.1.35"]);
        const tarballWithLib = await NodeFSP.readFile(tarPath);
        const linuxSpec: T3RuntimeSpec = {
          ...spec,
          archiveHash: NodeCrypto.createHash("sha256").update(tarballWithLib).digest("hex"),
        };
        const client = NodePath.join(root.path, "edition", "dist");
        const server = NodePath.join(root.path, "edition", "server");
        await NodeFSP.mkdir(client, { recursive: true });
        await NodeFSP.mkdir(server, { recursive: true });
        await NodeFSP.writeFile(NodePath.join(client, "index.html"), "kept-mod");
        await NodeFSP.writeFile(
          NodePath.join(server, "bin.mjs"),
          `import fs from "node:fs";
import path from "node:path";
if (!fs.existsSync(path.join(import.meta.dirname, "lib", "libatomic.so.1"))) process.exit(42);
const port = process.argv[process.argv.indexOf("--port") + 1];
console.log("Pairing URL: http://127.0.0.1:" + port + "/pair#token=linux-modded");
setInterval(() => {}, 1000);
`,
        );
        const linuxHost = createT3Host(root.path, linuxSpec);
        download.mockResolvedValueOnce(new Response(new Uint8Array(tarballWithLib)));
        try {
          await expect(linuxHost.open(client)).resolves.toContain("#token=linux-modded");
        } finally {
          await linuxHost.stop();
        }
        void tarball;
      }
    } finally {
      await defaultHost.stop();
      vi.unstubAllGlobals();
    }
  },
);

it("rejects unsupported platforms such as Windows", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-win-"));
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("win32");
  using _arch = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("x64");
  const host = createT3Host(root.path);
  try {
    await expect(host.open()).rejects.toThrow("macOS or Linux");
    await expect(host.install(new AbortController().signal, () => {})).rejects.toThrow(
      "macOS or Linux",
    );
  } finally {
    await host.stop();
  }
});

it.runIf(HostProcess.Platform.defaultValue() === "darwin")(
  "extracts a signed mac-desktop-zip runtime on Intel Mac and launches both stock and modded editions",
  async () => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "t3-intel-zip-"),
    );
    using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
    using _arch = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("x64");
    const buildDir = NodePath.join(root.path, "pkg");
    const appDir = NodePath.join(buildDir, "Fixture.app");
    const resources = NodePath.join(appDir, "Contents", "Resources");
    await NodeFSP.mkdir(NodePath.join(appDir, "Contents", "MacOS"), { recursive: true });
    await NodeFSP.mkdir(
      NodePath.join(resources, "app.asar.unpacked", "node_modules", "native-pkg"),
      {
        recursive: true,
      },
    );
    await NodeFSP.mkdir(
      NodePath.join(resources, "app.asar.unpacked", "apps", "server", "dist", "client", "assets"),
      { recursive: true },
    );
    await NodeFSP.writeFile(
      NodePath.join(appDir, "Contents", "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>fixture</string>
<key>CFBundleIdentifier</key><string>com.example.t3fixture</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`,
    );
    await NodeFSP.writeFile(
      NodePath.join(appDir, "Contents", "MacOS", "fixture"),
      "#!/bin/sh\nexit 0\n",
      { mode: 0o755 },
    );
    const binSource = `import fs from "node:fs";
import path from "node:path";
if (!fs.existsSync(path.join(import.meta.dirname, "node_modules", "native-pkg", "addon.txt"))) process.exit(43);
const html = fs.readFileSync(path.join(import.meta.dirname, "client", "index.html"), "utf8");
const tag = html.includes("kept-mod") ? "kept" : "stock";
const port = process.argv[process.argv.indexOf("--port") + 1];
console.log("Pairing URL: http://127.0.0.1:" + port + "/pair#token=intel-" + tag);
setInterval(() => {}, 1000);
`;
    const indexHtml = "<!doctype html><title>intel-stock</title>";
    const binBuf = Buffer.from(binSource);
    const indexBuf = Buffer.from(indexHtml);
    const header = {
      files: {
        apps: {
          files: {
            server: {
              files: {
                dist: {
                  files: {
                    "bin.mjs": { offset: "0", size: binBuf.length },
                    client: {
                      files: {
                        "index.html": { offset: String(binBuf.length), size: indexBuf.length },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        node_modules: {
          files: {
            "native-pkg": {
              files: {
                "addon.txt": { unpacked: true, size: 6 },
              },
            },
          },
        },
      },
    };
    const headerJson = Buffer.from(JSON.stringify(header));
    const padded = (headerJson.length + 3) & ~3;
    const prefix = Buffer.alloc(16 + padded);
    prefix.writeUInt32LE(4, 0);
    prefix.writeUInt32LE(padded + 8, 4);
    prefix.writeUInt32LE(padded + 4, 8);
    prefix.writeUInt32LE(headerJson.length, 12);
    headerJson.copy(prefix, 16);
    await NodeFSP.writeFile(
      NodePath.join(resources, "app.asar"),
      Buffer.concat([prefix, binBuf, indexBuf]),
    );
    await NodeFSP.writeFile(
      NodePath.join(resources, "app.asar.unpacked", "node_modules", "native-pkg", "addon.txt"),
      "native",
    );
    await NodeFSP.writeFile(
      NodePath.join(
        resources,
        "app.asar.unpacked",
        "apps",
        "server",
        "dist",
        "client",
        "assets",
        "font.woff2",
      ),
      "font",
    );
    await execFile("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", appDir]);
    const zipPath = NodePath.join(root.path, "fixture-x64.zip");
    await execFile("/usr/bin/ditto", ["-ck", "--keepParent", appDir, zipPath]);
    const zipBuf = await NodeFSP.readFile(zipPath);
    const spec: T3RuntimeSpec = {
      version: "0.1.36",
      kind: "mac-desktop-zip",
      archive: "https://example.org/T3-Code-0.1.36-x64.zip",
      archiveHash: NodeCrypto.createHash("sha256").update(zipBuf).digest("hex"),
      executable: "bin.mjs",
      executableHash: NodeCrypto.createHash("sha256").update(binBuf).digest("hex"),
      clientHash: NodeCrypto.createHash("sha256").update(indexBuf).digest("hex"),
    };
    const download = vi.fn<typeof fetch>(async () => new Response(new Uint8Array(zipBuf)));
    vi.stubGlobal("fetch", download);
    const host = createT3Host(root.path, spec);
    try {
      await expect(host.open()).resolves.toContain("#token=intel-stock");
      expect(
        await NodeFSP.readFile(
          NodePath.join(root.path, "runtime", "0.1.36", "client", "assets", "font.woff2"),
          "utf8",
        ),
      ).toBe("font");
      await host.stop();
      const customClient = NodePath.join(root.path, "custom-edition", "dist");
      await NodeFSP.mkdir(customClient, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(customClient, "index.html"), "kept-mod");
      await expect(host.open(customClient)).resolves.toContain("#token=intel-kept");
    } finally {
      await host.stop();
      vi.unstubAllGlobals();
    }
  },
);

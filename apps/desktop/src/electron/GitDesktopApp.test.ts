// @effect-diagnostics nodeBuiltinImport:off -- Unit tests exercise temp directories and a mock loopback bridge.
import { githubDesktopSource } from "@agent-native/shell/githubDesktopSource";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  createGitDesktopApp,
  isGitDesktopAction,
  patchDigest,
  readVerifiedPatches,
  type GitDesktopRunner,
} from "./GitDesktopApp.ts";

const patchesDir = NodePath.resolve(
  import.meta.dirname,
  "../../../../agent-native/mods/github-desktop",
);
const token = "a".repeat(64);
const cleanup: string[] = [];

async function tempDir() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "git-desktop-test-"));
  cleanup.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    cleanup.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
});

function runner(overrides: Partial<GitDesktopRunner> = {}): GitDesktopRunner {
  return {
    run: async () => ({ stdout: "" }),
    spawn: () => ({ pid: process.pid }),
    fetchImpl: async () => new Response("{}", { status: 200 }),
    patchesDir: () => patchesDir,
    managedNode: async () => "/managed/node/bin",
    ...overrides,
  };
}

// Exercise the supported launcher path on every CI host.
function appleSiliconApp(root: string, runtime: GitDesktopRunner) {
  return createGitDesktopApp(root, runtime, true);
}

async function writeDescriptor(root: string, pid = process.pid, port = 4321) {
  const dir = NodePath.join(root, "bridge");
  await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
  await NodeFSP.writeFile(NodePath.join(dir, "bridge.json"), JSON.stringify({ pid, port, token }), {
    mode: 0o600,
  });
}

describe("pinned patches", () => {
  it("ship exactly the bytes the pin names", async () => {
    const patches = await readVerifiedPatches(patchesDir);
    expect(patches.map((patch) => patch.name)).toEqual(
      githubDesktopSource.patches.map((patch) => patch.name),
    );
    expect(patchDigest(patches)).toMatch(/^[a-f0-9]{16}$/);
  });

  it("refuse a patch that was edited after review", async () => {
    const dir = await tempDir();
    for (const spec of githubDesktopSource.patches) {
      await NodeFSP.copyFile(NodePath.join(patchesDir, spec.name), NodePath.join(dir, spec.name));
    }
    await NodeFSP.appendFile(
      NodePath.join(dir, githubDesktopSource.patches[0]!.name),
      "\n+changed\n",
    );
    await expect(readVerifiedPatches(dir)).rejects.toThrow(/does not match the reviewed version/);
  });

  it("keep the upstream MIT notice next to them", () => {
    expect(NodeFS.readFileSync(NodePath.join(patchesDir, "LICENSE.upstream"), "utf8")).toMatch(
      /Permission is hereby granted, free of charge/,
    );
    expect(githubDesktopSource.license).toBe("MIT");
    expect(githubDesktopSource.revision).toMatch(/^[a-f0-9]{40}$/);
  });
});

describe("status and gating", () => {
  it("needs no flag on Apple silicon and says why it is unavailable elsewhere", async () => {
    const root = await tempDir();
    const on = await appleSiliconApp(root, runner()).status();
    expect(on).toMatchObject({ supported: true, unavailable: null });
    const off = createGitDesktopApp(root, runner(), false);
    const status = await off.status();
    expect(status).toMatchObject({ supported: false, installed: false, running: false });
    expect(status.unavailable).toMatch(/Apple silicon/);
    await expect(off.install()).rejects.toThrow(/Apple silicon/);
    await expect(off.launch()).rejects.toThrow(/Apple silicon/);
  });

  it("reports a running bridge and never keeps a token for a dead process", async () => {
    const root = await tempDir();
    await NodeFSP.mkdir(NodePath.join(root, "app", "Agent Native Git.app", "Contents", "MacOS"), {
      recursive: true,
    });
    await NodeFSP.writeFile(
      NodePath.join(root, "app", "Agent Native Git.app", "Contents", "MacOS", "Agent Native Git"),
      "",
    );
    await NodeFSP.writeFile(
      NodePath.join(root, "state.json"),
      JSON.stringify({
        revision: githubDesktopSource.revision,
        patchDigest: "0123456789abcdef",
        version: "4.0.0",
      }),
    );
    const requests: { url: string; auth: string | null }[] = [];
    const app = appleSiliconApp(
      root,
      runner({
        fetchImpl: async (input, init) => {
          requests.push({
            url: String(input),
            auth: new Headers(init?.headers).get("authorization"),
          });
          return Response.json({
            app: { name: "Agent Native Git", version: "4.0.0" },
            repository: null,
          });
        },
      }),
    );
    await writeDescriptor(root);
    const live = await app.status();
    expect(live).toMatchObject({ installed: true, running: true, version: "4.0.0+01234567" });
    expect(requests[0]).toEqual({
      url: "http://127.0.0.1:4321/v1/context",
      auth: `Bearer ${token}`,
    });

    await writeDescriptor(root, 2 ** 22 - 1);
    expect((await app.status()).running).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(root, "bridge", "bridge.json"))).toBe(false);
  });
});

describe("a build older than the shipped patches", () => {
  async function installedWith(root: string, digest: string) {
    const macos = NodePath.join(root, "app", "Agent Native Git.app", "Contents", "MacOS");
    await NodeFSP.mkdir(macos, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(macos, "Agent Native Git"), "");
    await NodeFSP.writeFile(
      NodePath.join(root, "state.json"),
      JSON.stringify({
        revision: githubDesktopSource.revision,
        patchDigest: digest,
        version: "4.0.0",
      }),
    );
  }

  it("is reported as outdated and is not launched, so the old menu never meets the new protocol", async () => {
    const root = await tempDir();
    await installedWith(root, "0123456789abcdef");
    const spawned: string[] = [];
    const app = appleSiliconApp(root, runner({ spawn: (file) => (spawned.push(file), {}) }));
    expect(await app.status()).toMatchObject({ installed: true, outdated: true });
    await expect(app.launch()).rejects.toThrow(/built before this update/);
    expect(spawned).toEqual([]);
  });

  it("is current when it was built from exactly the shipped patches", async () => {
    const root = await tempDir();
    const digest = patchDigest(await readVerifiedPatches(patchesDir));
    await installedWith(root, digest);
    expect((await appleSiliconApp(root, runner()).status()).outdated).toBe(false);
  });
});

describe("actions", () => {
  it("map to the bridge routes and reject bad input before any request", async () => {
    const root = await tempDir();
    await writeDescriptor(root);
    const calls: { method: string; path: string; body: unknown }[] = [];
    const app = appleSiliconApp(
      root,
      runner({
        fetchImpl: async (input, init) => {
          const url = new URL(String(input));
          calls.push({
            method: init?.method ?? "GET",
            path: url.pathname + url.search,
            body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
          });
          return Response.json({ ok: true });
        },
      }),
    );
    await app.action("claim_requests");
    await app.action("mark_reviewed", { requestId: "req-1" });
    await app.action("add_findings", {
      findings: [{ filePath: "a.ts", line: 2 }],
      repoPath: "/repo",
      revisionKey: "abc",
    });
    await app.action("list_findings", { repoPath: "/repo", filePath: "a.ts" });
    await app.action("dismiss_finding", { id: "f-1" });
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /v1/outbox/claim",
      "POST /v1/review/mark",
      "POST /v1/findings",
      "GET /v1/findings?repoPath=%2Frepo&filePath=a.ts",
      "POST /v1/findings/dismiss",
    ]);

    const before = calls.length;
    await expect(app.action("mark_reviewed", {})).rejects.toThrow();
    await expect(app.action("add_findings", { findings: [] })).rejects.toThrow();
    await expect(app.action("post_review_comment", {})).rejects.toThrow(/Unknown/);
    expect(isGitDesktopAction("post_review_comment")).toBe(false);
    expect(calls).toHaveLength(before);
  });

  it("reads only the open repository's HEAD, with a clean environment, and nothing else", async () => {
    const root = await tempDir();
    await writeDescriptor(root);
    const sha = "9d0aec90dd8f48d8523478e23987f69986db6bb3";
    const ran: { file: string; args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }[] =
      [];
    let reply = "";
    const app = appleSiliconApp(
      root,
      runner({
        fetchImpl: async () =>
          Response.json({ repository: { path: "/work/repo", name: "repo" }, selection: null }),
        run: async (file, args, options) => {
          ran.push({ file, args, cwd: options.cwd, env: options.env });
          return { stdout: reply };
        },
      }),
    );
    process.env.AGENT_NATIVE_TEST_SECRET = "must-not-leak";
    reply = `${sha}\n`;
    expect(await app.action("get_head", { repoPath: "/etc", file: "x" })).toEqual({
      repoPath: "/work/repo",
      headSha: sha,
      treeSha: null,
    });
    // The path comes from the app's open repository, never from the caller.
    expect(ran).toHaveLength(1);
    expect(ran[0]).toMatchObject({
      file: "git",
      args: ["rev-parse", "--verify", "HEAD"],
      cwd: "/work/repo",
    });
    expect(ran[0]?.env.AGENT_NATIVE_TEST_SECRET).toBeUndefined();
    delete process.env.AGENT_NATIVE_TEST_SECRET;
    reply = "fatal: not a git repository";
    expect(await app.action("get_head")).toEqual({
      repoPath: "/work/repo",
      headSha: null,
      treeSha: null,
    });
    // The connector offers outside clients only the actions it lists; the launcher's own read is not one.
    expect(isGitDesktopAction("get_head")).toBe(false);
  });

  it("reads the working tree through a private index, never the person's staging area", async () => {
    const root = await tempDir();
    await writeDescriptor(root);
    const sha = "9d0aec90dd8f48d8523478e23987f69986db6bb3";
    const tree = "7e1d9c1c3d5a0b8f9e2a4c6d8f0b1a3c5e7f9a2b";
    const ran: { args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }[] = [];
    const app = appleSiliconApp(
      root,
      runner({
        fetchImpl: async () =>
          Response.json({ repository: { path: "/work/repo", name: "repo" }, selection: null }),
        run: async (_file, args, options) => {
          ran.push({ args, cwd: options.cwd, env: options.env });
          if (args[0] === "write-tree") return { stdout: `${tree}\n` };
          return { stdout: args[0] === "rev-parse" ? `${sha}\n` : "" };
        },
      }),
    );
    expect(await app.action("get_head", { tree: true })).toEqual({
      repoPath: "/work/repo",
      headSha: sha,
      treeSha: tree,
    });
    expect(ran.map((call) => call.args[0])).toEqual([
      "rev-parse",
      "read-tree",
      "add",
      "write-tree",
    ]);
    const index = ran[1]?.env.GIT_INDEX_FILE ?? "";
    expect(index).toMatch(/agent-native-index-[^/]+\/index$/);
    for (const call of ran.slice(1)) {
      expect(call.cwd).toBe("/work/repo");
      expect(call.env.GIT_INDEX_FILE).toBe(index);
    }
    expect(ran[0]?.env.GIT_INDEX_FILE).toBeUndefined();
    // The private index is removed afterwards.
    await expect(NodeFSP.stat(NodePath.dirname(index))).rejects.toThrow();

    // A failing tree read reports no tree rather than a stale one.
    ran.length = 0;
    const broken = appleSiliconApp(
      root,
      runner({
        fetchImpl: async () =>
          Response.json({ repository: { path: "/work/repo", name: "repo" }, selection: null }),
        run: async (_file, args) => {
          if (args[0] === "add") throw new Error("boom");
          return { stdout: `${sha}\n` };
        },
      }),
    );
    expect(await broken.action("get_head", { tree: true })).toEqual({
      repoPath: "/work/repo",
      headSha: sha,
      treeSha: null,
    });
  });

  it("lets only the launcher publish the roster and report where a question stands", async () => {
    const root = await tempDir();
    await writeDescriptor(root);
    const calls: { path: string; body: unknown }[] = [];
    const app = appleSiliconApp(
      root,
      runner({
        fetchImpl: async (input, init) => {
          calls.push({
            path: new URL(String(input)).pathname,
            body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
          });
          return Response.json({ ok: true });
        },
      }),
    );
    await app.action("set_agents", {
      agents: [{ handle: "claude", name: "Claude" }, ...Array.from({ length: 30 }, () => ({}))],
    });
    await app.action("report_request", { id: "req-1", status: "failed", reason: "Gone." });
    await app.action("add_findings", {
      findings: [{ filePath: "a.ts", line: 2 }],
      repoPath: "/repo",
      requestId: "req-1",
    });
    expect(calls[0]).toMatchObject({ path: "/v1/agents" });
    expect((calls[0]!.body as { agents: unknown[] }).agents).toHaveLength(16);
    expect(calls[1]).toEqual({
      path: "/v1/requests/status",
      body: { id: "req-1", status: "failed", reason: "Gone." },
    });
    expect(calls[2]!.body).toMatchObject({ requestId: "req-1" });

    const before = calls.length;
    await expect(
      app.action("report_request", { id: "req-1", status: "cancelled" }),
    ).rejects.toThrow();
    await expect(app.action("report_request", { status: "answered" })).rejects.toThrow();
    expect(calls).toHaveLength(before);
    // Agents reaching the app over MCP cannot speak for the launcher.
    expect(isGitDesktopAction("set_agents")).toBe(false);
    expect(isGitDesktopAction("report_request")).toBe(false);
  });

  it("asks for the app to be open when no bridge is running", async () => {
    const root = await tempDir();
    await expect(appleSiliconApp(root, runner()).action("get_context")).rejects.toThrow(
      /Open Agent Native Git first/,
    );
  });
});

describe("install", () => {
  it("builds the pinned revision with the reviewed patches and a clean environment", async () => {
    const root = await tempDir();
    process.env.AGENT_NATIVE_TEST_SECRET = "must-not-leak";
    const commands: string[] = [];
    const envs: NodeJS.ProcessEnv[] = [];
    const app = appleSiliconApp(
      root,
      runner({
        run: async (file, args, options) => {
          commands.push(
            [NodePath.basename(file), ...args].join(" ").replace(options.cwd, "<stage>"),
          );
          envs.push(options.env);
          if (args[0] === "--version") return { stdout: "v24.14.0\n" };
          if (args[0] === "rev-parse") return { stdout: `${githubDesktopSource.revision}\n` };
          if (args[0] === "run" && args[1] === "build:prod") {
            const built = NodePath.join(
              options.cwd,
              "dist",
              "Agent Native Git-darwin-arm64",
              "Agent Native Git.app",
              "Contents",
              "MacOS",
            );
            await NodeFSP.mkdir(built, { recursive: true });
            await NodeFSP.writeFile(NodePath.join(built, "Agent Native Git"), "");
          }
          return { stdout: "" };
        },
      }),
    );
    try {
      const status = await app.install();
      expect(status).toMatchObject({
        installed: true,
        supported: true,
        revision: githubDesktopSource.revision,
      });
    } finally {
      delete process.env.AGENT_NATIVE_TEST_SECRET;
    }
    const steps = commands.filter((command) => !command.endsWith("--version"));
    expect(steps.slice(0, 6)).toEqual([
      "git init --quiet",
      `git remote add origin ${githubDesktopSource.upstream}`,
      `git fetch --quiet --depth 1 origin ${githubDesktopSource.revision}`,
      "git checkout --quiet --detach FETCH_HEAD",
      "git rev-parse HEAD",
      "git submodule update --init --quiet --depth 1",
    ]);
    expect(steps.filter((step) => step.startsWith("git apply"))).toEqual([
      "git apply --check <stage>/.002-rebrand-and-gates.patch",
      "git apply <stage>/.002-rebrand-and-gates.patch",
    ]);
    expect(steps.at(-2)).toBe("npm ci --no-audit --no-fund");
    expect(steps.at(-1)).toBe("npm run build:prod");
    for (const env of envs) expect(env.AGENT_NATIVE_TEST_SECRET).toBeUndefined();
    // The stage directory is gone, only the app and its state remain.
    expect((await NodeFSP.readdir(root)).sort()).toEqual(["app", "state.json"]);
  });

  it("skips Node versions the fork cannot build on and downloads a pinned one instead", async () => {
    const root = await tempDir();
    const pathsUsed: string[] = [];
    const app = appleSiliconApp(
      root,
      runner({
        run: async (file, args, options) => {
          if (args[0] === "--version") return { stdout: "v26.13.0\n" };
          if (args[0] === "rev-parse") return { stdout: `${"b".repeat(40)}\n` };
          pathsUsed.push(options.env.PATH ?? "");
          return { stdout: "" };
        },
      }),
    );
    // Source editions resolve Node without an install progress callback.
    await expect(app.findNode()).resolves.toBe("/managed/node/bin");
    await expect(app.install()).rejects.toThrow(/not the pinned revision/);
    expect(pathsUsed.length).toBeGreaterThan(0);
    for (const path of pathsUsed) expect(path.startsWith("/managed/node/bin:")).toBe(true);
  });

  it("prefers the newest supported Node it finds", async () => {
    const root = await tempDir();
    const dirs: string[] = [];
    const app = appleSiliconApp(
      root,
      runner({
        run: async (file, args, options) => {
          if (args[0] === "--version") {
            return {
              stdout: file.startsWith("/opt/homebrew/opt/node@22/")
                ? "v22.23.4\n"
                : file.startsWith("/opt/homebrew/opt/node@24/")
                  ? "v24.14.0\n"
                  : "v20.1.0\n",
            };
          }
          if (args[0] === "rev-parse") return { stdout: `${"b".repeat(40)}\n` };
          dirs.push(options.env.PATH ?? "");
          return { stdout: "" };
        },
      }),
    );
    await expect(app.install()).rejects.toThrow(/not the pinned revision/);
    expect(dirs[0]?.startsWith("/opt/homebrew/opt/node@24/bin:")).toBe(true);
  });

  it("stops if the fetched source is not the pinned revision", async () => {
    const root = await tempDir();
    const app = appleSiliconApp(
      root,
      runner({
        run: async (_file, args) =>
          args[0] === "--version"
            ? { stdout: "v24.14.0\n" }
            : args[0] === "rev-parse"
              ? { stdout: `${"b".repeat(40)}\n` }
              : { stdout: "" },
      }),
    );
    await expect(app.install()).rejects.toThrow(/not the pinned revision/);
    expect((await NodeFSP.readdir(root)).filter((entry) => entry.startsWith("build-"))).toEqual([]);
  });
});

describe("launching an edition", () => {
  const productName = githubDesktopSource.productName;

  async function installed(root: string) {
    const macos = NodePath.join(root, "app", `${productName}.app`, "Contents", "MacOS");
    await NodeFSP.mkdir(macos, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(macos, productName), "");
    await NodeFSP.writeFile(
      NodePath.join(root, "state.json"),
      JSON.stringify({
        revision: githubDesktopSource.revision,
        patchDigest: "0123456789abcdef",
        version: "4.0.0",
      }),
    );
    return NodePath.join(macos, productName);
  }

  async function edition(root: string, name: string) {
    const appPath = NodePath.join(root, "editions", name, `${productName}.app`);
    await NodeFSP.mkdir(NodePath.join(appPath, "Contents", "MacOS"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(appPath, "Contents", "MacOS", productName), "");
    return { appPath, executable: NodePath.join(appPath, "Contents", "MacOS", productName) };
  }

  const spawnLog = () => {
    const calls: { file: string; args: readonly string[]; bridge: string | undefined }[] = [];
    return {
      calls,
      spawn: (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => {
        calls.push({ file, args, bridge: env.AGENT_NATIVE_BRIDGE_DIR });
        return { pid: process.pid };
      },
    };
  };

  it("starts the base app without an agent bridge and protects a running install across restarts", async () => {
    const root = await tempDir();
    const file = await installed(root);
    const log = spawnLog();
    const runtime = runner({
      spawn: log.spawn,
      patchesDir: () => undefined,
      run: async () => ({ stdout: file }),
    });
    const app = appleSiliconApp(root, runtime);
    await app.launch();
    expect(log.calls[0]?.bridge).toBeUndefined();
    const reopened = appleSiliconApp(root, runtime);
    expect(await reopened.status()).toMatchObject({ running: true, bridge: null });
    await expect(reopened.remove()).rejects.toThrow(/Quit/);
    await expect(reopened.install()).rejects.toThrow(/Quit/);
  });

  it("can open a mod installed before the base app", async () => {
    const root = await tempDir();
    const kept = await edition(root, "mod-first");
    const log = spawnLog();
    const app = appleSiliconApp(
      root,
      runner({ spawn: log.spawn, edition: async () => ({ appPath: kept.appPath }) }),
    );
    expect(await app.status()).toMatchObject({
      installed: true,
      edition: true,
      appPath: kept.appPath,
      version: githubDesktopSource.version,
      outdated: false,
    });
    await app.launch();
    expect(log.calls[0]?.file).toBe(kept.executable);
  });

  it("opens the kept edition with your settings instead of the Store build", async () => {
    const root = await tempDir();
    await installed(root);
    const kept = await edition(root, "kept");
    const log = spawnLog();
    const app = appleSiliconApp(
      root,
      runner({ spawn: log.spawn, edition: async () => ({ appPath: kept.appPath }) }),
    );
    expect(await app.status()).toMatchObject({ edition: true });
    await app.launch();
    expect(log.calls[0]).toMatchObject({
      file: kept.executable,
      args: [`--user-data-dir=${NodePath.join(root, "profile")}`],
      bridge: NodePath.join(root, "bridge"),
    });
  });

  it("opens a preview with its own empty profile and bridge, never the running window's", async () => {
    const root = await tempDir();
    const store = await installed(root);
    const trial = await edition(root, "trial");
    const log = spawnLog();
    const app = appleSiliconApp(
      root,
      runner({ spawn: log.spawn, previewEdition: async () => ({ appPath: trial.appPath }) }),
    );
    // The Store build is running against the main profile.
    await writeDescriptor(root);
    await app.launch({ preview: true });
    expect(log.calls[0]).toMatchObject({
      file: trial.executable,
      args: [`--user-data-dir=${NodePath.join(root, "preview-profile")}`],
      bridge: NodePath.join(root, "preview-bridge"),
    });
    expect(log.calls[0]!.file).not.toBe(store);
  });

  it("asks for a preview to be built first", async () => {
    const root = await tempDir();
    await installed(root);
    const app = appleSiliconApp(root, runner());
    await expect(app.launch({ preview: true })).rejects.toThrow(/Build a preview first/);
  });

  it("says so instead of handing off to a running older build", async () => {
    const root = await tempDir();
    const store = await installed(root);
    const kept = await edition(root, "kept");
    const log = spawnLog();
    const running = async (command: string) =>
      appleSiliconApp(
        root,
        runner({
          spawn: log.spawn,
          run: async () => ({ stdout: `${command}\n` }),
          edition: async () => ({ appPath: kept.appPath }),
        }),
      );
    await writeDescriptor(root);
    await expect((await running(store)).launch()).rejects.toThrow(/Quit Agent Native Git first/);
    expect(log.calls).toHaveLength(0);
    // The same build already running is fine: the second launch just hands over the folder.
    // The bridge's process is a helper inside the same bundle, not the main executable.
    await (
      await running(`${kept.appPath}/Contents/Frameworks/Helper.app/Contents/MacOS/Helper`)
    ).launch();
    expect(log.calls).toHaveLength(1);
  });
});

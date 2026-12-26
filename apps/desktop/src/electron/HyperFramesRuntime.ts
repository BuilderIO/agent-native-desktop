// oxlint-disable effecttsgo/node-builtin-import -- The signed Mac launcher owns a private, pinned Studio installation and its foreground server.
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeUtil from "node:util";
import lock from "./hyperframes.lock.json" with { type: "json" };
import { appTabStepError } from "./AppTab.ts";
import {
  exportEnvironment,
  installExportTools,
  prepareRenderServer,
  retainExportTools,
} from "./HyperFramesExport.ts";
import { intelMac } from "./MacToolReleases.ts";
import { unpackNodeWithNpm } from "./T3BuildTools.ts";

const version = lock.packages[""].dependencies.hyperframes;
const setupTimeoutMs = 30 * 60_000;
const maxStartStderrBytes = 2048;
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

type StudioStep = "node" | "npm" | "render server" | "export tools" | "start";

async function runStep<T>(step: StudioStep, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw appTabStepError(step, error);
  }
}
const cli = "node_modules/hyperframes/dist/cli.js";
const starter = `<!doctype html>
<html><head><meta charset="utf-8"><title>My first video</title>
<style>body{margin:0;background:#172740;color:#fff}#main{width:1280px;height:720px;display:grid;place-items:center;font:600 88px system-ui}</style>
</head><body>
<div id="main" data-composition-id="main" data-width="1280" data-height="720" data-duration="8" data-start="0">
<div id="title" class="clip" data-start="0" data-duration="8" data-track-index="0">My first video</div>
</div>
<script src="./gsap.min.js"></script>
<script>window.__timelines = {main: gsap.timeline({paused:true}).fromTo("#title",{x:-120},{x:120,duration:8,ease:"none"})};</script>
</body></html>`;

async function directory(path: string) {
  await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(path)).isDirectory()) throw new Error("Invalid Studio directory.");
  return NodeFSP.realpath(path);
}

export async function installStudioRuntime(
  base: string,
  signal: AbortSignal,
  beforePublish: () => void,
) {
  const root = await directory(base);
  signal.throwIfAborted();
  await install(
    root,
    AbortSignal.any([signal, AbortSignal.timeout(setupTimeoutMs)]),
    beforePublish,
  );
  return version;
}

async function install(root: string, signal: AbortSignal, beforePublish?: () => void) {
  const runtime = NodePath.join(root, "runtime", intelMac ? version + "-x64" : version);
  if (await NodeFSP.stat(NodePath.join(runtime, cli)).catch(() => false)) {
    try {
      await runStep("render server", () => prepareRenderServer(runtime, signal));
    } catch (error) {
      if (beforePublish || signal.aborted) throw error;
      return { runtime, tools: undefined };
    }
    if (beforePublish) await runStep("export tools", () => installExportTools(runtime, signal));
    return { runtime, tools: exportEnvironment(runtime) };
  }
  const stage = await NodeFSP.mkdtemp(NodePath.join(root, ".setup-"));
  try {
    const cwd = await runStep("node", () => unpackNodeWithNpm(stage, signal));
    await runStep("npm", async () => {
      await NodeFSP.writeFile(
        NodePath.join(cwd, "package.json"),
        JSON.stringify(lock.packages[""]),
      );
      await NodeFSP.writeFile(NodePath.join(cwd, "package-lock.json"), JSON.stringify(lock));
      await execFile(
        NodePath.join(cwd, "bin/node"),
        [
          "lib/node_modules/npm/bin/npm-cli.js",
          "ci",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "--no-update-notifier",
        ],
        { cwd, env: { HOME: stage, PATH: "/usr/bin:/bin" }, signal },
      );
      await NodeFSP.access(NodePath.join(cwd, cli));
    });
    await runStep("render server", () => prepareRenderServer(cwd, signal));
    await runStep("export tools", () => installExportTools(cwd, signal));
    await directory(NodePath.dirname(runtime));
    signal.throwIfAborted();
    beforePublish?.();
    await NodeFSP.rename(cwd, runtime);
    return { runtime, tools: exportEnvironment(runtime) };
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}

const policy = `(version 1)
(allow default)
(deny file-read-data (subpath "/Users") (subpath "/Volumes") (subpath "/private"))
(allow file-read-data (subpath "/private/etc") (subpath (param "ROOT")))
(deny file-write*)
(allow file-write* (subpath (param "PROJECT")) (subpath (param "HOME")) (literal "/dev/null"))
(deny network-outbound)`;

export function studioUrl(line: string, pid: number | undefined, project: string) {
  const { result } = JSON.parse(line);
  if (
    !pid ||
    result?.pid !== pid ||
    result.mode !== "foreground" ||
    result.state !== "started" ||
    result.ready !== true ||
    result.host !== "127.0.0.1" ||
    result.projectDir !== project ||
    !Number.isInteger(result.port) ||
    result.port < 1024 ||
    result.port > 65535
  )
    throw new Error("Unexpected Studio server.");
  const origin = "http://127.0.0.1:" + result.port;
  const url = origin + "/#project/project";
  if (result.serverUrl !== origin || result.studioUrl !== url)
    throw new Error("Unexpected Studio URL.");
  return { origin, url };
}

async function studioPorts() {
  await using editor = NodeNet.createServer();
  await using render = NodeNet.createServer();
  const ports = await Promise.all(
    [editor, render].map(async (server) => {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No free Studio port.");
      return String(address.port);
    }),
  );
  return { editorPort: ports[0]!, renderPort: ports[1]! };
}

export async function startStudio(base: string, signal: AbortSignal) {
  const root = await directory(base);
  const { runtime, tools } = await install(
    root,
    AbortSignal.any([signal, AbortSignal.timeout(setupTimeoutMs)]),
  );
  const { home, tmp, project, editorPort, renderPort, initialRelease } = await runStep(
    "start",
    async () => {
      const home = await directory(NodePath.join(root, "profile"));
      const tmp = await directory(NodePath.join(home, "tmp"));
      const project = await directory(NodePath.join(root, "project"));
      const index = NodePath.join(project, "index.html");
      if (!(await NodeFSP.lstat(index).catch(() => false))) {
        await NodeFSP.copyFile(
          NodePath.join(
            runtime,
            "node_modules/hyperframes/dist/vendor/npm/gsap@3.15.0/dist/gsap.min.js",
          ),
          NodePath.join(project, "gsap.min.js"),
          NodeFSP.constants.COPYFILE_EXCL,
        ).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
        await NodeFSP.writeFile(index, starter, { flag: "wx" });
      }
      const { editorPort, renderPort } = await studioPorts();
      signal.throwIfAborted();
      const initialRelease = tools
        ? await retainExportTools(runtime).catch(() => undefined)
        : undefined;
      return { home, tmp, project, editorPort, renderPort, initialRelease };
    },
  );
  let release = initialRelease;
  const child = NodeChildProcess.spawn(
    "/usr/bin/sandbox-exec",
    [
      "-D",
      "ROOT=" + root,
      "-D",
      "PROJECT=" + project,
      "-D",
      "HOME=" + home,
      "-D",
      "RENDER=localhost:" + renderPort,
      "-p",
      tools ? policy + '\n(allow network-outbound (remote tcp (param "RENDER")))' : policy,
      NodePath.join(runtime, "bin/node"),
      NodePath.join(runtime, cli),
      "preview",
      project,
      "--port=" + editorPort,
      "--no-open",
      "--foreground",
      "--force-new",
      "--no-proxy",
      "--json",
    ],
    {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...tools,
        STUDIO_RENDER_PORT: renderPort,
        HOME: home,
        TMPDIR: tmp,
        PATH: "/usr/bin:/bin",
        HYPERFRAMES_PREVIEW_HOST: "127.0.0.1",
        HYPERFRAMES_NO_UPDATE_CHECK: "1",
        HYPERFRAMES_NO_TELEMETRY: "1",
        DO_NOT_TRACK: "1",
        CI: "1",
      },
    },
  );
  const stderrChunks: Buffer[] = [];
  let stderrBytes = 0;
  let stderrTruncated = false;
  child.stderr?.on("data", (chunk: Buffer | string) => {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    if (stderrBytes >= maxStartStderrBytes) {
      stderrTruncated = true;
      return;
    }
    const remaining = maxStartStderrBytes - stderrBytes;
    const slice = buffer.length > remaining ? buffer.subarray(0, remaining) : buffer;
    if (buffer.length > remaining) stderrTruncated = true;
    stderrChunks.push(slice);
    stderrBytes += slice.length;
  });
  const stderrDone = new Promise<void>((resolve) => {
    if (!child.stderr) {
      resolve();
      return;
    }
    child.stderr.once("end", resolve);
    child.stderr.once("close", resolve);
  });
  const readStderr = () => {
    const text = Buffer.concat(stderrChunks).toString("utf8").trim();
    if (!text) return undefined;
    return stderrTruncated ? `${text}…` : text;
  };
  const lines = NodeReadline.createInterface({ input: child.stdout });
  const setup = new AbortController();
  let pending: Promise<void> | undefined;
  const exited = new Promise<void>((resolve) => {
    child.once("error", () => resolve());
    child.once("exit", () => resolve());
  }).finally(async () => {
    lines.close();
    setup.abort();
    await pending;
    await release?.();
  });
  async function stop() {
    setup.abort();
    await pending;
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    // oxlint-disable-next-line effecttsgo/global-timers -- Force only the owned foreground process after its graceful shutdown window.
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await exited;
    clearTimeout(timer);
  }
  try {
    const ready = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
    const line = await new Promise<string>((resolve, reject) => {
      lines.once("line", resolve);
      lines.once("close", () => reject(new Error("Studio stopped before opening.")));
      ready.addEventListener("abort", () => reject(ready.reason), { once: true });
    });
    const target = studioUrl(line, child.pid, project);
    // oxlint-disable-next-line effecttsgo/global-fetch -- Verify the loopback listener without using the main Electron session.
    const response = await fetch(target.origin + "/api/projects", {
      signal: ready,
      redirect: "error",
      credentials: "omit",
    });
    const { projects } = await response.json();
    if (
      !response.ok ||
      !Array.isArray(projects) ||
      projects.length !== 1 ||
      projects[0]?.dir !== project ||
      projects[0]?.id !== "project"
    )
      throw new Error("Unexpected Studio project.");
    if (tools) {
      // Studio retries missing binaries on each export. Hold the lease once they arrive.
      pending = installExportTools(
        runtime,
        AbortSignal.any([signal, setup.signal, AbortSignal.timeout(setupTimeoutMs)]),
      )
        .then(async () => {
          release ??= await retainExportTools(runtime);
        })
        .catch(() => {});
    }
    return { ...target, version, exited, stop };
  } catch (error) {
    await stop();
    await new Promise<void>((resolve) => {
      // oxlint-disable-next-line effecttsgo/global-timers -- Bound waiting for trailing stderr if a descendant inherited the fd.
      const timer = setTimeout(resolve, 100);
      timer.unref();
      void stderrDone.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    throw appTabStepError("start", error, readStderr());
  }
}

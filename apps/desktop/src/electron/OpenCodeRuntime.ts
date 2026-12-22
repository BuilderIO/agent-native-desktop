// oxlint-disable effecttsgo/node-builtin-import -- The launcher owns a private, pinned OpenCode server and its profile. The profile is user data.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { intelMac } from "./MacToolReleases.ts";
import { unpackPinnedTool, verifyTool } from "./T3BuildTools.ts";

const opencodeVersion = "2.5.1";
const teamId = "5NZ4Q7NXJ4";
const release = intelMac
  ? {
      title: "OpenCode",
      url: `https://github.com/anomalyco/opencode/releases/download/v${opencodeVersion}/opencode-darwin-x64-baseline.zip`,
      bytes: 118_561_343,
      hash: "7229c7d222331360dd647ec8adb158866a53f7ee8918dfecff12e72f1ca4b437",
    }
  : {
      title: "OpenCode",
      url: `https://github.com/anomalyco/opencode/releases/download/v${opencodeVersion}/opencode-darwin-arm64.zip`,
      bytes: 118_286_994,
      hash: "f24bb17c7176a9064827b5098d953583aed4df89b01432ae99abfe3e6068e5ca",
    };
const digest = intelMac
  ? "fc77aa812d3f5acaffce3a707b8ae0fe545b8bcf011fc608019d9b98fa36e882"
  : "4f257ba99f62159f66a449b3142b094789a65b24cdfc6954aecb4d707dd3bd05";
const exec = NodeUtil.promisify(NodeChildProcess.execFile);

async function directory(path: string) {
  await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(path)).isDirectory()) throw new Error("Invalid OpenCode directory.");
  return NodeFSP.realpath(path);
}

export async function installOpenCodeRuntime(
  base: string,
  signal: AbortSignal,
  beforePublish: () => void,
) {
  const root = await directory(base);
  signal.throwIfAborted();
  await install(root, AbortSignal.any([signal, AbortSignal.timeout(300_000)]), beforePublish);
  return opencodeVersion;
}

async function install(root: string, signal: AbortSignal, beforePublish?: () => void) {
  const runtime = await directory(NodePath.join(root, "runtime"));
  const tool = NodePath.join(runtime, intelMac ? opencodeVersion + "-x64" : opencodeVersion);
  try {
    await verifyTool(tool, digest, signal);
    return tool;
  } catch {
    // Missing or damaged: fetch the pinned release again.
  }
  signal.throwIfAborted();
  const stage = await NodeFSP.mkdtemp(NodePath.join(runtime, ".setup-"));
  try {
    await unpackPinnedTool(stage, release, ["opencode"], signal);
    const extracted = NodePath.join(stage, "opencode");
    await verifyTool(extracted, digest, signal);
    await exec("/usr/bin/codesign", ["--verify", "--strict", extracted], { signal });
    const { stderr } = await exec("/usr/bin/codesign", ["-dv", extracted], { signal });
    if (!stderr.split("\n").includes(`TeamIdentifier=${teamId}`))
      throw new Error("The OpenCode signature did not match.");
    await NodeFSP.chmod(extracted, 0o700);
    signal.throwIfAborted();
    beforePublish?.();
    await NodeFSP.rename(extracted, tool);
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
  return tool;
}

// The profile replaces the user's home for this app. Nothing is read from or written to
// the OpenCode, Claude Code or shell configuration the person already has.
export function serverEnv(profile: string, password: string): NodeJS.ProcessEnv {
  const xdg = NodePath.join(profile, "xdg");
  return {
    HOME: NodePath.join(profile, "home"),
    XDG_DATA_HOME: NodePath.join(xdg, "data"),
    XDG_CONFIG_HOME: NodePath.join(xdg, "config"),
    XDG_STATE_HOME: NodePath.join(xdg, "state"),
    XDG_CACHE_HOME: NodePath.join(xdg, "cache"),
    TMPDIR: NodePath.join(profile, "tmp"),
    PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    SHELL: "/bin/zsh",
    LANG: "en_US.UTF-8",
    OPENCODE_PASSWORD: password,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
  };
}

export async function startOpenCodeServer(base: string, signal: AbortSignal) {
  const root = await directory(base);
  const tool = await install(root, AbortSignal.any([signal, AbortSignal.timeout(300_000)]));
  const profile = await directory(NodePath.join(root, "profile"));
  const env = serverEnv(profile, NodeCrypto.randomBytes(32).toString("base64url"));
  await Promise.all(
    [
      env.HOME,
      env.XDG_DATA_HOME,
      env.XDG_CONFIG_HOME,
      env.XDG_STATE_HOME,
      env.XDG_CACHE_HOME,
      env.TMPDIR,
    ].map((path) => directory(path!)),
  );
  const password = env.OPENCODE_PASSWORD!;
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted();
    const port = NodeCrypto.randomInt(49152, 65500);
    // The server never prints, and nothing here records its output: it would carry the password.
    const child = NodeChildProcess.spawn(
      tool,
      ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
      { cwd: profile, stdio: "ignore", env },
    );
    const exited = new Promise<void>((resolve) => {
      child.once("error", () => resolve());
      child.once("exit", () => resolve());
    });
    async function stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGTERM");
      // oxlint-disable-next-line effecttsgo/global-timers -- Force only the owned process after its graceful shutdown window.
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
      await exited;
      clearTimeout(timer);
    }
    const origin = `http://127.0.0.1:${port}`;
    try {
      const ready = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      for (;;) {
        ready.throwIfAborted();
        if (child.exitCode !== null || child.signalCode !== null) throw new Error("exited");
        // oxlint-disable-next-line effecttsgo/global-fetch -- Probe our own loopback listener without the main Electron session.
        const response = await fetch(origin + "/api/session", {
          headers: { authorization },
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.timeout(2000),
        }).catch(() => undefined);
        // Only our server accepts this one-time password, so a stranger on the port cannot pass.
        if (response?.status === 200) break;
        await response?.body?.cancel();
        // oxlint-disable-next-line effecttsgo/global-timers -- Poll the starting child until it answers.
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      return { origin, password, version: opencodeVersion, exited, stop };
    } catch (error) {
      await stop();
      if (
        attempt === 2 ||
        signal.aborted ||
        !(error instanceof Error && error.message === "exited")
      )
        throw error;
    }
  }
  throw new Error("Could not start OpenCode.");
}

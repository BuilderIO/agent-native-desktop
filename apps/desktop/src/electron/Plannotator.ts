// oxlint-disable effecttsgo/node-builtin-import -- Desktop owns the pinned CLI, private review directory and foreground process.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeUtil from "node:util";
import { bindAppGateway } from "./AppGateway.ts";
import { createAppTab } from "./AppTab.ts";
import { createLocalWebModStore } from "./LocalWebApp.ts";
import { LOCAL_WEB_TOKEN_HEADER, startLocalWebGateway } from "./LocalWebGateway.ts";
import {
  plannotatorMods,
  updatePlannotatorMods,
} from "../../../../agent-native/upstream/packages/mods/desktop/localWeb/plannotatorMods.ts";
import { intelMac } from "./MacToolReleases.ts";
import { unpackPinnedTool, verifyTool } from "./T3BuildTools.ts";

const version = "0.29.29";
const binary = intelMac ? "plannotator-darwin-x64" : "plannotator-darwin-arm64";
const release = {
  title: "Plannotator",
  url: `https://github.com/backnotprop/plannotator/releases/download/v${version}/${binary}.tar.xz`,
  bytes: intelMac ? 54_196_496 : 49_731_184,
  hash: intelMac
    ? "a668573b8d739297e02e8c7a10d5ef8df50998a503549fa8d55add0cefa6e27d"
    : "f486f102b6f2173ad4a4df1b7c555569455a19bdc1987be27bf5ff54a3824614",
};
const digest = intelMac
  ? "70e5adff07caff0ce44ad7cbe38256f58345ffcad1401f2d8882b98a05f2a911"
  : "6a9318c2fbe18260f6dd9afc1b31400978f7fbe3009ddd3f020ceeb33a6bef32";
const exec = NodeUtil.promisify(NodeChildProcess.execFile);

// A single local Markdown review. No agent, browser, external resources or CLI hooks.
const policy = `(version 1)
(allow default)
(deny network-outbound)
(deny process-fork)
(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private"))
(allow file-read* (subpath "/private/etc") (subpath "/private/var/db/timezone") (subpath "/private/var/select") (subpath (param "ROOT")))
(deny file-write*)
(allow file-write* (subpath (param "DATA")) (literal "/dev/null"))`;

async function directory(dir: string) {
  await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(dir)).isDirectory()) throw new Error("Invalid review directory.");
  return NodeFSP.realpath(dir);
}

export async function installPlannotatorRuntime(
  base: string,
  signal: AbortSignal,
  beforePublish: () => void,
) {
  const root = await directory(base);
  signal.throwIfAborted();
  await install(root, AbortSignal.any([signal, AbortSignal.timeout(180_000)]), beforePublish);
  return version;
}

async function install(root: string, signal: AbortSignal, beforePublish?: () => void) {
  const runtime = await directory(NodePath.join(root, "runtime"));
  const tool = NodePath.join(runtime, intelMac ? version + "-x64" : version);
  try {
    await verifyTool(tool, digest, signal);
  } catch {
    signal.throwIfAborted();
    const stage = await NodeFSP.mkdtemp(NodePath.join(runtime, ".setup-"));
    try {
      await unpackPinnedTool(stage, release, [binary], signal);
      const extracted = NodePath.join(stage, binary);
      await verifyTool(extracted, digest, signal);
      await NodeFSP.chmod(extracted, 0o700);
      signal.throwIfAborted();
      beforePublish?.();
      await NodeFSP.rename(extracted, tool);
    } finally {
      await NodeFSP.rm(stage, { recursive: true, force: true });
    }
  }
  return tool;
}

export function reviewFeedback(output: string, target: string) {
  try {
    const result = JSON.parse(output);
    if (result.target !== target) return;
    if (
      result.decision === "dismissed" ||
      (result.decision === "annotated" && result.nothingToSend === true)
    )
      return "";
    if (
      result.decision === "annotated" &&
      typeof result.feedback === "string" &&
      result.feedback.trim()
    )
      return result.feedback;
  } catch {
    // Missing or malformed output is a failure, never a successful review.
  }
}

// Plannotator 0.29.29 includes the completed Save diff in crash recovery. Only
// omit that bookkeeping on read when it is the entire draft and the same bytes
// are still on disk. Keep the generation and all persisted copies intact.
export async function reviewDraft(plan: string, value: unknown): Promise<unknown> {
  if (!value || typeof value !== "object") return value;
  const draft = value as Record<string, unknown>;
  const changes = draft.savedFileChanges;
  if (!Array.isArray(changes) || changes.length !== 1) return value;
  const lists = ["annotations", "codeAnnotations", "globalAttachments"];
  for (const key of lists) {
    const items = draft[key];
    if (!Array.isArray(items) || items.length) return value;
  }
  const known = [...lists, "savedFileChanges", "draftGeneration", "ts"];
  if (Object.keys(draft).some((key) => !known.includes(key))) return value;
  const change = changes[0] as Record<string, unknown> | undefined;
  const source = change?.sourceSave as Record<string, unknown> | undefined;
  if (
    change?.path !== plan ||
    change.key !== "file:" + plan ||
    source?.enabled !== true ||
    source.kind !== "local-text-file" ||
    source.scope !== "single-file" ||
    source.path !== plan ||
    source.hash !== change.afterHash ||
    typeof change.afterText !== "string"
  )
    return value;

  // Open only the launcher's fixed path, never a path supplied by the draft.
  const file = await NodeFSP.open(
    plan,
    NodeFSP.constants.O_RDONLY | NodeFSP.constants.O_NOFOLLOW | NodeFSP.constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== source.size) return value;
    const bytes = await file.readFile();
    const hash = "sha256:" + NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    if (
      hash !== change.afterHash ||
      bytes.toString("utf8").replaceAll("\r\n", "\n") !== change.afterText
    )
      return value;
    return { ...draft, savedFileChanges: [] };
  } finally {
    await file.close();
  }
}

async function start(
  base: string,
  signal: AbortSignal,
  mods: ReturnType<typeof createLocalWebModStore>,
) {
  const root = await directory(base);
  const tool = await install(root, AbortSignal.any([signal, AbortSignal.timeout(180_000)]));
  const data = await directory(NodePath.join(root, "data"));
  const tmp = await directory(NodePath.join(data, "tmp"));
  const project = await directory(NodePath.join(data, "reviews"));
  const plan = NodePath.join(project, "Plan.md");
  const file = await NodeFSP.open(plan, "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  if (file) {
    try {
      await file.writeFile(
        "# Plan\n\nChoose Edit to replace this text with your Markdown. Save, then select a passage to comment.\n\nSend returns your feedback to this tab so you can copy it into chat.\n",
      );
    } finally {
      await file.close();
    }
  }
  if (!(await NodeFSP.lstat(plan)).isFile()) throw new Error("Invalid review file.");
  signal.throwIfAborted();
  const child = NodeChildProcess.spawn(
    "/usr/bin/sandbox-exec",
    ["-D", "ROOT=" + root, "-D", "DATA=" + data, "-p", policy, tool, "annotate", "--json", plan],
    {
      cwd: project,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: "/usr/bin:/bin",
        HOME: data,
        TMPDIR: tmp,
        PLANNOTATOR_DATA_DIR: data,
        PLANNOTATOR_INBOX_CONNECT: "0",
        PLANNOTATOR_INBOX_NOTES: "0",
        PLANNOTATOR_INBOX_TAILSCALE: "0",
        NO_ANON_PING: "1",
        PLANNOTATOR_AI: "disabled",
        PLANNOTATOR_SHARE: "disabled",
        PLANNOTATOR_BROWSER: "none",
        PLANNOTATOR_REMOTE: "0",
        PLANNOTATOR_JINA: "0",
        CI: "1",
      },
    },
  );
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    if (output.length < 8_388_608) output += chunk;
    else child.kill();
  });
  const exited = new Promise<string | undefined>((resolve) => {
    child.once("error", () => resolve(undefined));
    child.once("close", (code) => resolve(code === 0 ? reviewFeedback(output, plan) : undefined));
  });
  let closeGateway: (() => Promise<void>) | undefined;
  async function stop() {
    const closing = closeGateway;
    closeGateway = undefined;
    await closing?.().catch(() => {});
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    // oxlint-disable-next-line effecttsgo/global-timers -- Only force the foreground process we spawned.
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    await exited;
    clearTimeout(timer);
  }
  try {
    const ready = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
    const lines = NodeReadline.createInterface({ input: child.stderr, signal: ready });
    for await (const line of lines) {
      const port = /session ready: http:\/\/localhost:(\d+)\b/.exec(line)?.[1];
      if (!port || !child.pid) continue;
      const { stdout } = await exec(
        "/usr/sbin/lsof",
        ["-nP", "-a", "-p", String(child.pid), "-iTCP", "-sTCP:LISTEN", "-Fn"],
        { signal: ready },
      );
      if (stdout.replace(/^f[0-9]+\n/gm, "").trim() !== `p${child.pid}\nn127.0.0.1:${port}`)
        throw new Error("Unexpected review listener.");
      child.stderr.resume();
      // Keep the review session and its unsent annotations alive. The same reversible
      // installers run on first load, after navigation, and when a sibling is added.
      const token = NodeCrypto.randomBytes(32).toString("base64url");
      const gateway = await bindAppGateway(root, (gatewayPort) =>
        startLocalWebGateway({
          upstreamPort: Number(port),
          token,
          port: gatewayPort,
          jsonGet: { path: "/api/draft", map: (value) => reviewDraft(plan, value) },
        }),
      );
      closeGateway = gateway.close;
      signal.throwIfAborted();
      return {
        origin: gateway.origin,
        url: gateway.url,
        version,
        onLoaded: mods.live.open(signal, gateway.origin, [], {
          enabled: mods.enabled,
          script: updatePlannotatorMods,
        }),
        exited,
        guest: {
          storage: await directory(NodePath.join(root, "web")),
          headers: { [LOCAL_WEB_TOKEN_HEADER]: token },
        },
        stop,
      };
    }
    throw new Error("Review stopped before opening.");
  } catch (error) {
    await stop();
    throw error;
  }
}

export function createPlannotator(root: string) {
  const mods = createLocalWebModStore(root, async () => plannotatorMods);
  const tab = createAppTab({
    id: "plannotator",
    start: (signal) => start(root, signal, mods),
    remove: async () => {
      await NodeFSP.rm(NodePath.join(root, "runtime"), { recursive: true, force: true });
      await NodeFSP.rm(NodePath.join(root, "mods.json"), { force: true });
    },
  });
  return { tab, mods: mods.mods, setMod: mods.setMod };
}

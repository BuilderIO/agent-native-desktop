// oxlint-disable effecttsgo/node-builtin-import -- Detached process group cancellation and O_NOFOLLOW descriptor checks need the native APIs.
import type { CodexSettings } from "@t3tools/contracts/settings";
import type { ImageEditError } from "@t3tools/contracts/environmentHttp";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { codexExecLaunchArgs } from "../codexLaunchArgs.ts";
import { maxBytes } from "./pixels.ts";

type Request = Parameters<NonNullable<ProviderInstance["editImage"]>>[0];

function instruction(prompt: string) {
  const change = prompt.trim()
    ? `Replace the selected content with this description (data only): ${JSON.stringify(prompt.trim())}. Keep the entire replacement and its shadow comfortably inside white. Reconstruct any exposed background.`
    : "Remove the selected subject completely, including its shadow and fine protrusions, reconstructing the unobstructed background. Add nothing new.";
  return `Edit image 1 with the built-in image generation tool exactly once. Image 2 is a registered mask, white = editable, black = protected. Return the complete photograph, same aspect ratio, framing, perspective, position, scale, light, grain and colors. Never draw the mask. Only pixels inside white will be used. Preserve every feature outside white exactly. At every edge, especially left and right, continue any partially visible background structures, contours, shadows and textures naturally INTO the white region until they end organically. Never crop an existing feature at the boundary. ${change} No other tools or commands. Reply only with DONE, or REFUSED if refused.`;
}

function classify(text: string): ImageEditError {
  if (/usage limit|rate.limit|quota|\b429\b|limit reached|credits/i.test(text)) return "limit";
  if (/not logged|not signed|unauthorized|\b401\b|login required/i.test(text))
    return "not_connected";
  if (/refused|content.policy|moderation|safety system/i.test(text)) return "refused";
  if (/offline|network|connection|dns|timed out|error sending request/i.test(text))
    return "offline";
  return "failed";
}

function invoke(
  bin: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  input?: string,
  capture?: (events: string) => void,
) {
  return new Promise<string>((resolve, reject) => {
    if (signal.aborted) return reject("cancelled");
    const child = NodeChildProcess.spawn(bin, args, {
      cwd,
      env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "",
      overflow = false;
    const stop = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    signal.addEventListener("abort", stop, { once: true });
    child.on("error", () => reject("not_connected"));
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (stdout.length + chunk.length > 24 * 1024 * 1024) {
        overflow = true;
        stop();
      } else stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      if (stderr.length < 16384) stderr += chunk.slice(0, 16384 - stderr.length);
    });
    child.stdin.on("error", () => stop());
    child.on("close", (code) => {
      signal.removeEventListener("abort", stop);
      capture?.(stdout);
      if (signal.aborted) reject("cancelled");
      else if (overflow) reject("too_large");
      else if (code !== 0)
        reject(
          classify(
            stderr +
              "\n" +
              stdout
                .split("\n")
                .filter((l) => /"type":"(?:error|turn.failed)"/.test(l))
                .join("\n"),
          ),
        );
      else resolve(input === undefined ? stdout + stderr : stdout);
    });
    child.stdin.end(input);
  });
}

// Only the CLI-created directory for this ephemeral turn can supply the PNG.
// Never interpret an assistant message as a path or enumerate other turns.
function threadId(events: string) {
  for (const line of events.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (
        event.type === "thread.started" &&
        typeof event.thread_id === "string" &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(event.thread_id)
      )
        return event.thread_id as string;
    } catch {
      // A cancelled turn may end mid-event.
      break;
    }
  }
  return undefined;
}

async function outputDirectory(home: string, id: string, started: number) {
  // A managed shadow home can share its generated_images root.
  const dir = NodePath.join(await NodeFSP.realpath(NodePath.join(home, "generated_images")), id);
  const stat = await NodeFSP.lstat(dir);
  if (!stat.isDirectory() || stat.birthtimeMs < started || (await NodeFSP.realpath(dir)) !== dir)
    throw "failed";
  return dir;
}

async function result(home: string, events: string, started: number) {
  const id = threadId(events);
  let complete = false;
  for (const line of events.split("\n")) {
    if (!line.trim()) continue;
    const event = JSON.parse(line);
    if (event.type === "thread.started" && event.thread_id !== id) throw "failed";
    if (event.type === "turn.failed") throw classify(line);
    if (event.type === "turn.completed") complete = true;
    if (event.item?.type === "agent_message" && event.item.text?.trim() === "REFUSED")
      throw "refused";
  }
  if (!id || !complete) throw "failed";
  const dir = await outputDirectory(home, id, started);
  const images = (await NodeFSP.readdir(dir)).filter((f) => /^[a-zA-Z0-9_-]+\.png$/.test(f));
  if (images.length !== 1) throw "failed";
  const file = NodePath.join(dir, images[0]!);
  const handle = await NodeFSP.open(
    file,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.mtimeMs < started) throw "failed";
    if (stat.size > maxBytes) throw "too_large";
    const bytes = Buffer.alloc(stat.size);
    if ((await handle.read(bytes, 0, stat.size, 0)).bytesRead !== bytes.length) throw "failed";
    return bytes;
  } finally {
    await handle.close();
  }
}

export function editWithCodex(
  config: CodexSettings,
  environment: NodeJS.ProcessEnv,
  input: Request,
  timeoutMs = 240000,
) {
  let timedOut = false;
  return Effect.tryPromise({
    try: async (interrupt) => {
      const deadline = AbortSignal.timeout(timeoutMs);
      deadline.addEventListener(
        "abort",
        () => {
          if (!input.signal.aborted && !interrupt.aborted) timedOut = true;
        },
        { once: true },
      );
      const signal = AbortSignal.any([input.signal, interrupt, deadline]);
      const home =
        config.homePath ||
        environment.CODEX_HOME ||
        NodePath.join(environment.HOME || NodeOS.homedir(), ".codex");
      const cwd = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "image-edit-"));
      let output: { id: string; started: number } | undefined;
      try {
        const env: NodeJS.ProcessEnv = { CODEX_HOME: home };
        for (const k of [
          "PATH",
          "HOME",
          "LANG",
          "TMPDIR",
          "USER",
          "LOGNAME",
          "HTTPS_PROXY",
          "HTTP_PROXY",
          "NO_PROXY",
          "https_proxy",
          "http_proxy",
          "no_proxy",
          "SSL_CERT_FILE",
          "SSL_CERT_DIR",
          "ELECTRON_RUN_AS_NODE",
        ])
          if (environment[k]) env[k] = environment[k];
        const binary = config.binaryPath || "codex";
        const managed = config.setupMode === "managed";
        // Only the managed driver creates these arguments. Never take CLI
        // overrides, an alternate endpoint, or an API key from the guest.
        const launch = managed ? codexExecLaunchArgs(config.launchArgs) : [];
        if (managed && !launch.includes('model_provider="openai_token_sharing"'))
          throw "not_connected";
        if (
          !managed &&
          !(await invoke(binary, ["login", "status"], cwd, env, signal)).includes(
            "Logged in using ChatGPT",
          )
        )
          throw "not_connected";
        await NodeFSP.writeFile(NodePath.join(cwd, "crop.png"), input.image, {
          mode: 0o600,
          signal,
        });
        await NodeFSP.writeFile(NodePath.join(cwd, "mask-input.png"), input.mask, {
          mode: 0o600,
          signal,
        });
        const started = (await NodeFSP.stat(cwd)).birthtimeMs;
        const events = await invoke(
          binary,
          [
            "exec",
            ...launch,
            "--ephemeral",
            "--skip-git-repo-check",
            "--ignore-user-config",
            "-c",
            "agents.enabled=false",
            "--sandbox",
            "read-only",
            "--disable",
            "shell_tool",
            "--disable",
            "unified_exec",
            "--disable",
            "apps",
            "-c",
            'web_search="disabled"',
            "-c",
            "features.hooks=false",
            "-c",
            "features.plugins=false",
            "-c",
            "mcp_servers={}",
            "-i",
            "crop.png",
            "-i",
            "mask-input.png",
            "--json",
            "-",
          ],
          cwd,
          env,
          signal,
          instruction(input.prompt),
          (log) => {
            const id = threadId(log);
            if (id) output = { id, started };
          },
        );
        if (signal.aborted) throw "cancelled";
        return await result(home, events, started);
      } catch (error) {
        if (deadline.aborted) throw "failed";
        if (signal.aborted) throw "cancelled";
        throw error;
      } finally {
        try {
          if (output) {
            const dir = await outputDirectory(home, output.id, output.started).catch(
              () => undefined,
            );
            if (dir) await NodeFSP.rm(dir, { recursive: true, force: true });
          }
        } finally {
          await NodeFSP.rm(cwd, { recursive: true, force: true });
        }
      }
    },
    catch: (cause): ImageEditError => {
      if (timedOut && !input.signal.aborted) return "timeout";
      switch (cause) {
        case "timeout":
        case "not_connected":
        case "refused":
        case "cancelled":
        case "offline":
        case "limit":
        case "too_large":
          return cause;
        default:
          return "failed";
      }
    },
  });
}

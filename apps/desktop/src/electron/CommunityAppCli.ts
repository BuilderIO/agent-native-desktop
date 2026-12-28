// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Hands pinned public GitHub app installs to the an-mod CLI in a separate process group with bounded timeout and abort teardown.
import { fetchStoreDownload } from "./StoreDownload.ts";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { isValidCommunityRepo, isValidCommunityRevision } from "./CommunityApps.ts";
import { parseRepo } from "./GitHubApps.ts";
import {
  createAbortError,
  isAbortError,
  resolvePublicGitHubHead,
  verifyPublicGitHubRevision,
  type GitHubFetcher,
} from "./GitHubProvenance.ts";

export const AN_MOD_CLI_PACKAGE = "an-mod@^0.2.7";

export interface CommunityAppCliTarget {
  readonly repo: string;
  readonly owner: string;
  readonly name: string;
  readonly revision: string;
  readonly trustNote: string;
}

export type CommunityAppCliOutcome =
  | { readonly outcome: "opened"; readonly folder: string; readonly revision: string }
  | { readonly outcome: "source"; readonly folder: string; readonly revision: string }
  | { readonly outcome: "cancelled"; readonly revision: string };

interface CliExecOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeout: number;
  readonly maxBuffer: number;
  readonly signal?: AbortSignal;
}

export type CliExec = (
  file: string,
  args: readonly string[],
  options: CliExecOptions,
) => Promise<{ stdout: string }>;

export interface CommunityAppCliDeps {
  readonly checkRevoked: (revision: string) => Promise<void>;
  readonly env?: (home: string) => NodeJS.ProcessEnv;
  readonly exec?: CliExec;
  readonly fetcher?: GitHubFetcher;
  readonly home?: string;
  readonly tmp?: string;
}

const runLimitMs = 30 * 60_000;
const defaultKillGraceMs = 2_000;
export const cliShutdown = Symbol("launcher disposed");

/**
 * Runs a CLI command (such as `npx an-mod@^0.2.7`) in its own POSIX process group so aborting
 * `signal` or hitting `timeout` tears down `npx` together with its child build/git processes.
 * Keep only a bounded tail of npm diagnostics. Never display raw stderr.
 */
export const execCliProcess: CliExec = (file, args, options) => {
  if (options.signal?.aborted) return Promise.reject(createAbortError(options.signal.reason));
  return new Promise((resolve, reject) => {
    const isPosix = HostProcess.Platform.defaultValue() !== "win32";
    const child = NodeChildProcess.spawn(file, [...args], {
      cwd: options.cwd,
      env: { ...options.env, AN_MOD_SUPERVISED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: isPosix,
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let diagnostics = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      diagnostics = (diagnostics + chunk).slice(-8192);
    });
    let size = 0;
    let exited = false;
    let settled = false;
    let terminating = false;
    let aborted = false;
    let timedOut = false;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      timeoutTimer = undefined;
      killTimer = undefined;
      options.signal?.removeEventListener("abort", onAbort);
    };

    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };

    // npx may exit on SIGTERM while a descendant keeps running. Kill the
    // group again as soon as the leader exits, before settling cancellation.
    const signalGroup = (sig: NodeJS.Signals) => {
      const pid = child.pid;
      if (isPosix && pid && pid > 1) {
        try {
          process.kill(-pid, sig);
          return;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
        }
      }
      if (exited) return;
      try {
        child.kill(sig);
      } catch {
        // Process already exited.
      }
    };

    const terminate = (why: "abort" | "timeout") => {
      if (why === "abort") aborted = true;
      else timedOut = true;
      if (terminating || exited) return;
      terminating = true;
      // Quitting Desktop can stop the event loop before a grace timer fires.
      if (options.signal?.reason === cliShutdown) return signalGroup("SIGKILL");
      signalGroup("SIGTERM");
      killTimer = setTimeout(() => {
        killTimer = undefined;
        signalGroup("SIGKILL");
      }, defaultKillGraceMs);
      killTimer.unref();
    };

    const onAbort = () => terminate("abort");
    options.signal?.addEventListener("abort", onAbort, { once: true });

    if (options.timeout > 0) {
      timeoutTimer = setTimeout(() => terminate("timeout"), options.timeout);
      timeoutTimer.unref();
    }

    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= options.maxBuffer) chunks.push(chunk);
    });

    child.on("error", (error) => {
      exited = true;
      settle(() => reject(aborted ? createAbortError(options.signal?.reason) : error));
    });

    child.on("exit", () => {
      exited = true;
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = undefined;
        signalGroup("SIGKILL");
      }
      if (aborted || timedOut) {
        child.stdout.destroy();
        child.stderr.destroy();
        settle(() =>
          reject(
            aborted
              ? createAbortError(options.signal?.reason)
              : Object.assign(new Error(`${file} timed out`), { code: "ETIMEDOUT" }),
          ),
        );
      }
    });

    child.on("close", (code) => {
      exited = true;
      settle(() => {
        if (aborted) return reject(createAbortError(options.signal?.reason));
        if (timedOut)
          return reject(Object.assign(new Error(`${file} timed out`), { code: "ETIMEDOUT" }));
        const stdout = Buffer.concat(chunks).toString("utf8");
        if (code === 0 && size <= options.maxBuffer) resolve({ stdout });
        else if (/No matching version found for (?:@agent-native\/mod|an-mod)@/i.test(diagnostics))
          reject(Object.assign(new Error("Installer version unavailable"), { code: "ETARGET" }));
        else reject(Object.assign(new Error(`an-mod exited with ${code}`), { stdout }));
      });
    });

    if (options.signal?.aborted) onAbort();
  });
};

export async function awaitConfirmWithSignal<T>(
  confirm: (target: T) => Promise<boolean>,
  target: T,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted) return false;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<false>((resolve) => {
    onAbort = () => resolve(false);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const approved = await Promise.race([confirm(target), aborted]);
    return approved && !signal.aborted;
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

const defaultEnv = (home: string): NodeJS.ProcessEnv => ({
  ...process.env,
  HOME: home,
  PATH: [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
    .filter(Boolean)
    .join(NodePath.delimiter),
  GIT_TERMINAL_PROMPT: "0",
});

export function communityAppTrustNote(owner: string) {
  return `Only install if you trust @${owner}. This code hasn’t been independently reviewed. Community code can change any part of the app. It could read your files, run commands or send data over the internet.`;
}

/** The text an error from the CLI shows. Only its own `error` field, short and without control characters. */
export function cliError(error: unknown) {
  if ((error as NodeJS.ErrnoException | null)?.code === "ETARGET")
    return "This install needs an-mod 0.2.7 or a compatible update. That version is unavailable from npm. Try again later.";
  const out = (error as { stdout?: unknown } | null)?.stdout;
  try {
    const { state, error: message } = JSON.parse(typeof out === "string" ? out : "") as {
      state?: unknown;
      error?: unknown;
    };
    if (state === "needs_resolution")
      return m(msg("This mod doesn’t fit this version of the app. Ask your agent to adapt it."));
    if (typeof message === "string" && message.trim()) {
      const text = message
        .replace(/[\p{Cc}\p{Bidi_Control}]+/gu, " ")
        .trim()
        .slice(0, 300);
      return /expect-patch/.test(text)
        ? "The an-mod command line tool does not support this yet. Try again after it updates."
        : text;
    }
  } catch {
    // Not JSON: fall through to the general message.
  }
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT"
    ? "Install Node.js 22.18 or newer, then try again."
    : "Could not prepare this app. Check that Node.js 22.18 or newer, Git and a network connection are available.";
}

/**
 * Hands an arbitrary public GitHub repository install to `an-mod app owner/repo@<sha> --dir <parent> --yes --json`.
 * Pins HEAD to an exact 40-character SHA when unpinned, proves default-branch ancestry for explicit
 * SHAs, checks revocations before confirmation and again before execution, and requires explicit
 * confirmation before any repository code runs.
 */
export function createCommunityAppCli(deps: CommunityAppCliDeps) {
  const exec = deps.exec ?? execCliProcess;
  const fetcher = deps.fetcher ?? fetchStoreDownload;
  const buildEnv = deps.env ?? defaultEnv;
  const controllers = new Set<AbortController>();
  let running = false;

  async function resolvePin(
    repo: string,
    revision: string | undefined,
    signal?: AbortSignal,
  ): Promise<string> {
    const [owner, name] = repo.split("/") as [string, string];
    if (revision !== undefined) {
      if (!isValidCommunityRevision(revision))
        throw new Error("Pin the install to the full 40-character commit.");
      return verifyPublicGitHubRevision(
        fetcher,
        owner,
        name,
        revision,
        signal ? { signal } : undefined,
      );
    }
    return resolvePublicGitHubHead(fetcher, owner, name, signal ? { signal } : undefined);
  }

  return {
    async install(
      repoInput: string,
      options: {
        readonly revision?: string;
        readonly name?: string;
        readonly confirm: (target: CommunityAppCliTarget) => Promise<boolean>;
        readonly signal?: AbortSignal;
      },
    ): Promise<CommunityAppCliOutcome> {
      const repo = parseRepo(repoInput);
      if (!isValidCommunityRepo(repo))
        throw new Error("Enter a GitHub repository as owner/name or a github.com URL.");
      const [owner, repoShort] = repo.split("/") as [string, string];
      const runController = new AbortController();
      controllers.add(runController);
      const signal = options.signal
        ? AbortSignal.any([runController.signal, options.signal])
        : runController.signal;
      let revision = options.revision ?? "";
      let acquired = false;
      try {
        if (signal.aborted) return { outcome: "cancelled", revision };
        revision = await resolvePin(repo, options.revision, signal);
        if (signal.aborted) return { outcome: "cancelled", revision };
        await deps.checkRevoked(revision);
        if (signal.aborted) return { outcome: "cancelled", revision };
        if (running) throw new Error("Another app is being prepared. Wait for it to finish.");
        running = true;
        acquired = true;
        const target: CommunityAppCliTarget = {
          repo,
          owner,
          name: options.name?.trim() || repoShort,
          revision,
          trustNote: communityAppTrustNote(owner),
        };
        if (!(await awaitConfirmWithSignal(options.confirm, target, signal)))
          return { outcome: "cancelled", revision };
        // Re-check revocations right before spawning the CLI so a withdrawal during prompt aborts.
        await deps.checkRevoked(revision);
        if (signal.aborted) return { outcome: "cancelled", revision };
        const home = await NodeFSP.realpath(
          deps.home ?? (process.env.AGENT_NATIVE_PROFILE_ROOT || NodeOS.homedir()),
        );
        const parent = NodePath.join(home, "Agent Native Source");
        await NodeFSP.mkdir(parent, { recursive: true });
        if ((await NodeFSP.realpath(parent)) !== parent)
          throw new Error("A link is already where this app would be saved.");
        await using staging = await NodeFSP.mkdtempDisposable(
          NodePath.join(deps.tmp ?? NodeOS.tmpdir(), "community-app-cli-"),
        );
        if (signal.aborted) return { outcome: "cancelled", revision };
        let result: unknown;
        try {
          const { stdout } = await exec(
            "npx",
            [
              "--yes",
              AN_MOD_CLI_PACKAGE,
              "app",
              `${repo}@${revision}`,
              "--dir",
              parent,
              "--yes",
              "--json",
            ],
            {
              cwd: staging.path,
              env: buildEnv(home),
              timeout: runLimitMs,
              maxBuffer: 1 << 20,
              signal,
            },
          );
          result = JSON.parse(stdout);
        } catch (error) {
          if (signal.aborted || isAbortError(error)) return { outcome: "cancelled", revision };
          throw new Error(cliError(error), { cause: error });
        }
        const { state, root, source } = (result ?? {}) as Record<string, unknown>;
        if (state !== "started" && state !== "source_ready")
          throw new Error("Could not prepare this app. Open the folder to check it.");
        const reported = typeof source === "string" ? source : root;
        const real =
          typeof reported === "string" && NodePath.isAbsolute(reported)
            ? await NodeFSP.realpath(reported).catch(() => undefined)
            : undefined;
        const folder = real?.startsWith(parent + NodePath.sep) || real === parent ? real : parent;
        return state === "started"
          ? { outcome: "opened", folder, revision }
          : { outcome: "source", folder, revision };
      } catch (error) {
        if (signal.aborted || isAbortError(error)) return { outcome: "cancelled", revision };
        throw error;
      } finally {
        controllers.delete(runController);
        if (acquired) running = false;
      }
    },

    dispose() {
      for (const controller of controllers) controller.abort(cliShutdown);
      controllers.clear();
    },
  };
}

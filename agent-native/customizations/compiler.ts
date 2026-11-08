import * as NodePerfHooks from "node:perf_hooks";
// @effect-diagnostics nodeBuiltinImport:off -- This host adapter owns local files, subprocesses, and Electron protocol callbacks outside Effect.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as Schema from "effect/Schema";
import {
  AppCustomizationStatus,
  AppCustomizationAppId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { createCommandRunner, buildEnvironment, type CommandRunner } from "./process.ts";
import { sparseForkSource, verifyClientAssets } from "./source.ts";

const decodeStatus = Schema.decodeUnknownSync(AppCustomizationStatus);
const isCustomizationAppId = Schema.is(AppCustomizationAppId);
const lanes = new Map<string, Promise<void>>();

export class AppCompiler {
  readonly root: string;
  private readonly nodePath: string;
  private readonly pnpmManifest: string;
  private readonly platform: NodeJS.Platform;
  private readonly runCommand: CommandRunner;
  constructor(root: string, nodePath: string, platform: NodeJS.Platform, pnpmManifest: string) {
    this.pnpmManifest = pnpmManifest;
    this.platform = platform;
    this.runCommand = createCommandRunner(platform);
    this.root = root;
    this.nodePath = nodePath;
  }
  directory(appId: string) {
    if (!isCustomizationAppId(appId)) throw new Error("App is not in the customization catalog");
    return NodePath.join(this.root, appId);
  }
  async status(appId: string): Promise<AppCustomizationStatus> {
    try {
      return decodeStatus(
        JSON.parse(
          await NodeFSP.readFile(NodePath.join(this.directory(appId), "state.json"), "utf8"),
        ),
      );
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      return {
        appId,
        phase: "absent",
        workspaceRoot: null,
        projectId: null,
        baselineSha: null,
        sourceRoot: null,
        artifactPath: null,
        previousArtifactPath: null,
        error: null,
      };
    }
  }
  private async save(state: AppCustomizationStatus) {
    const directory = this.directory(state.appId);
    await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = NodePath.join(directory, `state-${NodeCrypto.randomUUID()}.tmp`);
    await NodeFSP.writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    await NodeFSP.rename(temporary, NodePath.join(directory, "state.json"));
  }
  async registerProject(appId: string, projectId: ProjectId) {
    const state = await this.status(appId);
    await this.save({ ...state, projectId });
    return this.status(appId);
  }
  async selectThread(appId: string, threadId: ThreadId, editableRoot?: string) {
    const state = await this.status(appId);
    await this.save({ ...state, threadId, ...(editableRoot ? { editableRoot } : {}) });
    return this.status(appId);
  }
  async execute(
    appId: string,
    operation: "prepare" | "apply" | "sync",
    sourceRoot?: string,
    signal?: AbortSignal,
    target?: { threadId: ThreadId; editableRoot: string },
  ) {
    const previous = lanes.get(this.root) ?? Promise.resolve();
    let release: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    lanes.set(this.root, pending);
    await previous;
    let state: AppCustomizationStatus | undefined;
    const update = async (values: Partial<AppCustomizationStatus>) => {
      if (!state) throw new Error("App state is unavailable");
      state = { ...state, ...values };
      await this.save(state);
    };
    try {
      state = await this.status(appId);
      if (target) await update(target);
      if (!state.workspaceRoot) {
        const copyStarted = NodePerfHooks.performance.now();
        if (!sourceRoot) {
          try {
            sourceRoot = (
              await NodeFSP.readFile(NodePath.join(this.root, "source-workspace"), "utf8")
            ).trim();
          } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
              throw error;
            sourceRoot = (await this.status("mail-2")).sourceRoot ?? undefined;
          }
        }
        if (!sourceRoot || !NodePath.isAbsolute(sourceRoot))
          throw new Error(
            "Choose the local app-source workspace first. This app's source is not publicly distributed yet.",
          );
        const sha = await this.runCommand("git", ["rev-parse", "HEAD"], sourceRoot);
        const source = NodePath.join(this.directory(appId), "source");
        await update({ phase: "preparing", error: null });
        await NodeFSP.writeFile(NodePath.join(this.root, "source-workspace"), sourceRoot, {
          mode: 0o600,
        });
        const temporary = `${source}-${NodeCrypto.randomUUID()}`;
        try {
          await this.runCommand(
            "git",
            [
              "clone",
              "--no-local",
              "--depth=1",
              "--single-branch",
              "--filter=blob:none",
              "--no-checkout",
              sourceRoot,
              temporary,
            ],
            this.directory(appId),
            undefined,
            undefined,
            signal,
          );
          await sparseForkSource(temporary, sha, appId, this.runCommand);
          await this.runCommand("git", ["checkout", "-b", "my-app", sha], temporary);
          await NodeFSP.rename(temporary, source);
        } catch (error) {
          await NodeFSP.rm(temporary, { recursive: true, force: true });
          throw error;
        }
        await NodeFSP.writeFile(
          NodePath.join(source, "AGENTS.md"),
          [
            "# Personal app source",
            "",
            `Edit templates/${appId} and any client code in packages/core or packages/toolkit.`,
            "Server actions, database schema and environment files are not deployed by this client-only workspace. Explain server requirements instead of pretending they work.",
            "Use this project's normal thread, diff, checkpoints and revert. Do not create another runner or development server. Apply in the app header builds and activates the client.",
            "Keep existing action contracts, auth, route behavior, localization, and client-health signals. Do not edit .env files.",
            "",
          ].join("\n"),
        );
        await NodeFSP.cp(
          NodePath.join(source, "templates", appId),
          NodePath.join(this.directory(appId), "baseline-source"),
          { recursive: true },
        );
        await update({
          phase: "editing",
          workspaceRoot: source,
          baselineSha: sha,
          sourceRoot,
          timings: { copyMs: NodePerfHooks.performance.now() - copyStarted },
        });
      }
      const workspace = state.editableRoot ?? state.workspaceRoot;
      if (!workspace) throw new Error("App source is unavailable");
      if (operation === "prepare") return state;
      if (state.editableRoot && state.workspaceRoot) {
        const original = await this.runCommand(
          "git",
          ["rev-parse", "--path-format=absolute", "--git-common-dir"],
          state.workspaceRoot,
        );
        const editable = await this.runCommand(
          "git",
          ["rev-parse", "--path-format=absolute", "--git-common-dir"],
          workspace,
        );
        if ((await NodeFSP.realpath(original)) !== (await NodeFSP.realpath(editable)))
          throw new Error("The selected thread does not belong to this app's source repository");
      }
      const pnpm = NodePath.join(NodePath.dirname(this.pnpmManifest), "bin/pnpm.mjs").replace(
        /\.asar([/\\])/,
        ".asar.unpacked$1",
      );
      const bin = NodePath.join(this.root, "toolchain", "bin");
      await NodeFSP.mkdir(bin, { recursive: true, mode: 0o700 });
      const node = NodePath.join(bin, this.platform === "win32" ? "node.cmd" : "node");
      if (this.platform === "win32") await NodeFSP.writeFile(node, `@"${this.nodePath}" %*\r\n`);
      else {
        try {
          if ((await NodeFSP.readlink(node)) !== this.nodePath) await NodeFSP.unlink(node);
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        }
        try {
          await NodeFSP.symlink(this.nodePath, node);
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
        }
      }
      const pm = (args: string[], cwd = workspace, extra: NodeJS.ProcessEnv = {}) =>
        this.runCommand(
          this.nodePath,
          [pnpm, ...args],
          cwd,
          {
            ...buildEnvironment(),
            PATH: `${bin}${NodePath.delimiter}${buildEnvironment().PATH ?? ""}`,
            ELECTRON_RUN_AS_NODE: "1",
            ...extra,
          },
          4_000_000,
          signal,
        );
      const inspect = async (directory: string): Promise<void> => {
        for (const entry of await NodeFSP.readdir(directory, { withFileTypes: true })) {
          if (["node_modules", ".git", "build", "dist", ".output"].includes(entry.name)) continue;
          if (
            /^\.env(?:\.|$)/.test(entry.name) &&
            !/\.(?:example|sample|template)$/.test(entry.name)
          )
            throw new Error("Remove environment files before building a client-only workspace");
          if (entry.isDirectory()) await inspect(NodePath.join(directory, entry.name));
        }
      };
      await inspect(workspace);
      const changedServer = await this.runCommand(
        "git",
        [
          "diff",
          state.baselineSha ?? "HEAD",
          "--name-only",
          "--",
          `templates/${appId}/actions`,
          `templates/${appId}/server`,
          `templates/${appId}/drizzle`,
          "packages/core/src/server",
        ],
        workspace,
      );
      const untracked = await this.runCommand(
        "git",
        [
          "ls-files",
          "--others",
          "--exclude-standard",
          "--",
          `templates/${appId}/actions`,
          `templates/${appId}/server`,
          `templates/${appId}/drizzle`,
          "packages/core/src/server",
        ],
        workspace,
      );
      if (changedServer || untracked)
        throw new Error("Server changes need a separate runtime. The hosted server is unchanged.");
      await update({ phase: "installing", error: null });
      const digest = NodeCrypto.createHash("sha256");
      for (const file of ["pnpm-lock.yaml", "package.json", `templates/${appId}/package.json`])
        digest.update(await NodeFSP.readFile(NodePath.join(workspace, file)));
      const hash = digest.digest("hex"),
        stamp = NodePath.join(this.directory(appId), "dependencies");
      let installed: string | null = null;
      try {
        installed = await NodeFSP.readFile(stamp, "utf8");
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
      const installStarted = NodePerfHooks.performance.now();
      if (hash !== installed) {
        await pm([
          "install",
          "--ignore-scripts",
          "--frozen-lockfile",
          "--filter",
          `${appId}...`,
          "--store-dir",
          NodePath.join(this.root, "pnpm-store"),
        ]);
        await NodeFSP.writeFile(stamp, hash);
      }
      await update({
        phase: "building",
        timings: {
          ...state.timings,
          installMs: NodePerfHooks.performance.now() - installStarted,
        },
      });
      const buildStarted = NodePerfHooks.performance.now();
      await pm([
        "--workspace-concurrency=2",
        "--filter",
        "@agent-native/toolkit...",
        "run",
        "build",
      ]);
      const app = NodePath.join(workspace, "templates", appId);
      const baselineStamp = NodePath.join(this.directory(appId), "baseline-recorded");
      try {
        await NodeFSP.access(baselineStamp);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        await pm(
          [
            "exec",
            "agent-native",
            "template",
            "baseline",
            ".",
            "--template",
            appId,
            "--source",
            NodePath.join(this.directory(appId), "baseline-source"),
            "--ref",
            state.baselineSha ?? "local",
          ],
          app,
        );
        await NodeFSP.writeFile(baselineStamp, "1");
      }
      if (operation === "sync") {
        const upstream = sourceRoot ?? state.sourceRoot;
        if (!upstream || !NodePath.isAbsolute(upstream))
          throw new Error("Upstream source workspace is unavailable");
        const dirty = await this.runCommand(
          "git",
          ["status", "--porcelain", "--", `templates/${appId}`],
          upstream,
        );
        if (dirty) throw new Error("Commit the incoming template before syncing it");
        const sha = await this.runCommand("git", ["rev-parse", "HEAD"], upstream);
        await pm(
          [
            "exec",
            "agent-native",
            "template",
            "sync",
            ".",
            "--template",
            appId,
            "--source",
            NodePath.join(upstream, "templates", appId),
            "--to",
            sha,
            "--force",
          ],
          app,
        );
      }
      await pm(["exec", "agent-native", "build", "--client-only"], app, {
        AGENT_NATIVE_BUILD_SHA: state.baselineSha ?? "",
      });
      const output = NodePath.join(app, "build", "client");
      await verifyClientAssets(output);
      const artifact = NodePath.join(this.directory(appId), "builds", NodeCrypto.randomUUID());
      await NodeFSP.cp(output, artifact, { recursive: true, dereference: true });
      await NodeFSP.access(NodePath.join(artifact, "index.html"));
      const keep = new Set([artifact, state.artifactPath, state.previousArtifactPath]);
      for (const entry of await NodeFSP.readdir(NodePath.dirname(artifact), {
        withFileTypes: true,
      })) {
        const candidate = NodePath.join(NodePath.dirname(artifact), entry.name);
        if (entry.isDirectory() && !keep.has(candidate))
          await NodeFSP.rm(candidate, { recursive: true });
      }
      await update({
        timings: { ...state.timings, buildMs: NodePerfHooks.performance.now() - buildStarted },
        phase: "ready",
        previousArtifactPath: state.artifactPath,
        artifactPath: artifact,
      });
      return state;
    } catch (error) {
      if (state)
        await update({
          phase: "error",
          error: error instanceof Error ? error.message : String(error),
        });
      throw error;
    } finally {
      release();
      if (lanes.get(this.root) === pending) lanes.delete(this.root);
    }
  }
}

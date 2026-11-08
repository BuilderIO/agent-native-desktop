// @effect-diagnostics nodeBuiltinImport:off -- This host adapter owns local files, subprocesses, and Electron protocol callbacks outside Effect.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect } from "vite-plus/test";
import { it } from "@effect/vitest";
import { AppCompiler } from "./compiler.ts";
import { createCommandRunner } from "./process.ts";

async function fixture(platform: NodeJS.Platform, executable: string) {
  const runCommand = createCommandRunner(platform);
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "app-customization-"));
  const upstream = NodePath.join(root, "upstream");
  await NodeFSP.mkdir(NodePath.join(upstream, "templates", "mail-2"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(upstream, "package.json"),
    JSON.stringify({ name: "workspace", private: true }),
  );
  await NodeFSP.writeFile(
    NodePath.join(upstream, "templates", "mail-2", "package.json"),
    JSON.stringify({ name: "mail-2" }),
  );
  await NodeFSP.writeFile(
    NodePath.join(upstream, "templates", "mail-2", "inbox.ts"),
    "export const density = 32;",
  );
  await NodeFSP.mkdir(NodePath.join(upstream, "templates", "tasks-2"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(upstream, "templates", "tasks-2", "package.json"),
    JSON.stringify({ name: "tasks-2" }),
  );
  await NodeFSP.writeFile(
    NodePath.join(upstream, "templates", "tasks-2", "board.ts"),
    "export const columns = 3;",
  );
  await runCommand("git", ["init", "-q"], upstream);
  await runCommand("git", ["add", "."], upstream);
  await runCommand(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "initial"],
    upstream,
  );
  return {
    root,
    upstream,
    runCommand,
    compiler: new AppCompiler(
      NodePath.join(root, "state"),
      executable,
      platform,
      "unused-by-source-only-fixture",
    ),
  };
}

describe("app source lifecycle", () => {
  it.live(
    "retains editable source and its original base across restarts without creating a server",
    () =>
      Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        const executable = yield* HostProcess.ExecutablePath;
        yield* Effect.promise(async () => {
          const { root, upstream, compiler, runCommand } = await fixture(platform, executable);
          try {
            const state = await compiler.execute("mail-2", "prepare", upstream);
            if (!state.workspaceRoot) throw new Error("Missing project root");
            await NodeFSP.writeFile(
              NodePath.join(state.workspaceRoot, "templates", "mail-2", "inbox.ts"),
              "export const density = 24;",
            );
            const restarted = new AppCompiler(
              compiler.root,
              executable,
              platform,
              "unused-by-source-only-fixture",
            );
            expect(await restarted.status("mail-2")).toEqual(state);
            expect(
              await NodeFSP.readFile(
                NodePath.join(state.workspaceRoot, "templates", "mail-2", "inbox.ts"),
                "utf8",
              ),
            ).toContain("24");
            expect(
              await NodeFSP.readFile(
                NodePath.join(compiler.directory("mail-2"), "baseline-source", "inbox.ts"),
                "utf8",
              ),
            ).toContain("32");
            expect(await runCommand("git", ["rev-parse", "HEAD"], state.workspaceRoot)).toBe(
              state.baselineSha,
            );
            const otherApp = await restarted.execute("tasks-2", "prepare");
            expect(otherApp.sourceRoot).toBe(upstream);
            expect(otherApp.workspaceRoot).not.toBe(state.workspaceRoot);
            if (!otherApp.workspaceRoot) throw new Error("Missing second app source");
            expect(
              await NodeFSP.readFile(
                NodePath.join(otherApp.workspaceRoot, "templates", "tasks-2", "board.ts"),
                "utf8",
              ),
            ).toContain("columns = 3");
            expect(
              await NodeFSP.readFile(
                NodePath.join(state.workspaceRoot, "templates", "mail-2", "inbox.ts"),
                "utf8",
              ),
            ).toContain("24");
          } finally {
            await NodeFSP.rm(root, { recursive: true, force: true });
          }
        });
      }),
  );
  it.live(
    "refuses committed server edits against the immutable base and retains the last good build",
    () =>
      Effect.gen(function* () {
        const platform = yield* HostProcess.Platform;
        const executable = yield* HostProcess.ExecutablePath;
        yield* Effect.promise(async () => {
          const { root, upstream, compiler, runCommand } = await fixture(platform, executable);
          try {
            const state = await compiler.execute("mail-2", "prepare", upstream);
            if (!state.workspaceRoot) throw new Error("Missing project root");
            const artifact = NodePath.join(compiler.directory("mail-2"), "builds", "last-good");
            await NodeFSP.mkdir(artifact, { recursive: true });
            await NodeFSP.writeFile(NodePath.join(artifact, "index.html"), "last good");
            await NodeFSP.writeFile(
              NodePath.join(compiler.directory("mail-2"), "state.json"),
              JSON.stringify({ ...state, phase: "ready", artifactPath: artifact }),
            );
            const actions = NodePath.join(state.workspaceRoot, "templates", "mail-2", "actions");
            await NodeFSP.mkdir(actions);
            await NodeFSP.writeFile(
              NodePath.join(actions, "change.ts"),
              "export const changed = true;",
            );
            await runCommand("git", ["add", "."], state.workspaceRoot);
            await runCommand(
              "git",
              [
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "commit",
                "-qm",
                "server edit",
              ],
              state.workspaceRoot,
            );
            await expect(compiler.execute("mail-2", "apply")).rejects.toThrow("Server changes");
            expect(await compiler.status("mail-2")).toMatchObject({
              phase: "error",
              artifactPath: artifact,
            });
            expect(await NodeFSP.readFile(NodePath.join(artifact, "index.html"), "utf8")).toBe(
              "last good",
            );
          } finally {
            await NodeFSP.rm(root, { recursive: true, force: true });
          }
        });
      }),
  );
});

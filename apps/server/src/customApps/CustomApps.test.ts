import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { CustomAppLocalPreview } from "@t3tools/contracts/customApps";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as CustomApps from "./CustomApps.ts";
import * as LocalAppPreview from "./LocalAppPreview.ts";
import { localPreviewRunner } from "./localPreviewRunner.ts";
import { localServerRunner } from "./localServerRunner.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const branch = "custom/octocat/tasks-2";
const sha = "a".repeat(40);
const modRevision = "4f0bcba38e";
const labsManifest = (id: string) => ({
  id,
  name: id,
  tagline: "A labs mod.",
  app: "tasks-2",
  author: { name: "Labs Author", github: "labs-author" },
  version: "2.0.0",
  previewKind: "board",
});
const updatedAt = "2026-01-01T00:00:00.000Z";
const snapshotEnv = (): NodeJS.ProcessEnv => ({ ...process.env });
const applyEnv = (overrides: Record<string, string | undefined>) => {
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
};
const restoreEnv = (saved: NodeJS.ProcessEnv, names: ReadonlyArray<string>) => {
  for (const name of names) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
};
const withEnv = <A, E, R>(
  overrides: Record<string, string | undefined>,
  effect: Effect.Effect<A, E, R>,
) => {
  const saved = snapshotEnv();
  return Effect.sync(() => applyEnv(overrides)).pipe(
    Effect.andThen(effect),
    Effect.ensuring(Effect.sync(() => restoreEnv(saved, Object.keys(overrides)))),
  );
};
// realGit runs git for real (gh, pnpm and python3 stay faked), against a labs remote the test makes.
const setup = Effect.fn("CustomAppsTest.setup")(function* (
  options: { realGit?: boolean; localAppEditingEnabled?: boolean; appId?: string } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const { join } = yield* Path.Path;
  const realRunner = yield* ProcessRunner.make();
  const base = yield* fs.makeTempDirectoryScoped({ prefix: "t3-custom-apps-" });
  const root = join(base, "custom-apps");
  const appId = options.appId ?? "tasks-2";
  const path = join(root, "worktrees", appId);
  const calls: ProcessRunner.ProcessRunInput[] = [];
  const auth = { signedIn: true, repoStatus: 200 };
  const install = {
    gate: undefined as Deferred.Deferred<void> | undefined,
    started: yield* Deferred.make<void>(),
    frozenStderr: "",
    timeoutStep: "",
  };
  const local = {
    exists: false,
    branch,
    dirty: false,
    merging: false,
    mergeConflict: false,
    conflicts: [] as string[],
    logOutput: "",
    labs: {} as Record<string, string>,
    fail: "",
    // realGit only: runs before each git command, to change the repository mid-operation.
    beforeGit: undefined as ((args: ReadonlyArray<string>) => Effect.Effect<void>) | undefined,
  };
  const runner = Layer.succeed(ProcessRunner.ProcessRunner, {
    run: Effect.fn("CustomAppsTest.run")(function* (input: ProcessRunner.ProcessRunInput) {
      calls.push(input);
      const args = input.args;
      let stdout = "";
      let code = 0;
      let stderr = "";
      if (input.command === "gh" && args[0] === "auth") {
        if (args[1] === "login") {
          auth.signedIn = true;
          input.onStderrChunk?.(
            new TextEncoder().encode("! First copy your one-time code: ABCD-1234\n"),
          );
        } else if (!auth.signedIn && !input.env?.GH_TOKEN) {
          code = 1;
          stderr = "You are not logged into any GitHub hosts.";
        } else stderr = "Logged in to github.com account octocat";
      } else if (input.command === "python3" || input.command === "pnpm") {
        if (input.command === "pnpm" && args.includes("install") && install.gate) {
          yield* Deferred.succeed(install.started, undefined);
          yield* Deferred.await(install.gate);
        }
        if (install.frozenStderr && args.includes("--frozen-lockfile")) {
          code = 1;
          stderr = install.frozenStderr;
        }
      } else if (input.command === "gh") {
        if (args.includes("repos/BuilderIO/agent-native-labs")) {
          code = auth.repoStatus === 200 ? 0 : 1;
          stdout = `HTTP/2 ${auth.repoStatus}\n`;
        } else if (args[1] === "user") {
          if (!auth.signedIn && !input.env?.GH_TOKEN) {
            code = 1;
            stderr = "You are not logged into any GitHub hosts.";
          } else stdout = "octocat\n";
        } else {
          return yield* Effect.die(`Unexpected remote gh call: ${args.join(" ")}`);
        }
      } else if (options.realGit) {
        if (local.beforeGit) yield* local.beforeGit(args);
        return yield* realRunner.run(input);
      } else {
        switch (args[0]) {
          case "clone":
            yield* fs.makeDirectory(join(args.at(-1)!, ".git"), { recursive: true });
            break;
          case "fetch":
          case "update-ref":
            break;
          case "config":
            if (args[1] === "--get") code = 1;
            break;
          case "show-ref":
            code = local.exists ? 0 : 1;
            break;
          case "worktree":
            if (args[1] === "add" && args.at(-2) !== path) {
              yield* fs.makeDirectory(args.at(-2)!, { recursive: true });
            } else if (args[1] === "add") {
              local.exists = true;
              yield* fs.makeDirectory(join(path, "templates", appId), {
                recursive: true,
              });
            } else if (args[1] === "remove") yield* fs.remove(args.at(-1)!, { recursive: true });
            break;
          case "branch":
            if (args[1] === "--show-current") stdout = local.branch;
            else if (args[1] === "-D") local.exists = false;
            break;
          case "rev-list":
            stdout = "0\n";
            break;
          case "diff":
            stdout = local.conflicts.join("\0");
            break;
          case "status":
            stdout = local.dirty ? ` M templates/${appId}/app.tsx\n` : "";
            break;
          case "rev-parse":
            if (args.includes("--git-path")) {
              stdout = join(root, "exclude");
              break;
            }
            if (args.includes("MERGE_HEAD")) code = local.merging ? 0 : 1;
            else if (args.includes("REVERT_HEAD")) code = 1;
            else if (args.some((arg) => arg.startsWith("refs/heads/mod/"))) code = 1;
            else stdout = sha;
            break;
          case "check-ignore":
            code = 1;
            break;
          case "add":
          case "sparse-checkout":
          case "checkout":
            break;
          case "commit":
            if (args[2]?.includes("This reverts commit ") && local.fail !== "commit") {
              local.logOutput = "";
            }
            local.dirty = false;
            local.merging = false;
            break;
          case "merge":
            if (local.mergeConflict) {
              code = 1;
              local.merging = true;
              local.conflicts = ["templates/tasks-2/app.tsx"];
            }
            break;
          case "log":
            if (args.some((arg) => arg.includes("Mod-Instance"))) break;
            stdout = args.includes("-1") ? `${modRevision}\n` : local.logOutput;
            break;
          case "ls-tree":
            stdout = Object.keys(local.labs).toSorted().join("\n");
            break;
          case "show": {
            const file = args[1]?.replace(/^[^:]+:/, "") ?? "";
            if (Object.hasOwn(local.labs, file)) stdout = local.labs[file]!;
            else code = 128;
            break;
          }
          case "revert":
            if (local.mergeConflict) {
              code = 1;
              local.merging = true;
              local.conflicts = ["templates/tasks-2/app.tsx"];
            }
            break;
          default:
            return yield* Effect.die(`Unexpected command: ${args.join(" ")}`);
        }
      }
      if (local.fail && args.includes(local.fail)) code = 128;
      const timedOut =
        input.command === "pnpm" && !!install.timeoutStep && args.includes(install.timeoutStep);
      if (timedOut) {
        expect(input.timeout).toBe("10 minutes");
        expect(input.timeoutBehavior).toBe("timedOutResult");
      }
      return {
        stdout,
        stderr: stderr || (code ? "fixture command failure" : ""),
        code: timedOut ? null : ChildProcessSpawner.ExitCode(code),
        timedOut,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      };
    }, Effect.orDie),
  });
  const running = new Map<string, CustomAppLocalPreview>();
  const starts: Array<{
    appPath: string;
    runnerPath: string;
    mode: CustomAppLocalPreview["mode"];
    env: Readonly<Record<string, string>> | undefined;
  }> = [];
  const previewEvents = yield* Queue.unbounded<string>();
  // The registry file as each start began, and a gate that holds a started runner before ready.
  const registryAtStart: string[] = [];
  const startGate = {
    gate: undefined as Deferred.Deferred<void> | undefined,
    started: yield* Deferred.make<void>(),
  };
  const previews = Layer.succeed(LocalAppPreview.LocalAppPreview, {
    start: (appId, appPath, runnerPath, mode, env) =>
      Effect.gen(function* () {
        starts.push({ appPath, runnerPath, mode, env });
        registryAtStart.push(
          yield* fs
            .readFileString(`${root}/local-previews.json`)
            .pipe(Effect.orElseSucceed(() => "")),
        );
        const url = `http://127.0.0.1:4321/${appId}`;
        running.set(appId, { url, mode });
        const gate = startGate.gate;
        if (gate) {
          yield* Deferred.succeed(startGate.started, undefined);
          yield* Deferred.await(gate);
        }
        return url;
      }),
    stop: (appId) =>
      Effect.sync(() => {
        running.delete(appId);
      }),
    running: () => running,
    changes: Stream.fromQueue(previewEvents),
  });
  const layer = CustomApps.layer.pipe(
    Layer.provide(previews),
    Layer.provide(runner),
    Layer.provide(ServerConfig.layerTest(process.cwd(), base)),
    Layer.provide(
      ServerSettings.layerTest({ localAppEditingEnabled: options.localAppEditingEnabled ?? true }),
    ),
  );
  const stored = Effect.map(
    fs.readFileString(`${root}/state.json`),
    (text) => JSON.parse(text).apps[appId],
  );
  const registry = Effect.map(fs.readFileString(`${root}/local-previews.json`), JSON.parse);
  return {
    layer,
    base,
    root,
    path,
    join,
    calls,
    local,
    fs,
    running,
    starts,
    stored,
    registry,
    previewEvents,
    registryAtStart,
    startGate,
    auth,
    install,
  };
});

// A labs remote for realGit tests: a bare repository that serves blobless clones, and a work
// checkout that commits to it. git runs as the labs author and must succeed.
const makeLabs = Effect.fn("CustomAppsTest.makeLabs")(function* (base: string, root: string) {
  const fs = yield* FileSystem.FileSystem;
  const { dirname, join, toFileUrl } = yield* Path.Path;
  const runner = yield* ProcessRunner.make();
  const git = (cwd: string, ...args: string[]) =>
    runner
      .run({
        command: "git",
        args: ["-c", "user.name=Labs", "-c", "user.email=labs@example.com", ...args],
        cwd,
      })
      .pipe(
        Effect.map((result) => {
          expect(result.code, `git ${args.join(" ")}: ${result.stderr}`).toBe(0);
          return result.stdout.trim();
        }),
      );
  const remote = join(base, "labs.git");
  const work = join(base, "labs-work");
  yield* git(base, "init", "--bare", "--initial-branch=main", remote);
  // Without this, a file:// clone ignores --filter and fetches every blob.
  yield* git(remote, "config", "uploadpack.allowfilter", "true");
  yield* git(base, "init", "--initial-branch=main", work);
  yield* git(work, "remote", "add", "origin", remote);
  const write = Effect.fn("CustomAppsTest.writeLabs")(function* (file: string, content: string) {
    yield* fs.makeDirectory(dirname(join(work, file)), { recursive: true });
    yield* fs.writeFileString(join(work, file), content);
  });
  const commit = Effect.fn("CustomAppsTest.commitLabs")(function* (message: string) {
    yield* git(work, "add", "--all");
    yield* git(work, "commit", "-m", message);
    yield* git(work, "push", "origin", "HEAD:main");
  });
  return {
    git,
    write,
    commit,
    url: (yield* toFileUrl(remote)).href,
    offlineUrl: (yield* toFileUrl(join(base, "offline.git"))).href,
    clone: join(root, "agent-native-labs"),
  };
});
// makeLabs with the app, a mod and the catalog script, cloned blobless where the service keeps it.
const cloneLabs = Effect.fn("CustomAppsTest.cloneLabs")(function* (
  base: string,
  root: string,
  additionalFiles: Readonly<Record<string, string>> = {},
) {
  const labs = yield* makeLabs(base, root);
  yield* labs.write("templates/tasks-2/app.tsx", "export const app = 1;\n");
  yield* labs.write(
    "mods/mail-triage-lanes/mod.json",
    encodeJson(labsManifest("mail-triage-lanes")),
  );
  yield* labs.write("mods/mail-triage-lanes/MOD.md", "# mail-triage-lanes\n");
  yield* labs.write("scripts/sync-starter-catalog.ts", "export {};\n");
  yield* labs.write("setups/index.json", "[]\n");
  for (const [file, content] of Object.entries(additionalFiles)) yield* labs.write(file, content);
  yield* labs.commit("Add mail, a mod and the catalog script");
  yield* labs.git(base, "clone", "--filter=blob:none", "--no-checkout", labs.url, labs.clone);
  yield* labs.git(labs.clone, "config", "--local", "user.name", "Fixture User");
  yield* labs.git(labs.clone, "config", "--local", "user.email", "fixture@example.com");
  return labs;
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("custom apps (local-only)", (it) => {
  it.effect(
    "restores versions forward and keeps unsaved edits, mods and user data consistent",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({ realGit: true });
        const labs = yield* cloneLabs(fixture.base, fixture.root);
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          const { path, modTrailer } = yield* apps.installMod("tasks-2", "mail-triage-lanes");
          const file = (name: string) => fixture.join(path, "templates/tasks-2", name);
          const exists = (name: string) => fixture.fs.exists(file(name));
          const titles = () =>
            apps
              .checkpoints("tasks-2")
              .pipe(Effect.map((result) => result.checkpoints.map((entry) => entry.title)));
          yield* fixture.fs.writeFileString(file("lanes"), "added");
          const mod = yield* apps.publish("tasks-2", "Add lanes", modTrailer);
          yield* fixture.fs.writeFileString(file("second"), "added");
          yield* apps.publish("tasks-2", "Second");
          const data = fixture.join(path, "../../local-server/tasks-2/notes.db");
          yield* fixture.fs.makeDirectory(fixture.join(data, ".."), { recursive: true });
          yield* fixture.fs.writeFileString(data, "user data");
          yield* fixture.fs.writeFileString(file("notes"), "unsaved");
          expect((yield* apps.checkpoints("tasks-2")).dirty).toBe(true);
          expect(yield* titles()).toEqual(["Second", "Add lanes", "Original"]);

          const back = yield* apps.restoreCheckpoint("tasks-2", mod.build.sha);
          expect(back.conflicts).toEqual([]);
          expect(back.record?.installedMods?.map((entry) => entry.commitSha)).toEqual([
            mod.build.sha,
          ]);
          expect(yield* exists("lanes")).toBe(true);
          expect(yield* exists("second")).toBe(false);
          expect(yield* exists("notes")).toBe(false);
          expect(yield* titles()).toEqual([
            "Restored: Add lanes",
            "Before restoring Add lanes",
            "Second",
            "Add lanes",
            "Original",
          ]);
          const listed = yield* apps.checkpoints("tasks-2");
          expect(listed.dirty).toBe(false);
          expect(listed.checkpoints[0]?.current).toBe(true);

          // The unsaved edits a restore replaced are one restore away.
          const undo = yield* apps.restoreCheckpoint("tasks-2", listed.checkpoints[1]!.id);
          expect(undo.record?.installedMods).toHaveLength(1);
          expect(yield* fixture.fs.readFileString(file("notes"))).toBe("unsaved");
          expect(yield* exists("second")).toBe(true);

          const original = yield* apps.restoreCheckpoint("tasks-2", "original");
          expect(original.record?.installedMods ?? []).toEqual([]);
          expect(yield* exists("lanes")).toBe(false);
          expect(yield* labs.git(path, "log", "-1", "--format=%b")).toContain(
            "Restored-To: original",
          );
          expect(yield* labs.git(path, "status", "--porcelain")).toBe("");
          expect(yield* fixture.fs.readFileString(data)).toBe("user data");
          expect(
            (yield* apps.restoreCheckpoint("tasks-2", "f".repeat(40)).pipe(Effect.flip)).reason,
          ).toBe("invalid_input");
        }).pipe(Effect.provide(fixture.layer));
      }),
  );
  it.effect("keeps a mod removed across a rebase until explicitly reinstalled", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ realGit: true });
      const labs = yield* cloneLabs(fixture.base, fixture.root);
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const { path, modTrailer } = yield* apps.installMod("tasks-2", "mail-triage-lanes");
        const write = (file: string) =>
          fixture.fs.writeFileString(fixture.join(path, "templates/tasks-2", file), "added");
        const save = () => apps.publish("tasks-2", "Add lanes", modTrailer);
        const head = () => labs.git(path, "rev-parse", "HEAD");
        const initial = yield* head();
        expect((yield* save().pipe(Effect.flip)).reason).toBe("invalid_input");
        expect(yield* head()).toBe(initial);
        yield* write("lanes");
        const mod = yield* save();
        expect((yield* save()).build.sha).toBe(mod.build.sha);
        yield* write("second");
        const second = yield* save();
        yield* write("notes");
        const revert = (sha: string) => apps.revertMod("tasks-2", sha);
        expect((yield* revert(mod.build.sha).pipe(Effect.flip)).reason).toBe("dirty");
        const edit = yield* apps.publish("tasks-2", "Notes");
        expect((yield* revert(edit.build.sha).pipe(Effect.flip)).reason).toBe("invalid_input");
        expect(yield* head()).toBe(edit.build.sha);
        const removed = yield* revert(mod.build.sha.slice(0, 10));
        expect(removed.record?.installedMods?.map((entry) => entry.commitSha)).toEqual([
          second.build.sha,
        ]);
        expect((yield* revert(mod.build.sha).pipe(Effect.flip)).reason).toBe("invalid_input");
        yield* labs.write("templates/tasks-2/news", "upstream");
        yield* labs.commit("News");
        yield* labs.git(path, "pull", "--rebase", "origin", "main");
        expect(yield* labs.git(path, "rev-parse", "HEAD~3")).not.toBe(mod.build.sha);
        yield* write("more");
        const saved = yield* apps.publish("tasks-2", "More notes");
        expect(saved.installedMods).toHaveLength(1);
        const active = saved.installedMods![0]!;
        expect(active.commitSha).toBe(yield* labs.git(path, "rev-parse", "HEAD~3"));
        expect((yield* revert(active.commitSha)).record?.installedMods).toBeUndefined();
        expect(
          yield* fixture.fs.readFileString(fixture.join(path, "templates/tasks-2/notes")),
        ).toBe("added");
        expect(yield* fixture.fs.readFileString(fixture.join(path, "templates/tasks-2/news"))).toBe(
          "upstream",
        );
        yield* write("lanes");
        expect((yield* save()).installedMods?.map((mod) => mod.id)).toEqual([modTrailer]);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("refuses local editing before starting any process when the lab is off", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ localAppEditingEnabled: false });
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        expect((yield* apps.prepare("tasks-2").pipe(Effect.flip)).reason).toBe(
          "local_editing_disabled",
        );
        expect(
          (yield* apps.installMod("tasks-2", "mail-triage-lanes").pipe(Effect.flip)).reason,
        ).toBe("local_editing_disabled");
        expect((yield* apps.saveMod({ appId: "tasks-2" }).pipe(Effect.flip)).reason).toBe(
          "local_editing_disabled",
        );
        expect(fixture.calls).toEqual([]);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("keeps regular Mail usable after interrupted or failed agent setup and save", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const current = () => Effect.map(apps.status("tasks-2"), (s) => s.apps["tasks-2"]?.mode);
        fixture.install.gate = yield* Deferred.make<void>();
        const preparing = yield* apps
          .prepare("tasks-2", undefined, "background")
          .pipe(Effect.forkChild);
        yield* Deferred.await(fixture.install.started);
        expect(yield* current()).toBe("prod");
        yield* Fiber.interrupt(preparing);
        expect(yield* current()).toBe("prod");
        yield* Deferred.succeed(fixture.install.gate, undefined);
        fixture.local.fail = "build";
        yield* apps.prepare("tasks-2", undefined, "background").pipe(Effect.flip);
        expect(yield* current()).toBe("prod");
        expect(fixture.starts).toHaveLength(0);
        fixture.local.fail = "";
        yield* apps.prepare("tasks-2", undefined, "background");
        fixture.local.dirty = true;
        fixture.local.fail = "commit";
        yield* apps.publish("tasks-2", "Show two inboxes").pipe(Effect.flip);
        expect(yield* current()).toBe("prod");
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("keeps regular Mail selected during agent edits until an explicit preview", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const prepared = yield* apps.prepare("tasks-2", undefined, "background");
        expect(prepared.record).toMatchObject({
          mode: "prod",
          localPreview: { url: "http://127.0.0.1:4321/tasks-2" },
        });
        fixture.local.dirty = true;
        const saved = yield* apps.publish("tasks-2", "Show two inboxes");
        expect(saved.mode).toBe("prod");
        expect((yield* apps.select("tasks-2", "custom")).mode).toBe("custom");
        expect((yield* apps.prepare("tasks-2", undefined, "background")).record.mode).toBe(
          "custom",
        );
        yield* apps.select("tasks-2", "prod");
        fixture.local.dirty = true;
        const lateSave = yield* apps.publish("tasks-2", "Finish the change after switching back");
        expect(lateSave.mode).toBe("prod");
        const isolated = yield* apps.prepare("tasks-2", "local-server", "background");
        expect(isolated.record).toMatchObject({ mode: "prod", previewMode: "local-server" });
        const regular = yield* apps.prepare("tasks-2", undefined, "background");
        expect(regular.record.mode).toBe("prod");
        expect(regular.record.previewMode).toBeUndefined();
        expect(fixture.starts.at(-1)?.mode).toBe("labs");
        expect((yield* apps.prepare("tasks-2")).record.mode).toBe("custom");
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect(
    "prepares once, commits locally without pushing, stops to prod, and cleans up preview registry",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          fixture.install.gate = yield* Deferred.make<void>();
          const preparing = yield* apps.prepare("tasks-2").pipe(Effect.forkChild);
          yield* Deferred.await(fixture.install.started);
          expect((yield* apps.status("tasks-2")).apps).toHaveProperty("tasks-2");
          yield* Deferred.succeed(fixture.install.gate, undefined);
          const prepared = yield* Fiber.join(preparing);
          expect(prepared.record).toMatchObject({
            mode: "custom",
            localPreview: { url: "http://127.0.0.1:4321/tasks-2" },
          });
          yield* apps.prepare("tasks-2");
          expect(
            fixture.calls.filter(
              (call) => call.command === "pnpm" && call.args.includes("install"),
            ),
          ).toHaveLength(1);
          expect(
            JSON.parse(yield* fixture.fs.readFileString(fixture.join(fixture.root, "state.json")))
              .apps["tasks-2"],
          ).not.toHaveProperty("localPreview");
          const saved = yield* apps.publish("tasks-2", "Persist frontend edit");
          expect(saved).toMatchObject({
            mode: "custom",
            url: "",
            build: { sha, state: "success" },
            localPreview: prepared.record.localPreview,
          });
          expect(fixture.calls.some((call) => call.args[0] === "push")).toBe(false);
          const stopped = yield* apps.stop("tasks-2");
          expect(stopped.mode).toBe("prod");
          expect(stopped).not.toHaveProperty("localPreview");
          yield* apps.prepare("tasks-2");
          yield* apps.revert("tasks-2");
          expect(fixture.running.size).toBe(0);
          expect((yield* apps.status()).apps).toEqual({});
          yield* apps.prepare("tasks-2");
          expect(
            fixture.calls.filter(
              (call) => call.command === "pnpm" && call.args.includes("install"),
            ),
          ).toHaveLength(2);
          yield* apps.revert("tasks-2");
        }).pipe(Effect.provide(fixture.layer));
        expect(yield* fixture.fs.exists(fixture.join(fixture.root, "local-previews.json"))).toBe(
          false,
        );
      }),
  );

  it.effect("starts the labs proxy runner with no extra environment by default", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const prepared = yield* apps.prepare("tasks-2");
        expect(prepared.record).not.toHaveProperty("previewMode");
        expect(fixture.starts).toEqual([
          {
            appPath: `${fixture.path}/templates/tasks-2`,
            runnerPath: `${fixture.root}/local-preview.mjs`,
            mode: "labs",
            env: undefined,
          },
        ]);
        expect(yield* fixture.registry).toEqual({
          "tasks-2": { url: "http://127.0.0.1:4321/tasks-2", mode: "labs" },
        });
        expect(yield* fixture.fs.readFileString(`${fixture.root}/local-preview.mjs`)).toBe(
          localPreviewRunner,
        );
        expect(yield* fixture.fs.exists(`${fixture.root}/local-server`)).toBe(false);
        expect(
          JSON.parse(yield* fixture.fs.readFileString(`${fixture.root}/state.json`)).apps[
            "tasks-2"
          ],
        ).not.toHaveProperty("previewMode");
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect(
    "runs the app's own server on a per-app local database, keeps the mode and builds once per install",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const database = `${fixture.root}/local-server/tasks-2/pglite`;
        const localStart = {
          appPath: `${fixture.path}/templates/tasks-2`,
          runnerPath: `${fixture.root}/local-server-preview.mjs`,
          mode: "local-server",
          env: {
            NODE_ENV: "development",
            AUTH_DISABLED: "1",
            AGENT_NATIVE_DISABLE_DESKTOP_SSO_FALLBACK: "1",
            DATABASE_URL: `pglite:${database}`,
            DATABASE_URL_UNPOOLED: `pglite:${database}`,
            NETLIFY_DATABASE_URL: `pglite:${database}`,
            NETLIFY_DATABASE_URL_UNPOOLED: `pglite:${database}`,
          },
        };
        const url = "http://127.0.0.1:4321/tasks-2";
        const pnpmRuns = (step: string) =>
          fixture.calls.filter((call) => call.command === "pnpm" && call.args.includes(step));
        const storedMode = Effect.map(fixture.stored, (record) => record.previewMode);
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          const prepared = yield* apps.prepare("tasks-2", "local-server");
          expect(prepared.record).toMatchObject({
            mode: "custom",
            previewMode: "local-server",
            localPreview: { url: "http://127.0.0.1:4321/tasks-2" },
          });
          expect(fixture.starts).toEqual([localStart]);
          expect(yield* fixture.fs.readFileString(localStart.runnerPath)).toBe(localServerRunner);
          expect(yield* fixture.fs.exists(database)).toBe(true);
          expect(yield* storedMode).toBe("local-server");
          expect(yield* fixture.registry).toEqual({
            "tasks-2": { url, mode: "local-server" },
          });

          yield* apps.prepare("tasks-2");
          expect(fixture.starts).toHaveLength(1);
          yield* apps.prepare("tasks-2", "labs");
          expect(fixture.starts.at(-1)).toMatchObject({
            runnerPath: `${fixture.root}/local-preview.mjs`,
            mode: "labs",
            env: undefined,
          });
          expect(JSON.parse(fixture.registryAtStart.at(-1)!)).toEqual({});
          expect(yield* storedMode).toBeUndefined();
          expect(yield* fixture.registry).toEqual({
            "tasks-2": { url, mode: "labs" },
          });
          fixture.startGate.gate = yield* Deferred.make<void>();
          const switching = yield* apps.prepare("tasks-2", "local-server").pipe(Effect.forkChild);
          yield* Deferred.await(fixture.startGate.started);
          expect(JSON.parse(fixture.registryAtStart.at(-1)!)).toEqual({});
          expect((yield* apps.status("tasks-2")).apps["tasks-2"]).not.toHaveProperty(
            "localPreview",
          );
          yield* Deferred.succeed(fixture.startGate.gate, undefined);
          fixture.startGate.gate = undefined;
          expect((yield* Fiber.join(switching)).record.localPreview).toEqual({
            url,
          });
          expect(fixture.starts.at(-1)).toEqual(localStart);
          expect(fixture.starts).toHaveLength(3);
          expect(pnpmRuns("install")).toHaveLength(1);
          expect(pnpmRuns("build")).toHaveLength(1);

          yield* apps.publish("tasks-2", "Add a server action");
          yield* apps.stop("tasks-2");
          yield* apps.select("tasks-2", "custom");
          expect(fixture.starts.at(-1)).toEqual(localStart);
          expect(pnpmRuns("build")).toHaveLength(1);

          yield* apps.revert("tasks-2");
          expect(yield* fixture.fs.exists(`${fixture.root}/local-server/tasks-2`)).toBe(false);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "stops a switched runner when its mode cannot be saved and restarts the stored mode, also cold",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        const localServer = {
          runnerPath: `${fixture.root}/local-server-preview.mjs`,
          mode: "local-server",
        };
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          yield* apps.prepare("tasks-2", "local-server");
          yield* apps.publish("tasks-2", "Add a server action");
          yield* fixture.fs.makeDirectory(`${fixture.root}/state.json.tmp`);
          const failed = yield* apps.prepare("tasks-2", "labs").pipe(Effect.flip);
          expect(failed).toMatchObject({ operation: "write", reason: "io" });
          expect(fixture.starts.at(-1)?.mode).toBe("labs");
          expect(fixture.running.has("tasks-2")).toBe(false);
          expect((yield* fixture.stored).previewMode).toBe("local-server");
          yield* fixture.fs.remove(`${fixture.root}/state.json.tmp`, {
            recursive: true,
          });
          yield* apps.prepare("tasks-2");
          expect(fixture.starts.at(-1)).toMatchObject(localServer);
        }).pipe(Effect.provide(fixture.layer));
        fixture.running.clear();
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          expect((yield* apps.status("tasks-2")).apps["tasks-2"]?.mode).toBe("prod");
          const selected = yield* apps.select("tasks-2", "custom");
          expect(selected).toMatchObject({
            mode: "custom",
            previewMode: "local-server",
          });
          expect(fixture.starts.at(-1)).toMatchObject(localServer);
          expect(yield* fixture.registry).toEqual({
            "tasks-2": {
              url: "http://127.0.0.1:4321/tasks-2",
              mode: "local-server",
            },
          });
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("keeps writing preview exits to the registry after a failed write", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const warnings = yield* Queue.unbounded<unknown>();
      const logger = Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") Queue.offerUnsafe(warnings, message);
      });
      const blocker = `${fixture.root}/local-previews.json.tmp`;
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        yield* apps.prepare("tasks-2");
        yield* fixture.fs.makeDirectory(blocker);
        yield* Queue.offer(fixture.previewEvents, "tasks-2");
        yield* Queue.take(warnings);
        yield* fixture.fs.remove(blocker, { recursive: true });
        fixture.running.delete("tasks-2");
        const exited = yield* apps.changes.pipe(
          Stream.filter((status) => !status.apps["tasks-2"]?.localPreview),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* Queue.offer(fixture.previewEvents, "tasks-2");
        yield* Fiber.join(exited);
        expect((yield* apps.status("tasks-2")).apps["tasks-2"]?.mode).toBe("prod");
        expect(yield* fixture.registry).toEqual({});
      }).pipe(
        // The registry subscriber is forked while the layer builds, so it logs through this logger.
        Effect.provide(
          fixture.layer.pipe(Layer.provide(Logger.layer([logger], { mergeWithExisting: false }))),
        ),
      );
    }),
  );

  it.effect(
    "persists local saves across restart and starts local preview automatically on select(custom)",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          yield* apps.fork("tasks-2");
          fixture.local.dirty = true;
          const published = yield* apps.publish("tasks-2", "Use a compact inbox");
          expect(published.build).toMatchObject({ sha, state: "success" });
          expect(
            fixture.calls.some((call) =>
              call.args.includes("custom(tasks-2): Use a compact inbox"),
            ),
          ).toBe(true);
          expect(fixture.calls.some((call) => call.args[0] === "push")).toBe(false);
          yield* apps.select("tasks-2", "prod");
        }).pipe(Effect.provide(fixture.layer));
        yield* fixture.fs.writeFileString(
          fixture.join(fixture.root, "state.json"),
          encodeJson({
            version: 1,
            apps: {
              "tasks-2": {
                branch,
                url: "",
                mode: "prod",
                autoSelect: false,
                build: { sha, state: "success", updatedAt },
              },
            },
          }),
        );
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          const queue = yield* apps.changes.pipe(Stream.toQueue({ capacity: "unbounded" }));
          expect((yield* Queue.take(queue)).apps["tasks-2"]?.mode).toBe("prod");
          const selected = yield* apps.select("tasks-2", "custom");
          expect(selected).toMatchObject({
            mode: "custom",
            localPreview: { url: "http://127.0.0.1:4321/tasks-2" },
          });
          yield* apps.select("tasks-2", "prod");
          expect((yield* apps.status()).apps["tasks-2"]?.mode).toBe("prod");
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("returns resync conflicts and saves resolved merges locally without pushing", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        yield* apps.fork("tasks-2");
        expect(fixture.calls.map((call) => call.args.join(" "))).toEqual(
          expect.arrayContaining([
            "fetch origin +refs/heads/main:refs/remotes/origin/main",
            expect.stringMatching(
              /^worktree add --no-checkout --no-track -b \S+ \S+ origin\/main$/,
            ),
          ]),
        );
        fixture.local.mergeConflict = true;
        expect(yield* apps.resync("tasks-2")).toEqual({
          conflicts: ["templates/tasks-2/app.tsx"],
        });
        expect(
          fixture.calls.some((call) => call.args.join(" ") === "merge --no-edit origin/main"),
        ).toBe(true);
        expect((yield* apps.status()).apps["tasks-2"]).toHaveProperty(
          "conflicts",
          fixture.local.conflicts,
        );
        expect(
          decodeJson(yield* fixture.fs.readFileString(fixture.join(fixture.root, "state.json"))),
        ).toMatchObject({
          apps: { "tasks-2": { conflicts: fixture.local.conflicts } },
        });
        expect(yield* apps.resync("tasks-2")).toEqual({
          conflicts: fixture.local.conflicts,
        });
        expect((yield* apps.publish("tasks-2", "Resolve merge").pipe(Effect.flip)).reason).toBe(
          "conflicts",
        );
        fixture.local.conflicts = [];
        expect(yield* apps.publish("tasks-2", "Resolve merge")).toMatchObject({
          build: { state: "success" },
          conflicts: [],
        });
        expect((yield* apps.status()).apps["tasks-2"]).toHaveProperty("conflicts", []);
        expect(fixture.local.merging).toBe(false);
        fixture.local.mergeConflict = false;
        expect(yield* apps.resync("tasks-2")).toMatchObject({
          conflicts: [],
          record: { build: { state: "success" } },
        });
        expect(fixture.calls.filter((call) => call.args[0] === "push")).toHaveLength(0);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect(
    "reverts to prod and drops local record, branch, and worktree without remote push",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          yield* apps.fork("tasks-2");
          yield* apps.revert("tasks-2");
          expect(yield* fixture.fs.exists(fixture.path)).toBe(false);
          expect(yield* apps.status()).toEqual({ apps: {} });
          expect(
            decodeJson(yield* fixture.fs.readFileString(fixture.join(fixture.root, "state.json"))),
          ).toEqual({ version: 1, apps: {} });
          expect(fixture.calls.some((call) => call.args[0] === "push")).toBe(false);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "clears labs main as upstream and resumes a share worktree cut short without resetting its commits",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({ realGit: true });
        const { fs, join } = fixture;
        const { git, clone } = yield* cloneLabs(fixture.base, fixture.root);
        const upstream = (name: string) =>
          git(clone, "for-each-ref", "--format=%(upstream)", `refs/heads/${name}`);
        const sharePath = join(fixture.root, "shares", "tasks-2");
        const shareBranch = "mod/octocat/tasks-2";
        const draftDir = join(sharePath, "mods", "mail-compact-rows");
        const draft = join(draftDir, "mod.json");
        // Custom branches made before --no-track track labs main.
        yield* git(clone, "branch", "--track", branch, "origin/main");
        expect(yield* upstream(branch)).toBe("refs/remotes/origin/main");
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          yield* apps.fork("tasks-2");
          expect(yield* upstream(branch)).toBe("");
          const shared = {
            path: sharePath,
            branch: shareBranch,
            sourcePath: fixture.path,
          };
          expect(yield* apps.shareMod("tasks-2")).toEqual(shared);
          expect(yield* upstream(shareBranch)).toBe("");
          expect(yield* fs.exists(join(sharePath, "scripts", "sync-starter-catalog.ts"))).toBe(
            true,
          );
          yield* fs.makeDirectory(draftDir);
          yield* fs.writeFileString(draft, encodeJson(labsManifest("mail-compact-rows")));
          yield* git(sharePath, "add", "--all");
          yield* git(sharePath, "commit", "-m", "Draft compact rows");
          const drafted = yield* git(clone, "rev-parse", shareBranch);

          // A share folder deleted by hand stays registered with git.
          yield* fs.remove(sharePath, { recursive: true });
          expect(yield* apps.shareMod("tasks-2")).toEqual(shared);
          expect(yield* git(clone, "rev-parse", shareBranch)).toBe(drafted);
          expect(yield* fs.exists(draft)).toBe(true);

          // A setup cut short after worktree add leaves a worktree with nothing checked out.
          yield* git(clone, "worktree", "remove", "--force", sharePath);
          yield* git(clone, "worktree", "add", "--no-checkout", sharePath, shareBranch);
          expect(yield* fs.exists(draft)).toBe(false);
          expect(yield* apps.shareMod("tasks-2")).toEqual(shared);
          expect(yield* fs.exists(draft)).toBe(true);
          expect(yield* git(sharePath, "status", "--porcelain")).toBe("");
          expect(yield* git(clone, "rev-parse", shareBranch)).toBe(drafted);

          // The recipe is drawn from the custom branch, so sourcePath must still hold it.
          yield* git(fixture.path, "switch", "--create", "elsewhere");
          expect((yield* apps.shareMod("tasks-2").pipe(Effect.flip)).reason).toBe("wrong_branch");
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "installs a curated mod, syncs upstream and restores the fixture after a resolved removal",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({ realGit: true });
        const { fs, join } = fixture;
        const labs = yield* cloneLabs(fixture.base, fixture.root);
        const file = "templates/tasks-2/app.tsx";
        const original = "export const app = 1;\n";
        const modified = "export const app = ['Action', 'Waiting', 'Reading'];\n";
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          const { mod, modTrailer, record, path } = yield* apps.installMod(
            "tasks-2",
            "mail-triage-lanes",
          );
          expect(mod.id).toBe("mail-triage-lanes");
          expect(record.localPreview?.url).toBe("http://127.0.0.1:4321/tasks-2");
          expect(yield* fs.readFileString(join(path, file))).toBe(original);
          yield* fs.writeFileString(join(path, file), modified);
          const applied = yield* apps.publish("tasks-2", "Add the triage board", modTrailer);
          expect(applied.installedMods?.[0]?.id).toBe(modTrailer);

          yield* labs.write("templates/tasks-2/upstream.txt", "New upstream content\n");
          yield* labs.commit("Update Mail");
          const synced = yield* apps.resync("tasks-2");
          expect(synced.conflicts).toEqual([]);
          expect(synced.record?.installedMods).toEqual(applied.installedMods);
          expect(yield* fs.readFileString(join(path, file))).toBe(modified);

          const draft = yield* apps.shareMod("tasks-2");
          expect(draft.sourcePath).toBe(path);
          expect(yield* labs.git(draft.path, "rev-parse", "HEAD")).toBe(
            yield* labs.git(path, "rev-parse", "origin/main"),
          );
          expect(
            yield* labs.git(draft.sourcePath, "diff", "origin/main...HEAD", "--name-only"),
          ).toBe(file);
          const draftDir = join(draft.path, "mods", "mail-triage-draft");
          const recipe =
            "# Mail triage draft\n\nSeparate inbox threads into Action, Waiting, and Reading.\n";
          yield* fs.makeDirectory(draftDir);
          yield* fs.writeFileString(
            join(draftDir, "mod.json"),
            encodeJson(labsManifest("mail-triage-draft")),
          );
          yield* fs.writeFileString(join(draftDir, "MOD.md"), recipe);
          expect(yield* apps.shareMod("tasks-2")).toEqual(draft);

          yield* fs.writeFileString(join(path, file), modified + "export const title = 'Mail';\n");
          yield* apps.publish("tasks-2", "Customize the inbox title");
          const reverted = yield* apps.revertMod("tasks-2", applied.build.sha);
          expect(reverted.conflicts).toEqual([file]);
          const restored = original + "export const title = 'Mail';\n";
          yield* fs.writeFileString(join(path, file), restored);
          yield* labs.git(path, "add", file);
          const resolved = yield* apps.publish("tasks-2", "Resolve the mod removal");
          expect(resolved.installedMods).toBeUndefined();
          const instance = yield* labs.git(
            path,
            "log",
            "-1",
            "--format=%(trailers:key=Mod-Instance,valueonly)",
            applied.build.sha,
          );
          expect(instance).not.toBe("");
          expect(yield* labs.git(path, "log", "-1", "--format=%b")).toContain(
            `Reverted-Mod-Instance: ${instance}`,
          );
          expect(resolved.localPreview).toEqual(applied.localPreview);
          expect(yield* fs.readFileString(join(path, file))).toBe(restored);
          expect(yield* fs.readFileString(join(path, "templates/tasks-2/upstream.txt"))).toBe(
            "New upstream content\n",
          );
          expect(yield* fs.readFileString(join(draftDir, "MOD.md"))).toBe(recipe);
          expect(yield* labs.git(path, "status", "--porcelain")).toBe("");
          expect(fixture.calls.some((call) => call.args[0] === "push")).toBe(false);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("reviews exact local app changes, saves a named mod and undoes only that save", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ realGit: true });
      const { fs, join, path } = fixture;
      const labs = yield* cloneLabs(fixture.base, fixture.root);
      const git = (...args: string[]) => labs.git(path, ...args);
      const file = join(path, "templates/tasks-2/app.tsx");
      const extra = join(path, "templates/tasks-2/compact rows.css");
      const input = { appId: "tasks-2" };
      const base = yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        yield* apps.prepare(input.appId);
        const before = yield* git("rev-parse", "HEAD");
        const initial = yield* fs.readFileString(file);
        expect(yield* apps.saveMod(input)).toMatchObject({ _tag: "Review", files: [] });
        yield* fs.writeFileString(file, "export const compact = true;\n");
        yield* fs.writeFileString(extra, ".row { padding: 2px; }\n");
        const review = yield* apps.saveMod(input);
        if (review._tag !== "Review") return yield* Effect.die("Unexpected save");
        expect(review.files.toSorted()).toEqual(["app.tsx", "compact rows.css"]);
        expect(yield* git("rev-parse", "HEAD")).toBe(before);
        expect(yield* git("diff", "--cached", "--name-only")).toBe("");
        const confirm = { revision: review.revision, summary: "Compact inbox" };
        yield* fs.writeFileString(extra, ".row { padding: 4px; }\n");
        expect((yield* apps.saveMod({ ...input, confirm }).pipe(Effect.flip)).reason).toBe(
          "mod_changed",
        );
        expect(yield* git("diff", "--cached", "--name-only")).toBe("");
        yield* fs.writeFileString(extra, ".row { padding: 2px; }\n");
        const saved = yield* apps.saveMod({ ...input, confirm });
        if (saved._tag !== "Saved") return yield* Effect.die("Missing save");
        const mod = saved.record.installedMods?.[0];
        expect(mod?.id).toMatch(/^personal\/[a-f0-9-]+$/);
        expect(mod?.subject).toBe("custom(tasks-2): Compact inbox");
        expect(mod?.commitSha).toBe(saved.record.build.sha);
        expect(yield* git("status", "--porcelain")).toBe("");
        expect((yield* apps.saveMod({ ...input, confirm }).pipe(Effect.flip)).reason).toBe(
          "mod_changed",
        );
        return { sha: saved.record.build.sha, initial, id: mod?.id };
      }).pipe(Effect.provide(fixture.layer));
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        expect((yield* apps.status()).apps["tasks-2"]?.installedMods?.[0]?.commitSha).toBe(
          base.sha,
        );
        yield* apps.prepare(input.appId);
        yield* fs.writeFileString(
          join(path, "templates/tasks-2/footer.tsx"),
          "export const footer = 1;\n",
        );
        const review = yield* apps.saveMod(input);
        if (review._tag !== "Review") return yield* Effect.die("Unexpected save");
        const second = yield* apps.saveMod({
          ...input,
          confirm: { revision: review.revision, summary: "Footer" },
        });
        if (second._tag !== "Saved") return yield* Effect.die("Missing second save");
        // A rewritten commit needs a fresh removal target, but the mod's
        // identity and the edits on either side must survive.
        yield* labs.write("templates/tasks-2/news.tsx", "upstream");
        yield* labs.commit("News");
        yield* git("pull", "--rebase", "origin", "main");
        const active = (yield* apps.status()).apps["tasks-2"]?.installedMods ?? [];
        expect(active.map((m) => m.id)).toEqual([second.record.installedMods?.[0]?.id, base.id]);
        expect(active[1]!.commitSha).not.toBe(base.sha);
        expect(yield* fs.readFileString(extra)).toBe(".row { padding: 2px; }\n");
        expect((yield* apps.revertMod(input.appId, base.sha).pipe(Effect.flip)).reason).toBe(
          "invalid_input",
        );
        const removed = yield* apps.revertMod(input.appId, active[1]!.commitSha);
        expect(removed.record?.installedMods?.map((m) => m.commitSha)).toEqual([
          active[0]!.commitSha,
        ]);
        expect(yield* fs.readFileString(file)).toBe(base.initial);
        expect(yield* fs.exists(extra)).toBe(false);
        expect(yield* fs.readFileString(join(path, "templates/tasks-2/footer.tsx"))).toBe(
          "export const footer = 1;\n",
        );
        expect(yield* git("status", "--porcelain")).toBe("");
        expect(yield* fs.readFileString(join(path, "templates/tasks-2/news.tsx"))).toBe("upstream");
        yield* apps.revertMod(input.appId, active[0]!.commitSha);
        expect(yield* git("rev-parse", "HEAD^{tree}")).toBe(
          yield* git("rev-parse", "origin/main^{tree}"),
        );
        expect(fixture.calls.some((c) => c.args[0] === "push")).toBe(false);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("keeps changes outside existing app UI files local to the author", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ realGit: true });
      const appId = "tasks-2";
      const file = "templates/tasks-2/server/index.ts";
      const labs = yield* cloneLabs(fixture.base, fixture.root, {
        [file]: "export const n = 1;\n",
      });
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        yield* apps.prepare(appId);
        yield* fixture.fs.writeFileString(
          fixture.join(fixture.path, file),
          "export const n = 2;\n",
        );
        const review = yield* apps.saveMod({ appId });
        if (review._tag !== "Review") return yield* Effect.die("Missing review");
        const saved = yield* apps.saveMod({
          appId,
          confirm: { revision: review.revision, summary: "Local server change" },
        });
        if (saved._tag !== "Saved") return yield* Effect.die("Missing save");
        const commitSha = saved.record.build.sha;
        const result = yield* apps
          .transferMod({ _tag: "Export", appId, commitSha, details: { intent: "Local only" } })
          .pipe(Effect.flip);
        expect(result.reason).toBe("mod_scope");
        expect(yield* labs.git(fixture.path, "rev-parse", "HEAD")).toBe(commitSha);
        expect(yield* labs.git(fixture.path, "status", "--porcelain")).toBe("");
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("transfers a personal mod by review between independent prepared apps", () =>
    Effect.gen(function* () {
      const sender = yield* setup({ realGit: true });
      const recipient = yield* setup({ realGit: true });
      const { fs, join } = sender;
      const appId = "tasks-2";
      const name = "Compact inbox";
      const inbox = "app/components/mail/InboxList.tsx";
      const file = `templates/${appId}/${inbox}`;
      const unrelated = `templates/${appId}/app.tsx`;
      const stock = "export const compactInbox = false;\n";
      const compact = "export const compactInbox = true;\n";
      const recipientApp = "export const app = 2;\n";
      const calendar = "templates/brain-2/app.tsx";
      const calendarApp = "export const calendar = 1;\n";
      const sourceLabs = yield* cloneLabs(sender.base, sender.root, { [file]: stock });
      const targetLabs = yield* cloneLabs(recipient.base, recipient.root, {
        [file]: stock,
        [calendar]: calendarApp,
      });
      yield* targetLabs.write(unrelated, recipientApp);
      yield* targetLabs.commit("Update recipient app independently");
      const sourceGit = (...args: string[]) => sourceLabs.git(sender.path, ...args);
      const targetGit = (...args: string[]) => targetLabs.git(recipient.path, ...args);
      const senderFile = join(sender.path, file);
      const recipientFile = join(recipient.path, file);
      const recipientUnrelated = join(recipient.path, unrelated);

      const { bundle, sourceSha } = yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        yield* apps.prepare(appId);
        yield* fs.writeFileString(senderFile, compact);
        const review = yield* apps.saveMod({ appId });
        if (review._tag !== "Review") return yield* Effect.die("Missing save review");
        const saved = yield* apps.saveMod({
          appId,
          confirm: { revision: review.revision, summary: name },
        });
        if (saved._tag !== "Saved") return yield* Effect.die("Missing save");
        const sourceSha = saved.record.build.sha;
        const details = {
          intent: "Tighter inbox rows so more mail fits on screen",
          context: "Rows were too tall on my laptop.",
          author: "Dana",
          goal: "Show more messages without scrolling",
          preservedBehaviors: ["Unread rows stay bold"],
          surfaces: ["InboxList"],
          acceptanceChecks: ["Inbox rows are denser"],
        };
        const exportInput = { _tag: "Export" as const, appId, commitSha: sourceSha, details };
        const preview = yield* apps.transferMod(exportInput);
        if (preview._tag !== "Preview") return yield* Effect.die("Missing export preview");
        expect(preview).toMatchObject({ name, files: [inbox], details });
        expect(preview.details?.sharedAt).toEqual(expect.any(String));
        expect(preview.privacy).toEqual({ blocking: [], warnings: [] });
        expect(
          (yield* apps
            .transferMod({ ...exportInput, confirm: { revision: "0".repeat(64) } })
            .pipe(Effect.flip)).reason,
        ).toBe("mod_changed");
        // Different words are a different consent: the earlier preview cannot be reused.
        expect(
          (yield* apps
            .transferMod({
              ...exportInput,
              details: { ...details, intent: "Something else" },
              confirm: { revision: preview.revision },
            })
            .pipe(Effect.flip)).reason,
        ).toBe("mod_changed");
        const bundle = yield* apps.transferMod({
          ...exportInput,
          confirm: { revision: preview.revision },
        });
        if (bundle._tag !== "Exported") return yield* Effect.die("Missing export");
        expect(bundle).toMatchObject({ name, files: [inbox], details: { intent: details.intent } });
        expect(JSON.parse(bundle.contents).details).toMatchObject(details);
        expect(bundle.patch).toContain(`-${stock.trim()}`);
        expect(bundle.patch).toContain(`+${compact.trim()}`);
        expect(bundle.version).not.toBe("");
        return { bundle, sourceSha };
      }).pipe(Effect.provide(sender.layer));

      const input = { _tag: "Import" as const, appId, contents: bundle.contents };
      const installedSha = yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        yield* apps.prepare(appId);
        const otherApp = yield* apps.prepare("brain-2");
        const before = yield* targetGit("rev-parse", "HEAD");
        const review = yield* apps.transferMod(input);
        if (review._tag !== "Review") return yield* Effect.die("Missing import review");
        expect(review).toMatchObject({
          name,
          patch: bundle.patch,
          files: [inbox],
          version: bundle.version,
          details: { intent: "Tighter inbox rows so more mail fits on screen", author: "Dana" },
          privacy: { blocking: [], warnings: [] },
        });
        expect(review.conflict).toBeUndefined();
        const confirm = { revision: review.revision };
        expect(
          (yield* apps
            .transferMod({ ...input, confirm: { revision: "0".repeat(review.revision.length) } })
            .pipe(Effect.flip)).reason,
        ).toBe("mod_changed");
        expect(
          (yield* apps.transferMod({ ...input, appId: "brain-2" }).pipe(Effect.flip)).reason,
        ).toBe("wrong_app");
        const tampered = bundle.contents.replace(
          compact.trim(),
          "export const compactInbox = null;",
        );
        expect(tampered).not.toBe(bundle.contents);
        expect(
          (yield* apps.transferMod({ ...input, contents: tampered }).pipe(Effect.flip)).reason,
        ).toBe("invalid_input");
        expect(yield* fs.readFileString(join(otherApp.path, calendar))).toBe(calendarApp);
        expect((yield* apps.status()).apps[appId]?.installedMods ?? []).toEqual([]);
        expect(yield* fs.readFileString(recipientFile)).toBe(stock);
        expect(yield* targetGit("rev-parse", "HEAD")).toBe(before);
        expect(yield* targetGit("status", "--porcelain")).toBe("");

        yield* fs.writeFileString(recipientUnrelated, "staged recipient edit\n");
        yield* targetGit("add", "--", unrelated);
        const stagedTree = yield* targetGit("write-tree");
        yield* fs.writeFileString(recipientUnrelated, "unstaged recipient edit\n");
        expect((yield* apps.transferMod({ ...input, confirm }).pipe(Effect.flip)).reason).toBe(
          "dirty",
        );
        expect(yield* targetGit("write-tree")).toBe(stagedTree);
        expect(yield* fs.readFileString(recipientUnrelated)).toBe("unstaged recipient edit\n");
        expect(yield* fs.readFileString(recipientFile)).toBe(stock);
        expect(yield* targetGit("rev-parse", "HEAD")).toBe(before);
        yield* targetGit("restore", "--source=HEAD", "--staged", "--worktree", "--", unrelated);

        const hooks = join(recipient.base, "recipient-hooks");
        yield* fs.makeDirectory(hooks);
        yield* targetGit("config", "--local", "core.hooksPath", hooks);
        const hook = join(hooks, "pre-commit");
        yield* fs.writeFileString(hook, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
        expect((yield* apps.transferMod({ ...input, confirm }).pipe(Effect.flip)).reason).toBe(
          "command",
        );
        expect(yield* targetGit("status", "--porcelain")).toBe("");
        expect(yield* fs.readFileString(recipientFile)).toBe(stock);
        expect(yield* targetGit("rev-parse", "HEAD")).toBe(before);
        yield* fs.remove(hook);
        yield* targetGit("commit", "--allow-empty", "-m", "Independent change");
        const nextHead = yield* targetGit("rev-parse", "HEAD");
        expect((yield* apps.transferMod({ ...input, confirm }).pipe(Effect.flip)).reason).toBe(
          "mod_changed",
        );
        const renewed = yield* apps.transferMod(input);
        if (renewed._tag !== "Review") return yield* Effect.die("Missing new import review");
        expect(renewed.version).toBe(bundle.version);
        expect(renewed.revision).not.toBe(confirm.revision);
        const installed = yield* apps.transferMod({
          ...input,
          confirm: { revision: renewed.revision },
        });
        if (installed._tag !== "Installed") return yield* Effect.die("Missing installation");
        const installedSha = installed.record.build.sha;
        expect(installedSha).not.toBe(sourceSha);
        expect(installed.record.installedMods).toEqual([
          expect.objectContaining({
            id: expect.stringMatching(/^personal\//),
            commitSha: installedSha,
          }),
        ]);
        expect(yield* targetGit("rev-parse", "HEAD^")).toBe(nextHead);
        expect(yield* targetGit("log", "-1", "--format=%(trailers:key=Mod-Intent,valueonly)")).toBe(
          "Tighter inbox rows so more mail fits on screen",
        );
        const copyInput = {
          _tag: "Export" as const,
          appId,
          commitSha: installedSha,
          details: { intent: "Passing it on" },
        };
        const copyPreview = yield* apps.transferMod(copyInput);
        if (copyPreview._tag !== "Preview") return yield* Effect.die("Missing recipient preview");
        const copy = yield* apps.transferMod({
          ...copyInput,
          confirm: { revision: copyPreview.revision },
        });
        if (copy._tag !== "Exported") return yield* Effect.die("Missing recipient export");
        expect(copy.patch).toBe(bundle.patch);
        expect(copy.version).toBe(bundle.version);
        expect(yield* fs.readFileString(recipientFile)).toBe(compact);
        expect(yield* fs.readFileString(recipientUnrelated)).toBe(recipientApp);
        expect(yield* targetGit("status", "--porcelain")).toBe("");
        return installedSha;
      }).pipe(Effect.provide(recipient.layer));

      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        expect((yield* apps.status()).apps[appId]?.installedMods?.[0]?.commitSha).toBe(
          installedSha,
        );
        yield* apps.prepare(appId);
        expect((yield* apps.transferMod(input).pipe(Effect.flip)).reason).toBe("already_installed");
        expect(yield* targetGit("rev-parse", "HEAD")).toBe(installedSha);
        yield* apps.revertMod(appId, installedSha);
        expect((yield* apps.status()).apps[appId]?.installedMods ?? []).toEqual([]);
        expect(yield* fs.readFileString(recipientFile)).toBe(stock);
        expect(yield* fs.readFileString(recipientUnrelated)).toBe(recipientApp);
        expect(yield* targetGit("status", "--porcelain")).toBe("");
        expect(
          (yield* apps
            .transferMod({
              _tag: "Export",
              appId,
              commitSha: installedSha,
              details: { intent: "x" },
            })
            .pipe(Effect.flip)).reason,
        ).toBe("invalid_input");
      }).pipe(Effect.provide(recipient.layer));

      expect(yield* sourceGit("rev-parse", "HEAD")).toBe(sourceSha);
      expect(yield* fs.readFileString(senderFile)).toBe(compact);
      expect(yield* sourceGit("status", "--porcelain")).toBe("");
    }),
  );

  const shareFixture = Effect.fn("shareFixture")(function* (
    content: string,
    details: { intent: string },
  ) {
    const sender = yield* setup({ realGit: true });
    const appId = "tasks-2";
    const inbox = "app/components/mail/InboxList.tsx";
    const file = `templates/${appId}/${inbox}`;
    const stock = "export const compactInbox = false;\n";
    yield* cloneLabs(sender.base, sender.root, { [file]: stock });
    return yield* Effect.gen(function* () {
      const apps = yield* CustomApps.CustomApps;
      yield* apps.prepare(appId);
      yield* sender.fs.writeFileString(sender.join(sender.path, file), content);
      const review = yield* apps.saveMod({ appId });
      if (review._tag !== "Review") return yield* Effect.die("Missing save review");
      const saved = yield* apps.saveMod({
        appId,
        confirm: { revision: review.revision, summary: "Compact inbox" },
      });
      if (saved._tag !== "Saved") return yield* Effect.die("Missing save");
      const input = {
        _tag: "Export" as const,
        appId,
        commitSha: saved.record.build.sha,
        details,
      };
      const preview = yield* apps.transferMod(input);
      if (preview._tag !== "Preview") return yield* Effect.die("Missing preview");
      return { apps, input, preview, appId, file, inbox, stock };
    }).pipe(Effect.provide(sender.layer));
  });

  it.effect("never exports a secret, and shows warnings before the author consents", () =>
    Effect.gen(function* () {
      const secret = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");
      const shared = yield* shareFixture(
        `export const compactInbox = true;\n// ask dana@acme.test\nexport const t = "${secret}";\n`,
        { intent: "Compact inbox" },
      );
      const { preview, input, file: inbox, apps } = shared;
      expect(preview.privacy.blocking).toEqual([{ kind: "secret-token", file: inbox, line: 3 }]);
      expect(preview.privacy.warnings).toEqual([{ kind: "email-address", file: inbox, line: 2 }]);
      expect(JSON.stringify(preview.privacy)).not.toContain(secret);
      const refused = yield* apps
        .transferMod({ ...input, confirm: { revision: preview.revision } })
        .pipe(Effect.flip);
      expect(refused.reason).toBe("privacy_blocked");
      expect(JSON.stringify(refused)).not.toContain(secret);
    }),
  );

  it.effect("lets a warning-only mod export once the author has seen it", () =>
    Effect.gen(function* () {
      const shared = yield* shareFixture(
        "export const compactInbox = true;\n// ask dana@acme.test\n",
        { intent: "Compact inbox" },
      );
      expect(shared.preview.privacy.blocking).toEqual([]);
      expect(shared.preview.privacy.warnings).toHaveLength(1);
      const bundle = yield* shared.apps.transferMod({
        ...shared.input,
        confirm: { revision: shared.preview.revision },
      });
      expect(bundle._tag).toBe("Exported");
    }),
  );

  it.effect(
    "installs for a second clean person, removes and re-adds, and refuses a conflicting copy untouched",
    () =>
      Effect.gen(function* () {
        const compact = "export const compactInbox = true;\n";
        const shared = yield* shareFixture(compact, { intent: "Compact inbox" });
        const { appId, file, stock } = shared;
        const bundle = yield* shared.apps.transferMod({
          ...shared.input,
          confirm: { revision: shared.preview.revision },
        });
        if (bundle._tag !== "Exported") return yield* Effect.die("Missing export");
        const input = { _tag: "Import" as const, appId, contents: bundle.contents };

        const clean = yield* setup({ realGit: true });
        const cleanLabs = yield* cloneLabs(clean.base, clean.root, { [file]: stock });
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          yield* apps.prepare(appId);
          for (const round of [1, 2]) {
            const review = yield* apps.transferMod(input);
            if (review._tag !== "Review") return yield* Effect.die("Missing review " + round);
            expect(review.conflict).toBeUndefined();
            const installed = yield* apps.transferMod({
              ...input,
              confirm: { revision: review.revision },
            });
            if (installed._tag !== "Installed") return yield* Effect.die("Missing install");
            expect(yield* clean.fs.readFileString(clean.join(clean.path, file))).toBe(compact);
            yield* apps.revertMod(appId, installed.record.build.sha);
            expect(yield* clean.fs.readFileString(clean.join(clean.path, file))).toBe(stock);
          }
          expect(yield* cleanLabs.git(clean.path, "status", "--porcelain")).toBe("");
        }).pipe(Effect.provide(clean.layer));

        // A recipient who already rewrote the same line: shown, explained, never applied.
        const busy = yield* setup({ realGit: true });
        const busyLabs = yield* cloneLabs(busy.base, busy.root, { [file]: stock });
        yield* busyLabs.write(file, 'export const compactInbox = "mine";\n');
        yield* busyLabs.commit("Recipient rewrote the same line");
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          yield* apps.prepare(appId);
          const before = yield* busyLabs.git(busy.path, "rev-parse", "HEAD");
          const review = yield* apps.transferMod(input);
          if (review._tag !== "Review") return yield* Effect.die("Missing conflict review");
          expect(review.conflict).toEqual([file]);
          expect(review.details?.intent).toBe("Compact inbox");
          const refused = yield* apps
            .transferMod({ ...input, confirm: { revision: review.revision } })
            .pipe(Effect.flip);
          expect(refused.reason).toBe("mod_conflict");
          expect(yield* busyLabs.git(busy.path, "rev-parse", "HEAD")).toBe(before);
          expect(yield* busyLabs.git(busy.path, "status", "--porcelain")).toBe("");
        }).pipe(Effect.provide(busy.layer));
      }),
  );

  it.effect("keeps a reviewed deletion unstaged on failed commit and refuses a changed base", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ realGit: true });
      const { fs, join, path } = fixture;
      const labs = yield* cloneLabs(fixture.base, fixture.root);
      const git = (...args: string[]) => labs.git(path, ...args);
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const input = { appId: "tasks-2" };
        yield* apps.prepare(input.appId);
        const before = yield* git("rev-parse", "HEAD");
        const index = yield* git("write-tree");
        const file = join(path, "templates/tasks-2/app.tsx");
        yield* fs.remove(file);
        const review = yield* apps.saveMod(input);
        if (review._tag !== "Review") return yield* Effect.die("Unexpected save");
        expect(review.files).toEqual(["app.tsx"]);
        const confirm = { revision: review.revision, summary: "Remove old entry" };
        const hooks = join(fixture.base, "test-hooks");
        yield* fs.makeDirectory(hooks);
        yield* git("config", "--local", "core.hooksPath", hooks);
        const hook = join(hooks, "pre-commit");
        yield* fs.writeFileString(hook, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
        expect((yield* apps.saveMod({ ...input, confirm }).pipe(Effect.flip)).reason).toBe(
          "command",
        );
        expect(yield* git("rev-parse", "HEAD")).toBe(before);
        expect(yield* git("write-tree")).toBe(index);
        expect(yield* fs.exists(file)).toBe(false);
        yield* fs.remove(hook);
        yield* git("commit", "--allow-empty", "-m", "Independent change");
        expect((yield* apps.saveMod({ ...input, confirm }).pipe(Effect.flip)).reason).toBe(
          "mod_changed",
        );
        yield* git("switch", "--detach");
        expect((yield* apps.saveMod(input).pipe(Effect.flip)).reason).toBe("wrong_branch");
        expect(yield* git("write-tree")).toBe(index);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("refuses links and hidden files even when they appear inside the app", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ realGit: true });
      const { fs, join, path } = fixture;
      const labs = yield* cloneLabs(fixture.base, fixture.root);
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const input = { appId: "tasks-2" };
        yield* apps.prepare(input.appId);
        const dir = join(path, "templates/tasks-2");
        const hidden = join(dir, ".local-config");
        yield* fs.writeFileString(hidden, "fixture");
        expect((yield* apps.saveMod(input).pipe(Effect.flip)).reason).toBe("mod_scope");
        yield* fs.remove(hidden);
        yield* fs.symlink("app.tsx", join(dir, "another.tsx"));
        expect((yield* apps.saveMod(input).pipe(Effect.flip)).reason).toBe("mod_scope");
        expect(yield* labs.git(path, "diff", "--cached", "--name-only")).toBe("");
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("refuses unrelated edits, a staged index, and fabricated mod metadata", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ realGit: true });
      const { fs, join, path } = fixture;
      const labs = yield* cloneLabs(fixture.base, fixture.root);
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const input = { appId: "tasks-2" };
        yield* apps.prepare(input.appId);
        const file = "templates/tasks-2/app.tsx";
        const before = yield* labs.git(path, "rev-parse", "HEAD");
        yield* fs.writeFileString(join(path, file), "export const app = 2;\n");
        const other = join(path, "unrelated.txt");
        yield* fs.writeFileString(other, "keep me");
        expect((yield* apps.saveMod(input).pipe(Effect.flip)).reason).toBe("mod_scope");
        expect(yield* fs.readFileString(other)).toBe("keep me");
        yield* fs.remove(other);
        yield* labs.git(path, "add", file);
        const index = yield* labs.git(path, "write-tree");
        yield* fs.writeFileString(join(path, file), "export const app = 3;\n");
        expect((yield* apps.saveMod(input).pipe(Effect.flip)).reason).toBe("mod_scope");
        expect(
          (yield* apps.publish(input.appId, "Title\n\nMod: other").pipe(Effect.flip)).reason,
        ).toBe("invalid_input");
        expect(yield* labs.git(path, "rev-parse", "HEAD")).toBe(before);
        expect(yield* labs.git(path, "write-tree")).toBe(index);
        expect(yield* fs.readFileString(join(path, file))).toBe("export const app = 3;\n");
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("keeps a share draft through revert until a remote has all of it", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ realGit: true });
      const { fs, join } = fixture;
      const { git, clone } = yield* cloneLabs(fixture.base, fixture.root);
      const sharePath = join(fixture.root, "shares", "tasks-2");
      const shareBranch = "mod/octocat/tasks-2";
      const draftDir = join(sharePath, "mods", "mail-compact-rows");
      const hasBranch = (name: string) =>
        git(clone, "branch", "--list", name).pipe(Effect.map((listed) => listed !== ""));
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        expect((yield* apps.shareMod("tasks-2").pipe(Effect.flip)).reason).toBe("not_forked");
        // A fresh draft holds nothing to lose.
        yield* apps.fork("tasks-2");
        yield* apps.shareMod("tasks-2");
        expect(yield* apps.revert("tasks-2")).toEqual({ appId: "tasks-2" });
        expect(yield* fs.exists(sharePath)).toBe(false);
        expect(yield* hasBranch(shareBranch)).toBe(false);

        // An unpushed commit keeps the draft, and the app still reverts.
        yield* apps.fork("tasks-2");
        yield* apps.shareMod("tasks-2");
        yield* fs.makeDirectory(draftDir);
        yield* fs.writeFileString(
          join(draftDir, "mod.json"),
          encodeJson(labsManifest("mail-compact-rows")),
        );
        yield* git(sharePath, "add", "--all");
        yield* git(sharePath, "commit", "-m", "Draft compact rows");
        const kept = {
          appId: "tasks-2",
          shareDraft: { path: sharePath, branch: shareBranch },
        };
        expect(yield* apps.revert("tasks-2")).toEqual(kept);
        expect(yield* apps.status()).toEqual({ apps: {} });
        expect(yield* fs.exists(fixture.path)).toBe(false);
        expect(yield* hasBranch(branch)).toBe(false);
        expect(yield* fs.exists(join(draftDir, "mod.json"))).toBe(true);

        // Pushed, but with an uncommitted edit, it stays too.
        yield* git(sharePath, "push", "origin", `${shareBranch}:${shareBranch}`);
        yield* fs.writeFileString(join(draftDir, "MOD.md"), "# mail-compact-rows\n");
        expect(yield* apps.revert("tasks-2")).toEqual(kept);
        expect(yield* hasBranch(shareBranch)).toBe(true);

        // Once a remote has all of it, reverting again removes it.
        yield* fs.remove(join(draftDir, "MOD.md"));
        expect(yield* apps.revert("tasks-2")).toEqual({ appId: "tasks-2" });
        expect(yield* fs.exists(sharePath)).toBe(false);
        expect(yield* hasBranch(shareBranch)).toBe(false);
        expect(fixture.calls.some((call) => call.args[0] === "push")).toBe(false);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect(
    "refuses bare pushes from every labs worktree, older clones too, and fails on an upstream it can't clear",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({ realGit: true });
        const { fs, join } = fixture;
        const { git, clone } = yield* cloneLabs(fixture.base, fixture.root);
        const runner = yield* ProcessRunner.make();
        const sharePath = join(fixture.root, "shares", "tasks-2");
        // The user's global push.default picks a bare push's target: upstream sends a custom
        // branch that tracks labs main there, current sends a share branch to its own name.
        const barePush = Effect.fn("CustomAppsTest.barePush")(function* (
          cwd: string,
          mode: string,
        ) {
          const config = join(fixture.base, `push-${mode}.gitconfig`);
          yield* fs.writeFileString(config, `[push]\n\tdefault = ${mode}\n`);
          return yield* runner
            .run({
              command: "git",
              args: ["push"],
              cwd,
              env: { GIT_CONFIG_GLOBAL: config },
            })
            .pipe(Effect.orDie);
        });
        const labsRefs = () => git(clone, "ls-remote", "origin");
        // Custom branches made before --no-track track labs main.
        yield* git(clone, "branch", "--track", branch, "origin/main");
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          // An upstream git can't clear fails the fork.
          const lock = join(clone, ".git", "config.lock");
          fixture.local.beforeGit = (args) =>
            args[0] === "branch" && args[1] === "--unset-upstream"
              ? fs.writeFileString(lock, "").pipe(Effect.orDie)
              : Effect.void;
          expect((yield* apps.fork("tasks-2").pipe(Effect.flip)).operation).toBe("clear upstream");
          fixture.local.beforeGit = undefined;
          yield* fs.remove(lock);
          yield* apps.fork("tasks-2");
          expect(yield* git(clone, "config", "--get", "push.default")).toBe("nothing");

          // A clone from before this, whose custom branch tracks labs main and has a commit.
          yield* git(clone, "config", "--unset", "push.default");
          yield* git(clone, "branch", "--set-upstream-to=origin/main", branch);
          yield* fs.writeFileString(join(fixture.path, "templates", "tasks-2", "app.tsx"), "1;\n");
          yield* git(fixture.path, "commit", "--all", "-m", "Edit the app");
          yield* apps.shareMod("tasks-2");
          expect(yield* git(clone, "config", "--get", "push.default")).toBe("nothing");
          const refs = yield* labsRefs();
          for (const [cwd, mode] of [
            [fixture.path, "upstream"],
            [sharePath, "current"],
          ] as const) {
            const pushed = yield* barePush(cwd, mode);
            expect(pushed.code).not.toBe(0);
            expect(pushed.stderr).toContain('push.default is "nothing"');
          }
          expect(yield* labsRefs()).toBe(refs);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("checks out fleet/v2/flows beside the app, in new and older worktrees", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ realGit: true });
      const { fs, join } = fixture;
      const labs = yield* makeLabs(fixture.base, fixture.root);
      yield* labs.write("templates/tasks-2/app.tsx", "export const app = 1;\n");
      yield* labs.write("fleet/v2/flows/content-2-fixture-label.mts", "export {};\n");
      yield* labs.write("fleet/v2/runs/log.md", "fleet notes\n");
      yield* labs.commit("Add mail and fleet flows");
      yield* labs.git(
        fixture.base,
        "clone",
        "--filter=blob:none",
        "--no-checkout",
        labs.url,
        labs.clone,
      );
      const flows = join(fixture.path, "fleet", "v2", "flows", "content-2-fixture-label.mts");
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        yield* apps.fork("tasks-2");
        expect(yield* fs.exists(flows)).toBe(true);
        expect(yield* fs.exists(join(fixture.path, "fleet", "v2", "runs"))).toBe(false);

        // A worktree forked before fleet/v2/flows joined the checkout.
        yield* labs.git(fixture.path, "sparse-checkout", "set", "--cone", "templates/tasks-2");
        expect(yield* fs.exists(flows)).toBe(false);
        yield* apps.fork("tasks-2");
        expect(yield* fs.exists(flows)).toBe(true);
        expect(yield* fs.exists(join(fixture.path, "templates", "tasks-2", "app.tsx"))).toBe(true);
        expect(yield* fs.exists(join(fixture.path, "fleet", "v2", "runs"))).toBe(false);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("keeps a share draft that's detached or changes during revert", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ realGit: true });
      const { fs, join } = fixture;
      const { git, clone } = yield* cloneLabs(fixture.base, fixture.root);
      const sharePath = join(fixture.root, "shares", "tasks-2");
      const shareBranch = "mod/octocat/tasks-2";
      const kept = {
        appId: "tasks-2",
        shareDraft: { path: sharePath, branch: shareBranch },
      };
      const late = join(sharePath, "mods", "late.md");
      const commitLate = Effect.fn("CustomAppsTest.commitLate")(function* () {
        yield* fs.writeFileString(late, "late\n");
        yield* git(sharePath, "add", "--all");
        yield* git(sharePath, "commit", "-m", "Late draft");
      });
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        yield* apps.fork("tasks-2");
        yield* apps.shareMod("tasks-2");
        // A detached share worktree is left alone.
        yield* git(sharePath, "switch", "--detach");
        expect(yield* apps.revert("tasks-2")).toEqual(kept);
        expect(yield* fs.exists(join(sharePath, "mods"))).toBe(true);
        yield* git(sharePath, "switch", shareBranch);
        yield* apps.fork("tasks-2");
        const checked = yield* git(clone, "rev-parse", shareBranch);

        // A file written after the check, while the app's own worktree goes.
        fixture.local.beforeGit = (args) =>
          args[0] === "worktree" && args[1] === "remove" && args.at(-1) === fixture.path
            ? fs.writeFileString(late, "late\n").pipe(Effect.orDie)
            : Effect.void;
        expect(yield* apps.revert("tasks-2")).toEqual(kept);
        fixture.local.beforeGit = undefined;
        expect(yield* apps.status()).toEqual({ apps: {} });
        expect(yield* fs.exists(fixture.path)).toBe(false);
        expect(yield* fs.readFileString(late)).toBe("late\n");
        expect(yield* git(clone, "rev-parse", shareBranch)).toBe(checked);

        // A commit made after the check, just before the share worktree goes.
        yield* fs.remove(late);
        fixture.local.beforeGit = (args) =>
          args[0] === "worktree" && args[1] === "remove" && args.at(-1) === sharePath
            ? commitLate().pipe(Effect.orDie)
            : Effect.void;
        expect(yield* apps.revert("tasks-2")).toEqual(kept);
        fixture.local.beforeGit = undefined;
        expect(yield* git(clone, "rev-parse", shareBranch)).not.toBe(checked);
        expect(yield* git(clone, "log", "-1", "--format=%s", shareBranch)).toBe("Late draft");
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("rejects traversal, unsafe publishing, dirty resync and commit failures", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        expect((yield* apps.fork("../escape").pipe(Effect.flip)).reason).toBe("invalid_input");
        expect((yield* apps.select("constructor", "prod").pipe(Effect.flip)).reason).toBe(
          "not_forked",
        );
        expect(fixture.calls).toHaveLength(0);
        yield* apps.fork("tasks-2");
        expect((yield* apps.select("tasks-2", "custom").pipe(Effect.flip)).reason).toBe(
          "build_not_ready",
        );
        fixture.local.dirty = true;
        expect((yield* apps.resync("tasks-2").pipe(Effect.flip)).reason).toBe("dirty");
        fixture.local.branch = "integrate";
        expect((yield* apps.publish("tasks-2", "Change").pipe(Effect.flip)).reason).toBe(
          "wrong_branch",
        );
        fixture.local.branch = branch;
        fixture.local.fail = "commit";
        expect((yield* apps.publish("tasks-2", "Change").pipe(Effect.flip)).message).toBe(
          "Custom app commit changes failed: fixture command failure",
        );
        expect((yield* apps.status()).apps["tasks-2"]?.build.state).toBe("none");
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect.each(["install", "build"])(
    "reports the timed-out %s step without suggesting sign-in",
    (step) =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        fixture.install.timeoutStep = step;
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          const error = yield* apps.prepare("tasks-2", undefined, "background").pipe(Effect.flip);
          const operation =
            step === "install" ? "install local frontend" : "build frontend dependencies";
          expect(error.message).toBe(`Custom app ${operation} failed: timed out after 10 minutes`);
          expect(fixture.starts).toHaveLength(0);
          expect(
            fixture.calls.filter((call) => call.command === "pnpm" && call.args.includes(step)),
          ).toHaveLength(1);
          fixture.install.timeoutStep = "";
          yield* apps.prepare("tasks-2", undefined, "background");
          expect(fixture.starts).toHaveLength(1);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "previews past a stale Labs lockfile without keeping the drift, and names other install errors",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          fixture.install.frozenStderr = "ERR_PNPM_EAI_AGAIN  getaddrinfo registry.npmjs.org";
          expect((yield* apps.prepare("tasks-2").pipe(Effect.flip)).message).toBe(
            "Custom app install local frontend failed: ERR_PNPM_EAI_AGAIN  getaddrinfo registry.npmjs.org",
          );
          fixture.install.frozenStderr =
            "ERR_PNPM_OUTDATED_LOCKFILE  pnpm-lock.yaml is not up to date";
          yield* apps.prepare("tasks-2");
          const commands = fixture.calls.map((call) => `${call.command} ${call.args.join(" ")}`);
          const fallback = commands.indexOf(
            "pnpm --filter tasks-2... install --no-frozen-lockfile --ignore-scripts",
          );
          expect(fallback).toBeGreaterThan(-1);
          expect(commands.indexOf("git checkout -- pnpm-lock.yaml")).toBeGreaterThan(fallback);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("checks GitHub sign-in before touching the repository when signed in", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        expect(yield* apps.githubAuth).toEqual({
          signedIn: true,
          labsAccess: "allowed",
          host: "github.com",
          login: "octocat",
        });
        yield* apps.fork("tasks-2");
        expect(fixture.calls[2]?.args.slice(0, 2)).toEqual(["auth", "status"]);
        expect(fixture.calls.find((call) => call.args.includes("user"))).toBeDefined();
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("distinguishes a denied Labs repository from a failed access check", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        fixture.auth.repoStatus = 404;
        expect((yield* apps.githubAuth).labsAccess).toBe("denied");
        expect((yield* apps.fork("tasks-2").pipe(Effect.flip)).reason).toBe("labs_access_denied");
        fixture.auth.repoStatus = 503;
        expect((yield* apps.githubAuth.pipe(Effect.flip)).operation).toBe(
          "check Labs repository access",
        );
        expect(fixture.calls.every((call) => call.command === "gh")).toBe(true);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("returns github_not_signed_in without cloning, then forks after sign-in", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      fixture.auth.signedIn = false;
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        expect((yield* apps.githubAuth).signedIn).toBe(false);
        const error = yield* apps.fork("tasks-2").pipe(Effect.flip);
        expect(error.reason).toBe("github_not_signed_in");
        expect(error.message).toContain("Sign in to GitHub to make your own version");
        expect(fixture.calls.every((call) => call.command === "gh")).toBe(true);
        expect(yield* apps.githubSignIn).toEqual({
          code: "ABCD-1234",
          url: "https://github.com/login/device",
        });
        expect((yield* apps.githubAuth).signedIn).toBe(true);
        expect((yield* apps.fork("tasks-2")).branch).toBe(branch);
      }).pipe(Effect.provide(fixture.layer), (effect) =>
        withEnv({ GH_TOKEN: undefined, GITHUB_TOKEN: undefined }, effect),
      );
    }),
  );

  it.effect("forks with GH_TOKEN, GH_HOST and GH_CONFIG_DIR from the server environment", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      fixture.auth.signedIn = false;
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        expect((yield* apps.fork("tasks-2")).branch).toBe(branch);
        const gh = fixture.calls.find((call) => call.command === "gh");
        expect(gh?.env).toMatchObject({
          GH_TOKEN: "fixture-token",
          GH_HOST: "github.com",
          GH_CONFIG_DIR: "/tmp/fixture-gh",
        });
        const git = fixture.calls.find((call) => call.command === "git");
        const index = Number(git?.env?.GIT_CONFIG_COUNT) - 1;
        expect(git?.env).toMatchObject({
          [`GIT_CONFIG_KEY_${index}`]: "credential.https://github.com.helper",
          [`GIT_CONFIG_VALUE_${index}`]: "!gh auth git-credential",
        });
      }).pipe(Effect.provide(fixture.layer), (effect) =>
        withEnv(
          {
            GH_TOKEN: "fixture-token",
            GH_HOST: "github.com",
            GH_CONFIG_DIR: "/tmp/fixture-gh",
          },
          effect,
        ),
      );
    }),
  );

  it.effect(
    "lists no mods until cloned, then labs main's through git without misfiled recipes, and publishes and reverts a Mod commit locally",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          expect(yield* apps.listMods("tasks-2")).toEqual({
            mods: [],
          });
          expect(fixture.calls).toHaveLength(0);

          yield* apps.fork("tasks-2");
          const manifest = {
            id: "mail-triage-lanes",
            name: "Triage lanes",
            tagline: "Sort the inbox.",
            app: "tasks-2",
            author: { name: "Labs Author", github: "labs-author" },
            version: "2.0.0",
            previewKind: "board",
          };
          fixture.local.labs = {
            "mods/mail-triage-lanes/mod.json": encodeJson(manifest),
            "mods/mail-triage-lanes/MOD.md": "# Triage lanes\n",
            "mods/unfinished/mod.json": encodeJson({
              ...manifest,
              id: "unfinished",
            }),
            "mods/renamed/mod.json": encodeJson({
              ...manifest,
              id: "renamed-elsewhere",
            }),
            "mods/renamed/MOD.md": "# Renamed\n",
          };
          fixture.local.fail = "fetch";
          const { author, ...fields } = manifest;
          expect(yield* apps.listMods("tasks-2")).toEqual({
            mods: [
              {
                ...fields,
                authorName: author.name,
                authorGithub: author.github,
                modMd: "# Triage lanes\n",
              },
            ],
          });
          fixture.local.fail = "";

          fixture.local.dirty = true;
          fixture.local.logOutput = [
            sha,
            updatedAt,
            "custom(tasks-2): Add 3-Lane Triage Board",
            "Mod: mail-triage-lanes@1.0.0\n",
          ].join("\u001f");
          const published = yield* apps.publish(
            "tasks-2",
            "Add 3-Lane Triage Board",
            "mail-triage-lanes@1.0.0",
          );
          const commitCall = fixture.calls.find(
            (call) => call.command === "git" && call.args[0] === "commit",
          );
          expect(commitCall?.args[2]).toBe(
            "custom(tasks-2): Add 3-Lane Triage Board\n\nMod: mail-triage-lanes@1.0.0",
          );
          expect(published.installedMods).toEqual([
            {
              id: "mail-triage-lanes@1.0.0",
              commitSha: sha,
              subject: "custom(tasks-2): Add 3-Lane Triage Board",
              appliedAt: updatedAt,
            },
          ]);

          fixture.local.fail = "log";
          expect((yield* apps.revertMod("tasks-2", sha).pipe(Effect.flip)).reason).toBe(
            "invalid_input",
          );
          fixture.local.fail = "";
          const one = fixture.local.logOutput;
          fixture.local.logOutput = [one, one.replace(sha, sha.slice(0, 39) + "b")].join("\u001e");
          expect((yield* apps.revertMod("tasks-2", sha.slice(0, 7)).pipe(Effect.flip)).reason).toBe(
            "invalid_input",
          );
          expect(fixture.calls.some((call) => call.args[0] === "revert")).toBe(false);
          fixture.local.logOutput = one;
          fixture.local.fail = "revert";
          expect((yield* apps.revertMod("tasks-2", sha).pipe(Effect.flip)).reason).toBe("command");
          expect(fixture.local.logOutput).toBe(one);
          fixture.local.fail = "";
          const reverted = yield* apps.revertMod("tasks-2", sha);
          expect(reverted.conflicts).toEqual([]);
          expect(reverted.record?.installedMods).toBeUndefined();
          expect(fixture.calls.some((call) => call.args[0] === "push")).toBe(false);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "keeps labs main's last complete catalog through an interrupted clone, offline reads and a fetched ref without blobs",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({ realGit: true });
        const labs = yield* makeLabs(fixture.base, fixture.root);
        const { git, clone } = labs;
        const manifest = (id: string, version: string) => ({
          id,
          name: id,
          tagline: "A labs mod.",
          app: "tasks-2",
          author: { name: "Labs Author", github: "labs-author" },
          version,
          previewKind: "board",
        });
        const recipe = (id: string, version: string) => {
          const { author, ...fields } = manifest(id, version);
          return {
            ...fields,
            authorName: author.name,
            authorGithub: author.github,
            modMd: `# ${id}\n`,
          };
        };
        const writeMod = Effect.fn("CustomAppsTest.writeMod")(function* (
          id: string,
          version: string,
        ) {
          yield* labs.write(`mods/${id}/mod.json`, encodeJson(manifest(id, version)));
          yield* labs.write(`mods/${id}/MOD.md`, `# ${id}\n`);
        });
        yield* writeMod("mail-triage-lanes", "1.0.0");
        yield* labs.commit("Add triage lanes");
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          // An interrupted clone leaves .git without origin/main.
          yield* git(fixture.base, "init", clone);
          expect(yield* apps.listMods("tasks-2")).toEqual({
            mods: [],
          });
          yield* fixture.fs.remove(clone, { recursive: true });
          yield* git(fixture.root, "clone", "--filter=blob:none", "--no-checkout", labs.url, clone);
          // Offline before the first listing, no recipe blob is on disk yet.
          yield* git(clone, "remote", "set-url", "origin", labs.offlineUrl);
          expect(yield* apps.listMods("tasks-2")).toEqual({
            mods: [],
          });
          yield* git(clone, "remote", "set-url", "origin", labs.url);
          const first = { mods: [recipe("mail-triage-lanes", "1.0.0")] };
          expect(yield* apps.listMods("tasks-2")).toEqual(first);
          // A fetch moves origin/main to a commit whose new blobs aren't on disk.
          yield* writeMod("mail-triage-lanes", "2.0.0");
          yield* writeMod("mail-compact-rows", "1.0.0");
          yield* labs.commit("Update triage lanes and add compact rows");
          yield* git(clone, "fetch", "origin", "+refs/heads/main:refs/remotes/origin/main");
          yield* git(clone, "remote", "set-url", "origin", labs.offlineUrl);
          expect(yield* apps.listMods("tasks-2")).toEqual(first);
          yield* git(clone, "remote", "set-url", "origin", labs.url);
          expect(yield* apps.listMods("tasks-2")).toEqual({
            mods: [recipe("mail-compact-rows", "1.0.0"), recipe("mail-triage-lanes", "2.0.0")],
          });
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("refuses unknown, misspelled and other apps' mods before forking", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      fixture.local.labs = {
        "mods/mail-triage-lanes/mod.json": encodeJson(labsManifest("mail-triage-lanes")),
        "mods/mail-triage-lanes/MOD.md": "# mail-triage-lanes\n",
      };
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const unknown = yield* apps.installMod("tasks-2", "mail-zero-inbox").pipe(Effect.flip);
        expect(unknown.reason).toBe("unknown_mod");
        expect(unknown.message).toContain("custom_app_list_mods");
        const invalid = yield* apps.installMod("tasks-2", "../mail-triage-lanes").pipe(Effect.flip);
        expect(invalid.reason).toBe("invalid_input");
        const wrongApp = yield* apps.installMod("brain-2", "mail-triage-lanes").pipe(Effect.flip);
        expect(wrongApp.reason).toBe("wrong_app");
        expect(fixture.calls.some((call) => call.args[0] === "worktree")).toBe(false);
        expect(fixture.calls.some((call) => call.command === "pnpm")).toBe(false);
        expect(yield* apps.status()).toEqual({ apps: {} });
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("asks for GitHub sign-in before installing a mod", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      fixture.auth.signedIn = false;
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const error = yield* apps.installMod("tasks-2", "mail-triage-lanes").pipe(Effect.flip);
        expect(error.reason).toBe("github_not_signed_in");
        expect(fixture.calls.every((call) => call.command === "gh")).toBe(true);
      }).pipe(Effect.provide(fixture.layer), (effect) =>
        withEnv({ GH_TOKEN: undefined, GITHUB_TOKEN: undefined }, effect),
      );
    }),
  );

  it.effect(
    "installs a labs mod the bundled list lacks on a fresh machine, checked and versioned from one read of labs main before forking",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        fixture.local.labs = {
          "mods/mail-labs-only/mod.json": encodeJson(labsManifest("mail-labs-only")),
          "mods/mail-labs-only/MOD.md": "# mail-labs-only\n",
        };
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          const installed = yield* apps.installMod("tasks-2", "mail-labs-only");
          expect(installed).toMatchObject({
            path: fixture.path,
            appPath: fixture.join(fixture.path, "templates", "tasks-2"),
            branch,
            record: {
              mode: "custom",
              localPreview: { url: "http://127.0.0.1:4321/tasks-2" },
            },
            mod: {
              id: "mail-labs-only",
              version: "2.0.0",
              modMd: "# mail-labs-only\n",
            },
            modTrailer: `mail-labs-only@${modRevision}`,
          });
          const commands = fixture.calls.map((call) => call.args.join(" "));
          expect(commands.filter((command) => command.startsWith("ls-tree"))).toEqual([
            `ls-tree -r --name-only ${sha} mods`,
          ]);
          expect(commands.filter((command) => command.startsWith("show "))).toEqual([
            `show ${sha}:mods/mail-labs-only/mod.json`,
            `show ${sha}:mods/mail-labs-only/MOD.md`,
          ]);
          const log = commands.indexOf(`log -1 --format=%h ${sha} -- mods/mail-labs-only`);
          expect(log).toBeGreaterThan(-1);
          expect(log).toBeLessThan(commands.findIndex((command) => command.startsWith("worktree")));

          fixture.local.dirty = true;
          fixture.local.logOutput = [
            sha,
            updatedAt,
            "custom(tasks-2): Add the labs-only mod",
            `Mod: ${installed.modTrailer}\n`,
          ].join("\u001f");
          const published = yield* apps.publish(
            "tasks-2",
            "Add the labs-only mod",
            installed.modTrailer,
          );
          const commitCall = fixture.calls.find(
            (call) => call.command === "git" && call.args[0] === "commit",
          );
          expect(commitCall?.args[2]).toBe(
            `custom(tasks-2): Add the labs-only mod\n\nMod: mail-labs-only@${modRevision}`,
          );
          expect(published.installedMods?.map((mod) => mod.id)).toEqual([
            `mail-labs-only@${modRevision}`,
          ]);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  // The public apps never reach Labs: no Labs URL, no Labs access check and no sign-in.
  it.effect.each(["design", "clips"])(
    "forks %s from the public repository while signed out of GitHub",
    (publicId) =>
      Effect.gen(function* () {
        const fixture = yield* setup({ appId: publicId });
        fixture.auth.signedIn = false;
        fixture.auth.repoStatus = 404;
        fixture.local.branch = "custom/local/" + publicId;
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          const forked = yield* apps.fork(publicId);
          expect(forked.branch).toBe("custom/local/" + publicId);
          yield* apps.resync(publicId);
          const prepared = yield* apps.prepare(publicId);
          expect(prepared.record).toMatchObject({ source: "public", previewMode: "local-server" });
          expect(prepared.appPath).toBe(fixture.join(fixture.path, "templates", publicId));
          const env = fixture.starts.at(-1)?.env;
          expect(env).toMatchObject({
            AGENT_NATIVE_DEFAULT_SKIN: "house",
            AGENT_NATIVE_INCLUDE_REFERENCE_SKIN: "0",
          });
          // The House default is environment only: no other skin or theme override reaches the
          // runner, and the preview URL carries no query, so URL params and saved preferences win.
          expect(
            Object.keys(env ?? {})
              .filter((name) => /SKIN|THEME/i.test(name))
              .sort(),
          ).toEqual(["AGENT_NATIVE_DEFAULT_SKIN", "AGENT_NATIVE_INCLUDE_REFERENCE_SKIN"]);
          const previewUrl = (yield* apps.status()).apps[publicId]?.localPreview?.url ?? "";
          expect(previewUrl).toBe("http://127.0.0.1:4321/" + publicId);
          expect(new URL(previewUrl).search).toBe("");
          const calls = fixture.calls.map((call) => `${call.command} ${call.args.join(" ")}`);
          expect(calls.some((call) => call.includes("BuilderIO/agent-native.git"))).toBe(true);
          expect(calls.some((call) => call.includes("agent-native-labs"))).toBe(false);
          expect(calls.some((call) => call.includes("custom/local/" + publicId))).toBe(true);
          expect((yield* apps.status()).apps[publicId]).toBeDefined();
        }).pipe(Effect.provide(fixture.layer), (effect) =>
          withEnv({ GH_TOKEN: undefined, GITHUB_TOKEN: undefined }, effect),
        );
      }),
  );

  it.effect("only resumes an interrupted public Design fork from the matching clone", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ realGit: true, appId: "design" });
      const { base, root, fs, join, path } = fixture;
      const labs = yield* cloneLabs(base, root, { "templates/design/app.tsx": "original" });
      const publicClone = join(root, "agent-native");
      yield* labs.git(base, "clone", "--no-checkout", labs.url, publicClone);
      yield* labs.git(
        labs.clone,
        "worktree",
        "add",
        "-b",
        "custom/local/design",
        path,
        "origin/main",
      );
      const file = join(path, "templates/design/app.tsx");
      yield* fs.writeFileString(file, "unsaved");
      fixture.auth.signedIn = false;
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const error = yield* apps.prepare("design").pipe(Effect.flip);
        expect(error.operation).toBe("fork");
        expect(yield* apps.status()).toEqual({ apps: {} });
        expect(yield* fs.readFileString(file)).toBe("unsaved");
        expect(fixture.starts).toHaveLength(0);

        yield* labs.git(labs.clone, "worktree", "move", path, join(base, "old-design"));
        yield* labs.git(
          publicClone,
          "worktree",
          "add",
          "-b",
          "custom/local/design",
          path,
          "origin/main",
        );
        yield* fs.writeFileString(file, "local edits");
        expect((yield* apps.fork("design")).path).toBe(path);
        expect(yield* fs.readFileString(file)).toBe("local edits");
        expect((yield* apps.status()).apps.design?.source).toBe("public");
      }).pipe(Effect.provide(fixture.layer), (effect) =>
        withEnv({ GH_TOKEN: undefined, GITHUB_TOKEN: undefined }, effect),
      );
    }),
  );

  // An app that graduates to the public repo must not orphan work already forked from Labs.
  it.effect("keeps a record forked from Labs on Labs once its app is public", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ appId: "design" });
      fixture.auth.signedIn = false;
      yield* fixture.fs.makeDirectory(fixture.root, { recursive: true });
      yield* fixture.fs.writeFileString(
        fixture.join(fixture.root, "state.json"),
        encodeJson({
          version: 1,
          apps: {
            design: {
              branch: "custom/octocat/design",
              url: "",
              mode: "custom",
              autoSelect: false,
              build: { sha, state: "success", updatedAt },
            },
          },
        }),
      );
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        yield* fixture.fs.makeDirectory(fixture.join(fixture.root, "agent-native-labs", ".git"), {
          recursive: true,
        });
        for (const app of ["design", "clips"]) {
          for (const dir of ["mods", "templates/" + app + "/mods"]) {
            const id = (dir === "mods" ? "labs-" : "public-") + app;
            fixture.local.labs[dir + "/" + id + "/mod.json"] = encodeJson({
              ...labsManifest(id),
              app,
            });
            fixture.local.labs[dir + "/" + id + "/MOD.md"] = "# " + id;
          }
        }
        expect((yield* apps.listMods("design")).mods.map((mod) => mod.id)).toEqual(["labs-design"]);
        const error = yield* apps.resync("design").pipe(Effect.flip);
        expect(error.reason).toBe("github_not_signed_in");
        expect((yield* apps.status()).apps.design?.branch).toBe("custom/octocat/design");
        const commands = fixture.calls.map((call) => `${call.command} ${call.args.join(" ")}`);
        expect(commands.some((command) => command.includes("BuilderIO/agent-native.git"))).toBe(
          false,
        );
        expect((yield* apps.listMods()).mods.map((mod) => mod.id)).toEqual([
          "labs-design",
          "public-clips",
        ]);
      }).pipe(Effect.provide(fixture.layer), (effect) =>
        withEnv({ GH_TOKEN: undefined, GITHUB_TOKEN: undefined }, effect),
      );
    }),
  );

  // The saved mode is what the snapshot compares the running preview against, so a public app
  // prepared on Labs must keep saying so, also when the server restarts and selects it cold.
  it.effect("keeps a public app's Labs preview mode across a cold select", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ appId: "design" });
      fixture.auth.signedIn = false;
      fixture.local.branch = "custom/local/design";
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const prepared = yield* apps.prepare("design", "labs");
        expect(prepared.record).toMatchObject({ previewMode: "labs", localPreview: {} });
        expect((yield* fixture.stored).previewMode).toBe("labs");
        fixture.local.dirty = true;
        yield* apps.publish("design", "Tweak the design");
      }).pipe(Effect.provide(fixture.layer), (effect) =>
        withEnv({ GH_TOKEN: undefined, GITHUB_TOKEN: undefined }, effect),
      );
      fixture.running.clear();
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const selected = yield* apps.select("design", "custom");
        expect(fixture.starts.at(-1)?.mode).toBe("labs");
        expect(selected).toMatchObject({ mode: "custom", previewMode: "labs" });
        expect((yield* apps.status()).apps.design?.localPreview?.url).toBe(
          "http://127.0.0.1:4321/design",
        );
      }).pipe(Effect.provide(fixture.layer), (effect) =>
        withEnv({ GH_TOKEN: undefined, GITHUB_TOKEN: undefined }, effect),
      );
    }),
  );

  it.effect(
    "refuses missing public Clips, then keeps a local edit across restart once the template lands",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({ realGit: true, appId: "clips" });
        fixture.auth.signedIn = false;
        const { fs, join } = fixture;
        const remote = yield* makeLabs(fixture.base, fixture.root);
        yield* remote.write("README.md", "# agent-native\n");
        yield* remote.commit("Add a readme only");
        const clone = join(fixture.root, "agent-native");
        yield* remote.git(
          fixture.base,
          "clone",
          "--filter=blob:none",
          "--no-checkout",
          remote.url,
          clone,
        );
        yield* remote.git(clone, "config", "--local", "user.name", "Fixture User");
        yield* remote.git(clone, "config", "--local", "user.email", "fixture@example.com");
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          const error = yield* apps.fork("clips").pipe(Effect.flip);
          expect(error).toMatchObject({ operation: "fork", reason: "app_unavailable" });
          expect(yield* apps.status()).toEqual({ apps: {} });
          expect(yield* fs.exists(fixture.path)).toBe(false);
          expect(yield* remote.git(clone, "branch", "--list", "custom/local/clips")).toBe("");

          yield* remote.write("templates/clips/app.tsx", "export const app = 1;\n");
          yield* remote.commit("Add the clips template");
          const forked = yield* apps.fork("clips");
          expect(forked.branch).toBe("custom/local/clips");
          expect(yield* fs.exists(forked.appPath)).toBe(true);
          yield* fs.writeFileString(join(forked.appPath, "app.tsx"), "export const app = 2;");
          yield* apps.publish("clips", "Adjust the recorder");
        }).pipe(Effect.provide(fixture.layer), (effect) =>
          withEnv({ GH_TOKEN: undefined, GITHUB_TOKEN: undefined }, effect),
        );

        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          const selected = yield* apps.select("clips", "custom");
          expect(selected).toMatchObject({ source: "public", mode: "custom", localPreview: {} });
          expect(fixture.starts.at(-1)?.mode).toBe("local-server");
          expect(yield* fs.readFileString(join(fixture.path, "templates/clips/app.tsx"))).toBe(
            "export const app = 2;",
          );
        }).pipe(Effect.provide(fixture.layer), (effect) =>
          withEnv({ GH_TOKEN: undefined, GITHUB_TOKEN: undefined }, effect),
        );
      }),
  );

  // A Labs checkout made before an app went public gets templates/<id> from the pin, and
  // public-sync.py excludes the folder, so git sees nothing to commit there.
  it.effect(
    "refuses to publish, and backs up before a refresh, when the app folder is excluded",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup({ realGit: true });
        const { fs, join } = fixture;
        const { git, clone } = yield* cloneLabs(fixture.base, fixture.root);
        const excludes = join(fixture.base, "overlay-excludes");
        yield* fs.writeFileString(excludes, "/templates/tasks-2/\n");
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          yield* apps.fork("tasks-2");
          yield* git(clone, "config", "core.excludesFile", excludes);
          const edited = join(fixture.path, "templates", "tasks-2", "overlay-only.tsx");
          yield* fs.writeFileString(edited, "export const edited = true;\n");
          expect(yield* git(fixture.path, "status", "--porcelain")).toBe("");
          const head = yield* git(fixture.path, "rev-parse", "HEAD");
          const error = yield* apps.publish("tasks-2", "Edit the overlay").pipe(Effect.flip);
          expect(error).toMatchObject({ operation: "publish", reason: "ignored_changes" });
          expect(yield* git(fixture.path, "rev-parse", "HEAD")).toBe(head);
          expect(yield* fs.readFileString(edited)).toBe("export const edited = true;\n");

          // The stale-pin refresh is a faked python3 here; the edit must be kept aside first.
          yield* apps.prepare("tasks-2");
          const backups = join(fixture.root, "overlay-backups");
          const [backup] = yield* fs.readDirectory(backups);
          expect(yield* fs.readFileString(join(backups, backup!, "overlay-only.tsx"))).toBe(
            "export const edited = true;\n",
          );
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect.each(["mail-2", "calendar-2"])("requires Labs access for %s", (appId) =>
    Effect.gen(function* () {
      const fixture = yield* setup({ appId });
      fixture.auth.repoStatus = 404;
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const error = yield* apps.prepare(appId).pipe(Effect.flip);
        expect(error.reason).toBe("labs_access_denied");
        expect(fixture.calls.every((call) => call.command === "gh")).toBe(true);
        fixture.auth.repoStatus = 200;
        const prepared = yield* apps.prepare(appId);
        expect(prepared.record.source).toBe("labs");
        expect(fixture.starts.at(-1)?.mode).toBe("labs");
        expect(fixture.calls.find((call) => call.args[0] === "clone")?.args).toContain(
          "https://github.com/BuilderIO/agent-native-labs.git",
        );
      }).pipe(Effect.provide(fixture.layer));
    }),
  );
});

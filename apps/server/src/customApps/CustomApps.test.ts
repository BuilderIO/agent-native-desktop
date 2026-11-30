import * as LocalAppPreview from "./LocalAppPreview.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as CustomApps from "./CustomApps.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const branch = "custom/octocat/mail-2";
const sha = "a".repeat(40);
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
const setup = Effect.fn("CustomAppsTest.setup")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = yield* fs.makeTempDirectoryScoped({ prefix: "t3-custom-apps-" });
  const root = `${base}/custom-apps`;
  const path = `${root}/worktrees/mail-2`;
  const calls: ProcessRunner.ProcessRunInput[] = [];
  const remote = {
    exists: false,
    state: "pending",
    context: "agent-native/custom-app",
    sha,
    targetUrl: "https://custom.example/mail-2",
  };
  const auth = { signedIn: true };
  const install = {
    gate: undefined as Deferred.Deferred<void> | undefined,
    started: yield* Deferred.make<void>(),
    frozenStderr: "",
  };
  const local = {
    exists: false,
    branch,
    dirty: false,
    merging: false,
    mergeConflict: false,
    conflicts: [] as string[],
    logOutput: "",
    fail: "",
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
        stdout =
          args[1] === "user"
            ? "octocat\n"
            : encodeJson([
                {
                  sha: remote.sha,
                  statuses:
                    remote.state === "none"
                      ? []
                      : [
                          {
                            context: remote.context,
                            state: remote.state,
                            target_url: remote.targetUrl,
                            updated_at: updatedAt,
                          },
                        ],
                },
              ]);
      } else {
        switch (args[0]) {
          case "clone":
            yield* fs.makeDirectory(`${root}/agent-native-labs/.git`, { recursive: true });
            break;
          case "fetch":
            break;
          case "ls-remote":
            stdout = remote.exists ? `${remote.sha}\trefs/heads/${branch}\n` : "";
            break;
          case "show-ref":
            code = local.exists ? 0 : 1;
            break;
          case "worktree":
            if (args[1] === "add") {
              local.exists = true;
              yield* fs.makeDirectory(`${path}/templates/mail-2`, { recursive: true });
            } else yield* fs.remove(path, { recursive: true });
            break;
          case "branch":
            if (args[1] === "--show-current") stdout = local.branch;
            else local.exists = false;
            break;
          case "diff":
            stdout = local.conflicts.join("\0");
            break;
          case "status":
            stdout = local.dirty ? " M templates/mail-2/app.tsx\n" : "";
            break;
          case "rev-parse":
            if (args.includes("--git-path")) {
              stdout = `${root}/exclude`;
              break;
            }
            if (args.includes("MERGE_HEAD")) code = local.merging ? 0 : 1;
            else stdout = sha;
            break;
          case "add":
          case "sparse-checkout":
          case "checkout":
            break;
          case "commit":
            local.dirty = false;
            local.merging = false;
            break;
          case "merge":
            if (local.mergeConflict) {
              code = 1;
              local.merging = true;
              local.conflicts = ["templates/mail-2/app.tsx"];
            }
            break;
          case "push":
            remote.exists = !args.includes("--delete");
            break;
          case "log":
            stdout = local.logOutput;
            break;
          case "revert":
            if (local.mergeConflict) {
              code = 1;
              local.merging = true;
              local.conflicts = ["templates/mail-2/app.tsx"];
            }
            break;
          default:
            return yield* Effect.die(`Unexpected command: ${args.join(" ")}`);
        }
      }
      if (local.fail && args.includes(local.fail)) code = 128;
      return {
        stdout,
        stderr: stderr || (code ? "fixture command failure" : ""),
        code: ChildProcessSpawner.ExitCode(code),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      };
    }, Effect.orDie),
  });
  const urls = new Map<string, string>();
  const previewEvents = yield* Queue.unbounded<string>();
  const previews = Layer.succeed(LocalAppPreview.LocalAppPreview, {
    start: (appId) =>
      Effect.sync(() => {
        const url = `http://127.0.0.1:4321/${appId}`;
        urls.set(appId, url);
        return url;
      }),
    stop: (appId) =>
      Effect.sync(() => {
        urls.delete(appId);
      }),
    urls: () => urls,
    changes: Stream.fromQueue(previewEvents),
  });
  const layer = CustomApps.layer.pipe(
    Layer.provide(previews),
    Layer.provide(runner),
    Layer.provide(ServerConfig.layerTest(process.cwd(), base)),
  );
  return { layer, root, path, calls, remote, local, fs, urls, previewEvents, auth, install };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("custom apps", (it) => {
  it.effect(
    "prepares once, retains deployment during local editing, stops and does not restore stale previews",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          fixture.install.gate = yield* Deferred.make<void>();
          const preparing = yield* apps.prepare("mail-2").pipe(Effect.forkChild);
          yield* Deferred.await(fixture.install.started);
          expect((yield* apps.status("mail-2")).apps).toHaveProperty("mail-2");
          yield* Deferred.succeed(fixture.install.gate, undefined);
          const prepared = yield* Fiber.join(preparing);
          expect(prepared.record).toMatchObject({
            mode: "custom",
            localPreview: { url: "http://127.0.0.1:4321/mail-2" },
          });
          yield* apps.prepare("mail-2");
          expect(
            fixture.calls.filter(
              (call) => call.command === "pnpm" && call.args.includes("install"),
            ),
          ).toHaveLength(1);
          expect(fixture.calls.some((call) => call.args[0] === "push")).toBe(false);
          expect(
            JSON.parse(yield* fixture.fs.readFileString(`${fixture.root}/state.json`)).apps[
              "mail-2"
            ],
          ).not.toHaveProperty("localPreview");
          yield* apps.publish("mail-2", "Persist frontend edit");
          fixture.remote.state = "success";
          expect((yield* apps.status()).apps["mail-2"]).toMatchObject({
            mode: "custom",
            build: { state: "success" },
            localPreview: prepared.record.localPreview,
          });
          expect(yield* apps.stop("mail-2")).not.toHaveProperty("localPreview");
          yield* apps.prepare("mail-2");
          yield* apps.revert("mail-2");
          expect(fixture.urls.size).toBe(0);
          expect((yield* apps.status()).apps).toEqual({});
          yield* apps.prepare("mail-2");
          expect(
            fixture.calls.filter(
              (call) => call.command === "pnpm" && call.args.includes("install"),
            ),
          ).toHaveLength(2);
          yield* apps.revert("mail-2");
        }).pipe(Effect.provide(fixture.layer));
        expect(yield* fixture.fs.exists(`${fixture.root}/local-previews.json`)).toBe(false);
      }),
  );

  it.effect(
    "publishes edits, retains pending until the matching context succeeds, and streams the switch",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          expect(yield* apps.fork("mail-2")).toEqual({
            path: fixture.path,
            appPath: `${fixture.path}/templates/mail-2`,
            branch,
          });
          expect((yield* apps.status()).apps["mail-2"]?.mode).toBe("prod");
          fixture.local.dirty = true;
          expect((yield* apps.publish("mail-2", "Use a compact inbox")).build.state).toBe(
            "pending",
          );
          fixture.remote.state = "none";
          expect((yield* apps.status()).apps["mail-2"]?.build.state).toBe("pending");
          fixture.remote.state = "success";
          fixture.remote.context = "unrelated-check";
          expect((yield* apps.status()).apps["mail-2"]?.mode).toBe("prod");
          fixture.remote.context = "agent-native/custom-app";
          const queue = yield* apps.changes.pipe(Stream.toQueue({ capacity: "unbounded" }));
          yield* Queue.take(queue);
          yield* TestClock.adjust("30 seconds");
          const next = yield* Queue.take(queue);
          expect(next.apps["mail-2"]).toMatchObject({
            mode: "custom",
            build: { sha, state: "success", targetUrl: fixture.remote.targetUrl },
          });
          expect(next.apps["mail-2"]?.url).toBe(
            "https://c-bcbe3afd2759--agent-native-labs-workspace.netlify.app/mail-2",
          );
          expect(
            fixture.calls.some((call) => call.args.includes(`custom(mail-2): Use a compact inbox`)),
          ).toBe(true);
          fixture.remote.sha = "b".repeat(40);
          fixture.remote.state = "failure";
          expect((yield* apps.status()).apps["mail-2"]?.build).toMatchObject({
            sha: fixture.remote.sha,
            state: "failure",
          });
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "persists explicit prod selection across restart and rearms automatic selection on a later publish",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          yield* apps.fork("mail-2");
          yield* apps.publish("mail-2", "First change");
          yield* apps.select("mail-2", "prod");
        }).pipe(Effect.provide(fixture.layer));
        fixture.remote.state = "success";
        const deployedUrl =
          "https://c-bcbe3afd2759--agent-native-labs-workspace.netlify.app/mail-2";
        yield* fixture.fs.writeFileString(
          `${fixture.root}/state.json`,
          encodeJson({
            version: 1,
            apps: {
              "mail-2": {
                branch,
                url: deployedUrl,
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
          expect((yield* Queue.take(queue)).apps["mail-2"]?.mode).toBe("prod");
          const pending = yield* apps.publish("mail-2", "Second change");
          expect(pending.build.state).toBe("pending");
          expect(pending.deployedUrl).toBe(deployedUrl);
          expect((yield* apps.status()).apps["mail-2"]?.mode).toBe("custom");
          yield* apps.select("mail-2", "prod");
          expect((yield* apps.status()).apps["mail-2"]?.mode).toBe("prod");
          yield* apps.select("mail-2", "custom");
          expect((yield* apps.status()).apps["mail-2"]?.mode).toBe("custom");
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("returns resync conflicts without pushing and publishes a resolved merge", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        yield* apps.fork("mail-2");
        expect(fixture.calls.map((call) => call.args.join(" "))).toEqual(
          expect.arrayContaining([
            "fetch origin +refs/heads/main:refs/remotes/origin/main",
            expect.stringMatching(/^worktree add --no-checkout -b \S+ \S+ origin\/main$/),
          ]),
        );
        fixture.local.mergeConflict = true;
        expect(yield* apps.resync("mail-2")).toEqual({ conflicts: ["templates/mail-2/app.tsx"] });
        expect(
          fixture.calls.some((call) => call.args.join(" ") === "merge --no-edit origin/main"),
        ).toBe(true);
        expect((yield* apps.status()).apps["mail-2"]).toHaveProperty(
          "conflicts",
          fixture.local.conflicts,
        );
        expect(
          decodeJson(yield* fixture.fs.readFileString(`${fixture.root}/state.json`)),
        ).toMatchObject({
          apps: { "mail-2": { conflicts: fixture.local.conflicts } },
        });
        expect(yield* apps.resync("mail-2")).toEqual({ conflicts: fixture.local.conflicts });
        expect(fixture.calls.filter((call) => call.args[0] === "push")).toHaveLength(0);
        expect((yield* apps.publish("mail-2", "Resolve merge").pipe(Effect.flip)).reason).toBe(
          "conflicts",
        );
        fixture.local.conflicts = [];
        expect(yield* apps.publish("mail-2", "Resolve merge")).toMatchObject({
          build: { state: "pending" },
          conflicts: [],
        });
        expect((yield* apps.status()).apps["mail-2"]).toHaveProperty("conflicts", []);
        expect(fixture.local.merging).toBe(false);
        fixture.local.mergeConflict = false;
        expect(yield* apps.resync("mail-2")).toMatchObject({
          conflicts: [],
          record: { build: { state: "pending" } },
        });
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect(
    "reverts to prod and drops the record and worktree even when the remote branch is already absent",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        fixture.remote.exists = true;
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          yield* apps.fork("mail-2");
          expect(fixture.calls.some((call) => call.args.includes(`origin/${branch}`))).toBe(true);
          yield* apps.revert("mail-2");
          expect(fixture.remote.exists).toBe(false);
          expect(yield* fixture.fs.exists(fixture.path)).toBe(false);
          expect(yield* apps.status()).toEqual({ apps: {} });
          expect(
            decodeJson(yield* fixture.fs.readFileString(`${fixture.root}/state.json`)),
          ).toEqual({ version: 1, apps: {} });
          yield* apps.fork("mail-2");
          yield* apps.revert("mail-2");
          expect(yield* apps.status()).toEqual({ apps: {} });
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "rejects traversal, unsafe publishing, dirty resync and command failures without pretending a build started",
    () =>
      Effect.gen(function* () {
        const fixture = yield* setup();
        yield* Effect.gen(function* () {
          const apps = yield* CustomApps.CustomApps;
          expect((yield* apps.fork("../escape").pipe(Effect.flip)).reason).toBe("invalid_input");
          expect((yield* apps.select("constructor", "prod").pipe(Effect.flip)).reason).toBe(
            "not_forked",
          );
          expect(fixture.calls).toHaveLength(0);
          yield* apps.fork("mail-2");
          expect((yield* apps.select("mail-2", "custom").pipe(Effect.flip)).reason).toBe(
            "build_not_ready",
          );
          fixture.local.dirty = true;
          expect((yield* apps.resync("mail-2").pipe(Effect.flip)).reason).toBe("dirty");
          fixture.local.branch = "integrate";
          expect((yield* apps.publish("mail-2", "Change").pipe(Effect.flip)).reason).toBe(
            "wrong_branch",
          );
          fixture.local.branch = branch;
          fixture.local.fail = "push";
          expect((yield* apps.publish("mail-2", "Change").pipe(Effect.flip)).message).toBe(
            "Custom app push custom branch failed: fixture command failure",
          );
          expect((yield* apps.status()).apps["mail-2"]?.build.state).toBe("none");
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
          expect((yield* apps.prepare("mail-2").pipe(Effect.flip)).message).toBe(
            "Custom app install local frontend failed: ERR_PNPM_EAI_AGAIN  getaddrinfo registry.npmjs.org",
          );
          fixture.install.frozenStderr =
            "ERR_PNPM_OUTDATED_LOCKFILE  pnpm-lock.yaml is not up to date";
          yield* apps.prepare("mail-2");
          const commands = fixture.calls.map((call) => `${call.command} ${call.args.join(" ")}`);
          const fallback = commands.indexOf(
            "pnpm --filter mail-2... install --no-frozen-lockfile --ignore-scripts",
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
          host: "github.com",
          login: "octocat",
        });
        yield* apps.fork("mail-2");
        expect(fixture.calls[1]?.args.slice(0, 2)).toEqual(["auth", "status"]);
        expect(fixture.calls.find((call) => call.args.includes("user"))).toBeDefined();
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
        const error = yield* apps.fork("mail-2").pipe(Effect.flip);
        expect(error.reason).toBe("github_not_signed_in");
        expect(error.message).toContain("Sign in to GitHub to make your own version");
        expect(fixture.calls.every((call) => call.command === "gh")).toBe(true);
        expect(yield* apps.githubSignIn).toEqual({
          code: "ABCD-1234",
          url: "https://github.com/login/device",
        });
        expect((yield* apps.githubAuth).signedIn).toBe(true);
        expect((yield* apps.fork("mail-2")).branch).toBe(branch);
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
        expect((yield* apps.fork("mail-2")).branch).toBe(branch);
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
          { GH_TOKEN: "fixture-token", GH_HOST: "github.com", GH_CONFIG_DIR: "/tmp/fixture-gh" },
          effect,
        ),
      );
    }),
  );

  it.effect("publishes with a Mod trailer, lists curated mods, and reverts a mod commit", () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      yield* Effect.gen(function* () {
        const apps = yield* CustomApps.CustomApps;
        const listed = yield* apps.listMods("mail-2");
        expect(listed.mods.some((mod) => mod.id === "mail-triage-lanes")).toBe(true);

        yield* apps.fork("mail-2");
        fixture.local.dirty = true;
        fixture.local.logOutput = [
          sha,
          updatedAt,
          "custom(mail-2): Add 3-Lane Triage Board",
          "Mod: mail-triage-lanes@1.0.0\n",
        ].join("\u001f");
        const published = yield* apps.publish(
          "mail-2",
          "Add 3-Lane Triage Board",
          "mail-triage-lanes@1.0.0",
        );
        const commitCall = fixture.calls.find(
          (call) => call.command === "git" && call.args[0] === "commit",
        );
        expect(commitCall?.args[2]).toBe(
          "custom(mail-2): Add 3-Lane Triage Board\n\nMod: mail-triage-lanes@1.0.0",
        );
        expect(published.installedMods).toEqual([
          {
            id: "mail-triage-lanes@1.0.0",
            commitSha: sha,
            subject: "custom(mail-2): Add 3-Lane Triage Board",
            appliedAt: updatedAt,
          },
        ]);

        fixture.local.logOutput = "";
        const reverted = yield* apps.revertMod("mail-2", sha);
        expect(reverted.conflicts).toEqual([]);
        expect(reverted.record?.installedMods).toBeUndefined();
      }).pipe(Effect.provide(fixture.layer));
    }),
  );
});

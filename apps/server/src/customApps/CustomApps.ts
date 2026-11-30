import * as LocalAppPreview from "./LocalAppPreview.ts";
import { localPreviewRunner } from "./localPreviewRunner.ts";
import {
  BUNDLED_CURATED_MODS,
  buildCustomCommitMessage,
  parseInstalledModsFromGitLog,
} from "./modTrailers.ts";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Path from "effect/Path";
import {
  CustomAppError,
  CustomAppId,
  CustomAppPublishInput,
  CustomAppRecord,
  CustomAppRevertModInput,
  type CuratedModRecipe,
  type CustomAppForkResult,
  type CustomAppGithubAuth,
  type CustomAppGithubSignIn,
  type CustomAppModsListResult,
  type CustomAppPrepareResult,
  type CustomAppResyncResult,
  type CustomAppRevertModResult,
  type CustomAppStatusResult,
  type InstalledMod,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Option from "effect/Option";
import * as Struct from "effect/Struct";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";

const StoredRecord = Schema.Struct({
  ...CustomAppRecord.mapFields(Struct.omit(["localPreview", "installedMods"])).fields,
  autoSelect: Schema.optionalKey(Schema.Boolean),
});
const State = Schema.Struct({
  version: Schema.Literal(1),
  apps: Schema.Record(CustomAppId, StoredRecord),
});
type State = typeof State.Type;
const StatusPages = Schema.Array(
  Schema.Struct({
    sha: Schema.String,
    statuses: Schema.Array(
      Schema.Struct({
        context: Schema.String,
        state: Schema.Literals(["pending", "success", "failure", "error"]),
        target_url: Schema.NullOr(Schema.String),
        updated_at: Schema.String,
      }),
    ),
  }),
);
const encodePreviewRegistry = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);
const decodeState = Schema.decodeEffect(Schema.fromJsonString(State));
const encodeState = Schema.encodeEffect(Schema.fromJsonString(State));
const decodeAppId = Schema.decodeEffect(CustomAppId);
const decodePublish = Schema.decodeEffect(CustomAppPublishInput);
const decodeRevertMod = Schema.decodeEffect(CustomAppRevertModInput);
const decodeStatuses = Schema.decodeEffect(Schema.fromJsonString(StatusPages));
const CuratedModDiskManifest = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  tagline: Schema.String,
  app: CustomAppId,
  author: Schema.Struct({
    name: Schema.String,
    github: Schema.String,
  }),
  version: Schema.String,
  previewKind: Schema.optionalKey(Schema.String),
});
const decodeCuratedModManifest = Schema.decodeEffect(Schema.fromJsonString(CuratedModDiskManifest));
const repository = "https://github.com/BuilderIO/agent-native-labs.git";
const api = "repos/BuilderIO/agent-native-labs";
const PROD_BRANCH = "main";
const deviceCode = /one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/;
const tokenVariables = ["GH_TOKEN", "GITHUB_TOKEN"] as const;

export class CustomApps extends Context.Service<
  CustomApps,
  {
    readonly status: (appId?: string) => Effect.Effect<CustomAppStatusResult, CustomAppError>;
    readonly prepare: (appId: string) => Effect.Effect<CustomAppPrepareResult, CustomAppError>;
    readonly stop: (appId: string) => Effect.Effect<CustomAppRecord, CustomAppError>;
    readonly fork: (appId: string) => Effect.Effect<CustomAppForkResult, CustomAppError>;
    readonly githubAuth: Effect.Effect<CustomAppGithubAuth, CustomAppError>;
    readonly githubSignIn: Effect.Effect<CustomAppGithubSignIn, CustomAppError>;
    readonly publish: (
      appId: string,
      summary: string,
      modTrailer?: string,
    ) => Effect.Effect<CustomAppRecord, CustomAppError>;
    readonly listMods: (appId?: string) => Effect.Effect<CustomAppModsListResult, CustomAppError>;
    readonly revertMod: (
      appId: string,
      commitSha: string,
    ) => Effect.Effect<CustomAppRevertModResult, CustomAppError>;
    readonly select: (
      appId: string,
      mode: "custom" | "prod",
    ) => Effect.Effect<CustomAppRecord, CustomAppError>;
    readonly resync: (appId: string) => Effect.Effect<CustomAppResyncResult, CustomAppError>;
    readonly revert: (appId: string) => Effect.Effect<{ readonly appId: string }, CustomAppError>;
    readonly changes: Stream.Stream<CustomAppStatusResult, CustomAppError>;
  }
>()("t3/customApps/CustomApps") {}

const make = Effect.gen(function* () {
  const previews = yield* LocalAppPreview.LocalAppPreview;
  const config = yield* ServerConfig.ServerConfig;
  const { join } = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const fs = yield* FileSystem.FileSystem;
  const runner = yield* ProcessRunner.ProcessRunner;
  const scope = yield* Effect.scope;
  const root = join(config.baseDir, "custom-apps");
  const clone = join(root, "agent-native-labs");
  const statePath = join(root, "state.json");
  const worktree = (appId: string) => join(root, "worktrees", appId);
  const lock = yield* Semaphore.make(1);
  const snapshots = yield* SubscriptionRef.make<CustomAppStatusResult>({ apps: {} });
  let state: State = { version: 1, apps: {} };
  let loaded = false;
  let encodedState = "";
  const installedModsByApp = new Map<string, readonly InstalledMod[]>();
  const recordFor = (appId: string) =>
    Object.hasOwn(state.apps, appId) ? state.apps[appId] : undefined;
  const snapshot = (value: State): CustomAppStatusResult => ({
    apps: Object.fromEntries(
      Object.entries(value.apps).map(([id, { autoSelect: _, ...record }]) => {
        const installedMods = installedModsByApp.get(id);
        return [
          id,
          {
            ...record,
            ...(previews.urls().get(id) ? { localPreview: { url: previews.urls().get(id)! } } : {}),
            ...(installedMods && installedMods.length > 0 ? { installedMods } : {}),
          },
        ];
      }),
    ),
  });
  const io = <A, E>(operation: string, effect: Effect.Effect<A, E>) =>
    effect.pipe(Effect.mapError((cause) => new CustomAppError({ operation, reason: "io", cause })));
  const load = Effect.fn("CustomApps.load")(function* () {
    if (loaded) return;
    if (yield* io("read", fs.exists(statePath))) {
      state = yield* io("read", fs.readFileString(statePath).pipe(Effect.flatMap(decodeState)));
      encodedState = yield* io("encode", encodeState(state));
      yield* SubscriptionRef.set(snapshots, snapshot(state));
    }
    loaded = true;
  });
  const emit = Effect.fn("CustomApps.emit")(function* () {
    yield* io("write preview registry", fs.makeDirectory(root, { recursive: true }));
    yield* io(
      "write preview registry",
      fs.writeFileString(
        join(root, "local-previews.json.tmp"),
        yield* encodePreviewRegistry(Object.fromEntries(previews.urls())).pipe(Effect.orDie),
      ),
    );
    yield* io(
      "write preview registry",
      fs.rename(join(root, "local-previews.json.tmp"), join(root, "local-previews.json")),
    );
    yield* SubscriptionRef.set(snapshots, snapshot(state));
  });
  const save = Effect.fn("CustomApps.save")(function* (apps: State["apps"]) {
    const next: State = { version: 1, apps };
    const encoded = yield* io("encode", encodeState(next));
    if (encoded === encodedState) return;
    yield* io("write", fs.makeDirectory(root, { recursive: true }));
    yield* io("write", fs.writeFileString(`${statePath}.tmp`, encoded));
    yield* io("write", fs.rename(`${statePath}.tmp`, statePath));
    state = next;
    encodedState = encoded;
    yield* emit();
  }, Effect.uninterruptible);
  const validate = Effect.fn("CustomApps.validate")(function* (appId: string) {
    yield* decodeAppId(appId).pipe(
      Effect.mapError(
        (cause) => new CustomAppError({ operation: "validate", reason: "invalid_input", cause }),
      ),
    );
  });
  const requireRecord = Effect.fn("CustomApps.requireRecord")(function* (appId: string) {
    yield* validate(appId);
    yield* load();
    const record = recordFor(appId);
    if (!record) return yield* new CustomAppError({ operation: "lookup", reason: "not_forked" });
    return record;
  });
  const githubHost = () => process.env.GH_HOST?.trim() || "github.com";
  // GH_TOKEN, GH_HOST and GH_CONFIG_DIR pass through from the server environment so a
  // proof profile or test account can use its own identity. git has no gh credential
  // helper unless the user ran `gh auth setup-git`, so wire it in for github.com.
  const commandEnv = (command: "git" | "gh" | "python3" | "pnpm"): NodeJS.ProcessEnv => {
    const index = Number(process.env.GIT_CONFIG_COUNT) || 0;
    return {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GH_PROMPT_DISABLED: "1",
      GIT_MERGE_AUTOEDIT: "no",
      ...(command === "git"
        ? {
            GIT_CONFIG_COUNT: String(index + 1),
            [`GIT_CONFIG_KEY_${index}`]: "credential.https://github.com.helper",
            [`GIT_CONFIG_VALUE_${index}`]: "!gh auth git-credential",
          }
        : {}),
    };
  };
  const commandError = (operation: string, result: ProcessRunner.ProcessRunOutput) => {
    const detail = (
      result.timedOut ? "timed out after 10 minutes" : `${result.stderr}\n${result.stdout}`
    )
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .slice(-3)
      .join(" / ")
      .slice(-400);
    return new CustomAppError({
      operation,
      reason: "command",
      cause: result,
      ...(detail ? { detail } : {}),
    });
  };
  const run = Effect.fn("CustomApps.run")(function* (
    command: "git" | "gh" | "python3" | "pnpm",
    args: ReadonlyArray<string>,
    cwd: string,
    operation: string,
    allowedCodes: ReadonlyArray<number> = [0],
  ) {
    const result = yield* runner
      .run({
        command,
        args,
        cwd,
        timeout: "10 minutes",
        env: commandEnv(command),
      })
      .pipe(
        Effect.mapError((cause) => new CustomAppError({ operation, reason: "command", cause })),
      );
    if (result.code === null || !allowedCodes.includes(result.code)) {
      return yield* commandError(operation, result);
    }
    return result;
  });
  const git = (
    args: ReadonlyArray<string>,
    cwd: string,
    operation: string,
    allowedCodes?: ReadonlyArray<number>,
  ) => run("git", args, cwd, operation, allowedCodes);
  const remoteHead = Effect.fn("CustomApps.remoteHead")(function* (branch: string) {
    const result = yield* git(
      ["ls-remote", "--heads", "origin", `refs/heads/${branch}`],
      clone,
      "read remote branch",
    );
    return result.stdout.trim().split(/\s+/)[0] ?? "";
  });
  const timestamp = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const refreshInstalledMods = Effect.fn("CustomApps.refreshInstalledMods")(function* (
    appId: string,
  ) {
    const path = worktree(appId);
    const exists = yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      installedModsByApp.delete(appId);
      return;
    }
    const result = yield* git(
      ["log", "--format=%H%x1f%aI%x1f%s%x1f%b%x1e", `origin/${PROD_BRANCH}..HEAD`],
      path,
      "read installed mods",
      [0, 128],
    ).pipe(Effect.orElseSucceed(() => ({ code: 128, stdout: "", stderr: "", timedOut: false })));
    if (result.code === 0) {
      installedModsByApp.set(appId, parseInstalledModsFromGitLog(result.stdout));
    }
  });
  const refreshUnlocked = Effect.fnUntraced(function* (
    appId: string | undefined,
    pendingOnly: boolean,
  ) {
    if (appId !== undefined) yield* validate(appId);
    yield* load();
    const apps = { ...state.apps };
    for (const [id, record] of Object.entries(apps)) {
      if (appId !== undefined && id !== appId) continue;
      if (!pendingOnly) {
        yield* refreshInstalledMods(id);
      }
      if (pendingOnly && record.build.state !== "pending") continue;
      // A fresh fork has no remote branch or deployment to query yet.
      if (!record.build.sha) continue;
      const response = yield* run(
        "gh",
        [
          "api",
          `${api}/commits/${encodeURIComponent(record.branch)}/status?per_page=100`,
          "--paginate",
          "--slurp",
        ],
        root,
        "read build status",
      );
      const pages = yield* decodeStatuses(response.stdout).pipe(
        Effect.mapError(
          (cause) =>
            new CustomAppError({ operation: "decode build status", reason: "command", cause }),
        ),
      );
      const head = pages[0];
      if (!head)
        return yield* new CustomAppError({ operation: "read build status", reason: "command" });
      const build = pages
        .flatMap((page) => page.statuses)
        .find((item) => item.context === "agent-native/custom-app");
      const buildState =
        build?.state === "error"
          ? "failure"
          : (build?.state ??
            (head.sha === record.build.sha && record.build.state === "pending"
              ? "pending"
              : "none"));
      apps[id] = {
        ...record,
        ...(buildState === "success" ? { deployedUrl: record.url } : {}),
        mode: buildState === "success" && record.autoSelect === true ? "custom" : record.mode,
        build: {
          sha: head.sha,
          state: buildState,
          ...(build?.target_url ? { targetUrl: build.target_url } : {}),
          updatedAt:
            build?.updated_at ??
            (head.sha === record.build.sha ? record.build.updatedAt : yield* timestamp),
        },
      };
    }
    yield* save(apps);
    return current(appId);
  });
  const current = (appId: string | undefined): CustomAppStatusResult =>
    appId === undefined
      ? snapshot(state)
      : { apps: recordFor(appId) ? { [appId]: snapshot(state).apps[appId]! } : {} };
  const refresh = Effect.fn("CustomApps.status")(refreshUnlocked, lock.withPermit);
  // A prepare can hold the lock for minutes (cold install); status answers from memory meanwhile.
  const status = Effect.fn("CustomApps.list")(function* (appId: string | undefined) {
    if (appId !== undefined) yield* validate(appId);
    const fresh = yield* refreshUnlocked(appId, false).pipe(lock.withPermitsIfAvailable(1));
    return Option.getOrElse(fresh, () => current(appId));
  });
  const githubAuth = Effect.fn("CustomApps.githubAuth")(function* () {
    const host = githubHost();
    const status = yield* run(
      "gh",
      ["auth", "status", "--hostname", host],
      root,
      "check GitHub sign-in",
      [0, 1],
    );
    const login = /account (\S+)/.exec(`${status.stdout}\n${status.stderr}`)?.[1];
    return {
      signedIn: status.code === 0,
      host,
      ...(status.code === 0 && login ? { login } : {}),
    } satisfies CustomAppGithubAuth;
  });
  let pendingSignIn: Deferred.Deferred<CustomAppGithubSignIn, CustomAppError> | undefined;
  const githubSignIn = Effect.fn("CustomApps.githubSignIn")(function* () {
    const operation = "sign in to GitHub";
    if (pendingSignIn) return yield* Deferred.await(pendingSignIn);
    // A token in the environment overrides any stored login, so signing in could not fix it.
    if (tokenVariables.some((name) => process.env[name])) {
      return yield* new CustomAppError({ operation, reason: "command" });
    }
    const host = githubHost();
    const found = Deferred.makeUnsafe<CustomAppGithubSignIn, CustomAppError>();
    pendingSignIn = found;
    const decoder = new TextDecoder();
    let output = "";
    yield* runner
      .run({
        command: "gh",
        args: ["auth", "login", "--web", "--hostname", host, "--git-protocol", "https"],
        cwd: root,
        timeout: "15 minutes",
        env: commandEnv("gh"),
        onStderrChunk: (chunk) => {
          output += decoder.decode(chunk, { stream: true });
          const code = deviceCode.exec(output)?.[1];
          if (code) {
            Deferred.doneUnsafe(
              found,
              Effect.succeed({ code, url: `https://${host}/login/device` }),
            );
          }
        },
      })
      .pipe(
        Effect.mapError((cause) => new CustomAppError({ operation, reason: "command", cause })),
        Effect.flatMap((result) =>
          result.code === 0
            ? Effect.void
            : Effect.fail(new CustomAppError({ operation, reason: "command", cause: result })),
        ),
        Effect.catch((error) => Effect.sync(() => Deferred.doneUnsafe(found, Effect.fail(error)))),
        Effect.ensuring(
          Effect.sync(() => {
            if (pendingSignIn === found) pendingSignIn = undefined;
          }),
        ),
        Effect.forkIn(scope),
      );
    const code = yield* Deferred.await(found).pipe(Effect.timeoutOption("30 seconds"));
    if (Option.isNone(code)) return yield* new CustomAppError({ operation, reason: "command" });
    return code.value;
  });
  const forkUnlocked = Effect.fn("CustomApps.fork")(function* (appId: string) {
    yield* validate(appId);
    if (!(yield* githubAuth()).signedIn) {
      return yield* new CustomAppError({ operation: "fork", reason: "github_not_signed_in" });
    }
    yield* load();
    yield* io("create directory", fs.makeDirectory(join(root, "worktrees"), { recursive: true }));
    if (!(yield* io("read", fs.exists(join(clone, ".git"))))) {
      yield* git(
        ["clone", "--filter=blob:none", "--no-checkout", repository, clone],
        root,
        "clone repository",
      );
    }
    yield* git(
      ["fetch", "origin", `+refs/heads/${PROD_BRANCH}:refs/remotes/origin/${PROD_BRANCH}`],
      clone,
      "fetch prod",
    );
    const existing = recordFor(appId);
    let branch = existing?.branch;
    if (!branch) {
      const login = (yield* run(
        "gh",
        ["api", "user", "-q", ".login"],
        root,
        "read GitHub login",
      )).stdout.trim();
      if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(login))
        return yield* new CustomAppError({ operation: "read GitHub login", reason: "command" });
      branch = `custom/${login}/${appId}`;
    }
    const path = worktree(appId);
    const sha = yield* remoteHead(branch);
    if (!(yield* io("read", fs.exists(path)))) {
      const local = yield* git(
        ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
        clone,
        "find local branch",
        [0, 1],
      );
      if (sha)
        yield* git(
          ["fetch", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
          clone,
          "fetch custom branch",
        );
      yield* git(
        local.code === 0
          ? ["worktree", "add", "--no-checkout", path, branch]
          : [
              "worktree",
              "add",
              "--no-checkout",
              "-b",
              branch,
              path,
              sha ? `origin/${branch}` : `origin/${PROD_BRANCH}`,
            ],
        clone,
        "create worktree",
      );
      // The full tree is ~50k files; the agent only edits this app, so check out just it.
      yield* git(
        ["sparse-checkout", "set", "--cone", `templates/${appId}`],
        path,
        "limit checkout",
      );
      yield* git(["checkout", branch], path, "check out app");
    }
    if (!existing) {
      const hash = (yield* digest.digest(Digest.sha256, new TextEncoder().encode(branch)).pipe(
        Effect.map(Hex.encode),
        Effect.mapError(
          (cause) => new CustomAppError({ operation: "hash branch", reason: "io", cause }),
        ),
      )).slice(0, 12);
      yield* save({
        ...state.apps,
        [appId]: {
          branch,
          url: `https://c-${hash}--agent-native-labs-workspace.netlify.app/${appId}`,
          mode: "prod",
          autoSelect: true,
          build: { sha, state: sha ? "pending" : "none", updatedAt: yield* timestamp },
        },
      });
    }
    return { path, appPath: join(path, "templates", appId), branch };
  });
  const fork = Effect.fn("CustomApps.forkLocked")(forkUnlocked, lock.withPermit);
  const checkBranch = Effect.fn("CustomApps.checkBranch")(function* (
    appId: string,
    branch: string,
  ) {
    const result = yield* git(
      ["branch", "--show-current"],
      worktree(appId),
      "read worktree branch",
    );
    if (result.stdout.trim() !== branch)
      return yield* new CustomAppError({ operation: "publish", reason: "wrong_branch" });
  });
  const conflicts = Effect.fn("CustomApps.conflicts")(function* (appId: string) {
    const result = yield* git(
      ["diff", "--name-only", "--diff-filter=U", "-z"],
      worktree(appId),
      "read merge conflicts",
    );
    return result.stdout.split("\0").filter(Boolean);
  });
  const push = Effect.fn("CustomApps.push")(function* (
    appId: string,
    record: typeof StoredRecord.Type,
  ) {
    const sha = (yield* git(["rev-parse", "HEAD"], worktree(appId), "read commit")).stdout.trim();
    yield* git(["push", "origin", record.branch], worktree(appId), "push custom branch");
    const next = {
      ...record,
      ...(record.build.state === "success" ? { deployedUrl: record.url } : {}),
      autoSelect: true,
      conflicts: [],
      build: { sha, state: "pending" as const, updatedAt: yield* timestamp },
    };
    yield* save({ ...state.apps, [appId]: next });
    return snapshot(state).apps[appId]!;
  });
  const publish = Effect.fn("CustomApps.publish")(function* (
    appId: string,
    summary: string,
    modTrailer?: string,
  ) {
    yield* decodePublish({
      appId,
      summary,
      ...(modTrailer !== undefined ? { modTrailer } : {}),
    }).pipe(
      Effect.mapError(
        (cause) => new CustomAppError({ operation: "publish", reason: "invalid_input", cause }),
      ),
    );
    const record = yield* requireRecord(appId);
    yield* checkBranch(appId, record.branch);
    if ((yield* conflicts(appId)).length)
      return yield* new CustomAppError({ operation: "publish", reason: "conflicts" });
    const path = worktree(appId);
    const dirty = (yield* git(
      ["status", "--porcelain"],
      path,
      "read worktree status",
    )).stdout.trim();
    const merging = yield* git(
      ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"],
      path,
      "read merge state",
      [0, 1],
    );
    if (dirty || merging.code === 0) {
      yield* git(["add", "--all"], path, "stage changes");
      yield* git(
        ["commit", "-m", buildCustomCommitMessage(appId, summary, modTrailer)],
        path,
        "commit changes",
      );
    }
    if ((yield* git(["status", "--porcelain"], path, "verify clean worktree")).stdout.trim())
      return yield* new CustomAppError({ operation: "publish", reason: "dirty" });
    yield* refreshInstalledMods(appId);
    return yield* push(appId, record);
  }, lock.withPermit);
  const listMods = Effect.fn("CustomApps.listMods")(function* (appId: string | undefined) {
    if (appId !== undefined) yield* validate(appId);
    const byId = new Map<string, CuratedModRecipe>(
      BUNDLED_CURATED_MODS.map((recipe) => [recipe.id, recipe]),
    );
    const modsDir = join(clone, "mods");
    const hasDir = yield* fs.exists(modsDir).pipe(Effect.orElseSucceed(() => false));
    if (hasDir) {
      const entries = yield* fs
        .readDirectory(modsDir)
        .pipe(Effect.orElseSucceed(() => [] as readonly string[]));
      for (const entry of entries) {
        const manifestPath = join(modsDir, entry, "mod.json");
        const recipePath = join(modsDir, entry, "MOD.md");
        const hasManifest = yield* fs.exists(manifestPath).pipe(Effect.orElseSucceed(() => false));
        const hasRecipe = yield* fs.exists(recipePath).pipe(Effect.orElseSucceed(() => false));
        if (!hasManifest || !hasRecipe) continue;
        const rawManifest = yield* fs
          .readFileString(manifestPath)
          .pipe(Effect.orElseSucceed(() => ""));
        const modMd = yield* fs.readFileString(recipePath).pipe(Effect.orElseSucceed(() => ""));
        const parsed = yield* decodeCuratedModManifest(rawManifest).pipe(
          Effect.orElseSucceed(() => null),
        );
        if (!parsed || !modMd.trim()) continue;
        byId.set(parsed.id, {
          id: parsed.id,
          name: parsed.name,
          tagline: parsed.tagline,
          app: parsed.app,
          authorName: parsed.author.name,
          authorGithub: parsed.author.github,
          version: parsed.version,
          previewKind: parsed.previewKind ?? parsed.id,
          modMd,
        });
      }
    }
    const all = [...byId.values()];
    return {
      mods: appId === undefined ? all : all.filter((recipe) => recipe.app === appId),
    };
  });
  const revertMod = Effect.fn("CustomApps.revertMod")(function* (appId: string, commitSha: string) {
    yield* decodeRevertMod({ appId, commitSha }).pipe(
      Effect.mapError(
        (cause) => new CustomAppError({ operation: "revert mod", reason: "invalid_input", cause }),
      ),
    );
    const record = yield* requireRecord(appId);
    yield* checkBranch(appId, record.branch);
    const path = worktree(appId);
    const unresolved = yield* conflicts(appId);
    if (unresolved.length) {
      yield* save({ ...state.apps, [appId]: { ...record, conflicts: unresolved } });
      return { conflicts: unresolved };
    }
    if ((yield* git(["status", "--porcelain"], path, "read worktree status")).stdout.trim())
      return yield* new CustomAppError({ operation: "revert mod", reason: "dirty" });
    const reverted = yield* git(
      ["revert", "--no-edit", commitSha],
      path,
      "revert mod commit",
      [0, 1],
    );
    if (reverted.code !== 0) {
      const paths = yield* conflicts(appId);
      if (paths.length) {
        yield* save({ ...state.apps, [appId]: { ...record, conflicts: paths } });
        return { conflicts: paths };
      }
      return yield* new CustomAppError({
        operation: "revert mod",
        reason: "command",
        cause: reverted,
      });
    }
    yield* refreshInstalledMods(appId);
    return { conflicts: [], record: yield* push(appId, record) };
  }, lock.withPermit);
  const select = Effect.fn("CustomApps.select")(function* (appId: string, mode: "custom" | "prod") {
    const record = yield* requireRecord(appId);
    if (
      mode === "custom" &&
      record.build.state !== "success" &&
      !record.deployedUrl &&
      !previews.urls().has(appId)
    )
      return yield* new CustomAppError({ operation: "select", reason: "build_not_ready" });
    yield* save({ ...state.apps, [appId]: { ...record, mode, autoSelect: mode === "custom" } });
    return snapshot(state).apps[appId]!;
  }, lock.withPermit);
  const resync = Effect.fn("CustomApps.resync")(function* (appId: string) {
    const record = yield* requireRecord(appId);
    yield* checkBranch(appId, record.branch);
    const path = worktree(appId);
    const unresolved = yield* conflicts(appId);
    if (unresolved.length) {
      yield* save({ ...state.apps, [appId]: { ...record, conflicts: unresolved } });
      return { conflicts: unresolved };
    }
    if ((yield* git(["status", "--porcelain"], path, "read worktree status")).stdout.trim())
      return yield* new CustomAppError({ operation: "resync", reason: "dirty" });
    yield* git(
      ["fetch", "origin", `+refs/heads/${PROD_BRANCH}:refs/remotes/origin/${PROD_BRANCH}`],
      clone,
      "fetch prod",
    );
    const merged = yield* git(
      ["merge", "--no-edit", `origin/${PROD_BRANCH}`],
      path,
      "merge prod",
      [0, 1],
    );
    if (merged.code !== 0) {
      const paths = yield* conflicts(appId);
      if (paths.length) {
        yield* save({ ...state.apps, [appId]: { ...record, conflicts: paths } });
        return { conflicts: paths };
      }
      return yield* new CustomAppError({
        operation: "merge prod",
        reason: "command",
        cause: merged,
      });
    }
    return { conflicts: [], record: yield* push(appId, record) };
  }, lock.withPermit);
  const revert = Effect.fn("CustomApps.revert")(function* (appId: string) {
    yield* validate(appId);
    yield* load();
    const record = recordFor(appId);
    yield* previews.stop(appId);
    yield* io(
      "remove dependency marker",
      fs.remove(join(root, `${appId}.dependencies`), { force: true }),
    );
    yield* emit();
    if (!record) return { appId };
    yield* save({ ...state.apps, [appId]: { ...record, mode: "prod", autoSelect: false } });
    if (yield* remoteHead(record.branch)) {
      yield* git(["push", "origin", "--delete", record.branch], clone, "delete custom branch");
    }
    if (yield* io("read", fs.exists(worktree(appId)))) {
      yield* git(["worktree", "remove", "--force", worktree(appId)], clone, "remove worktree");
    }
    const local = yield* git(
      ["show-ref", "--verify", "--quiet", `refs/heads/${record.branch}`],
      clone,
      "find local branch",
      [0, 1],
    );
    if (local.code === 0) yield* git(["branch", "-D", record.branch], clone, "delete local branch");
    const apps = { ...state.apps };
    delete apps[appId];
    installedModsByApp.delete(appId);
    yield* save(apps);
    return { appId };
  }, lock.withPermit);
  const prepare = Effect.fn("CustomApps.prepare")(function* (appId: string) {
    const result = yield* forkUnlocked(appId);
    if (!previews.urls().has(appId)) {
      const pinPath = join(result.path, "PUBLIC_PIN");
      const pin = (yield* io("read public pin", fs.exists(pinPath)))
        ? (yield* io("read public pin", fs.readFileString(pinPath))).trim()
        : "";
      const overlayPath = join(result.path, ".public-state");
      const overlay = (yield* io("read public overlay", fs.exists(overlayPath)))
        ? yield* io("read public overlay", fs.readFileString(overlayPath))
        : "";
      if (!pin || !overlay.startsWith(`pin\n${pin}\n`)) {
        yield* git(
          ["sparse-checkout", "add", "scripts", "packages", ".agent-native"],
          result.path,
          "prepare framework checkout",
        );
        yield* run(
          "python3",
          ["scripts/public-sync.py", "--release"],
          result.path,
          "prepare pinned framework",
        );
      }
      const metadata = yield* Effect.forEach(
        ["PUBLIC_PIN", `templates/${appId}/package.json`, "pnpm-lock.yaml"],
        (relative) =>
          io(
            "read dependency metadata",
            fs
              .exists(join(result.path, relative))
              .pipe(
                Effect.flatMap((exists) =>
                  exists ? fs.readFileString(join(result.path, relative)) : Effect.succeed(""),
                ),
              ),
          ),
      );
      const stamp = yield* digest
        .digest(Digest.sha256, new TextEncoder().encode(metadata.join("\n")))
        .pipe(
          Effect.map(Hex.encode),
          Effect.mapError(
            (cause) =>
              new CustomAppError({ operation: "read dependency metadata", reason: "io", cause }),
          ),
        );
      const marker = join(root, `${appId}.dependencies`);
      const previous = (yield* io("read dependency marker", fs.exists(marker)))
        ? yield* io("read dependency marker", fs.readFileString(marker))
        : "";
      if (previous !== stamp) {
        const install = (frozen: string) =>
          run(
            "pnpm",
            ["--filter", `${appId}...`, "install", frozen, "--ignore-scripts"],
            result.path,
            "install local frontend",
            frozen === "--frozen-lockfile" ? [0, 1] : [0],
          );
        const frozen = yield* install("--frozen-lockfile");
        // Labs' lockfile can lag a template's package.json; preview anyway, but never publish that drift.
        if (frozen.code !== 0) {
          if (!`${frozen.stdout}${frozen.stderr}`.includes("ERR_PNPM_OUTDATED_LOCKFILE"))
            return yield* commandError("install local frontend", frozen);
          yield* install("--no-frozen-lockfile");
          yield* git(["checkout", "--", "pnpm-lock.yaml"], result.path, "restore lockfile");
        }
        yield* run(
          "pnpm",
          ["--filter", `${appId}^...`, "--if-present", "run", "build"],
          result.path,
          "build frontend dependencies",
        );
        yield* io("write dependency marker", fs.writeFileString(marker, stamp));
      }
      const runnerPath = join(root, "local-preview.mjs");
      yield* io("write preview runner", fs.writeFileString(runnerPath, localPreviewRunner));
      const exclude = (yield* git(
        ["rev-parse", "--git-path", "info/exclude"],
        result.path,
        "find local excludes",
      )).stdout.trim();
      yield* io(
        "exclude preview config",
        fs.writeFileString(exclude, "\n.agent-native-local.vite.mjs\n", { flag: "a" }),
      );
      yield* previews.start(appId, result.appPath, runnerPath);
    }
    const record = yield* requireRecord(appId);
    yield* refreshInstalledMods(appId);
    yield* save({ ...state.apps, [appId]: { ...record, mode: "custom" } });
    yield* emit();
    return { ...result, record: snapshot(state).apps[appId]! };
  }, lock.withPermit);
  const stop = Effect.fn("CustomApps.stop")(function* (appId: string) {
    yield* requireRecord(appId);
    yield* previews.stop(appId);
    yield* emit();
    return snapshot(state).apps[appId]!;
  }, lock.withPermit);
  yield* emit();
  yield* previews.changes.pipe(
    Stream.runForEach(() => emit().pipe(lock.withPermit)),
    Effect.forkIn(scope),
  );
  yield* Effect.addFinalizer(() =>
    io(
      "remove preview registry",
      fs.remove(join(root, "local-previews.json"), { force: true }),
    ).pipe(Effect.orDie),
  );
  yield* Effect.forever(
    Effect.sleep("30 seconds").pipe(
      Effect.andThen(refresh(undefined, true)),
      Effect.catch((error) => Effect.logWarning(error.message)),
    ),
  ).pipe(Effect.forkIn(scope));
  return CustomApps.of({
    status,
    fork,
    githubAuth: githubAuth(),
    githubSignIn: githubSignIn(),
    prepare,
    stop,
    publish,
    listMods,
    revertMod,
    select,
    resync,
    revert,
    changes: Stream.unwrap(
      load().pipe(lock.withPermit, Effect.as(SubscriptionRef.changes(snapshots))),
    ),
  });
});

export const layer = Layer.effect(CustomApps, make);

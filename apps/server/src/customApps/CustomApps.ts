import {
  CUSTOM_APP_MOD_MAX_BYTES,
  CuratedModRecipe,
  CustomAppError,
  CustomAppId,
  CustomAppInstallModInput,
  CustomAppLocalPreviewRegistry,
  CustomAppModDetails,
  CustomAppPublishInput,
  CustomAppRecord,
  CustomAppRevertModInput,
  CustomAppRestoreCheckpointInput,
  type CustomAppCheckpointsResult,
  CustomAppSaveModInput,
  CustomAppTransferModInput,
  customAppUsesLabs,
  PUBLIC_CUSTOM_APP_IDS,
  type CustomAppForkResult,
  type CustomAppGithubAuth,
  type CustomAppGithubSignIn,
  type CustomAppInstallModResult,
  type CustomAppModsListResult,
  type CustomAppPrepareResult,
  type CustomAppPreviewMode,
  type CustomAppResyncResult,
  type CustomAppRevertModResult,
  type CustomAppRevertResult,
  type CustomAppSaveModResult,
  type CustomAppShareModResult,
  type CustomAppStatusResult,
  type CustomAppTransferModResult,
  type InstalledMod,
} from "@t3tools/contracts/customApps";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { mergeModPrivacy, scanModText, scanPatchPrivacy } from "@t3tools/shared/modPrivacy";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as LocalAppPreview from "./LocalAppPreview.ts";
import { localPreviewRunner } from "./localPreviewRunner.ts";
import { localServerRunner } from "./localServerRunner.ts";
import { buildCustomCommitMessage, parseInstalledModsFromGitLog } from "./modTrailers.ts";

type PreviewPresentation = "show" | "background";

const StoredRecord = Schema.Struct({
  ...CustomAppRecord.mapFields(Struct.omit(["localPreview", "installedMods"])).fields,
  autoSelect: Schema.optionalKey(Schema.Boolean),
});
const State = Schema.Struct({
  version: Schema.Literal(1),
  apps: Schema.Record(CustomAppId, StoredRecord),
});
type State = typeof State.Type;
const encodePreviewRegistry = Schema.encodeEffect(
  Schema.fromJsonString(CustomAppLocalPreviewRegistry),
);
const decodeState = Schema.decodeEffect(Schema.fromJsonString(State));
const encodeState = Schema.encodeEffect(Schema.fromJsonString(State));
const decodeAppId = Schema.decodeEffect(CustomAppId);
const decodePublish = Schema.decodeEffect(CustomAppPublishInput);
const decodeSaveMod = Schema.decodeEffect(CustomAppSaveModInput);
const decodeTransfer = Schema.decodeEffect(CustomAppTransferModInput);
const PersonalMod = Schema.Struct({
  format: Schema.Literal("workspace-mod-v1"),
  appId: CustomAppId,
  id: Schema.String.check(
    Schema.isPattern(/^personal\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/),
  ),
  name: CustomAppPublishInput.fields.summary,
  patch: Schema.String,
  version: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  /** What the sender said and when. Not part of the version: intent never changes identity. */
  details: Schema.optionalKey(CustomAppModDetails),
});
const decodePersonalMod = Schema.decodeEffect(Schema.fromJsonString(PersonalMod), {
  onExcessProperty: "error",
});
const encodePersonalMod = Schema.encodeEffect(Schema.fromJsonString(PersonalMod));
const patchFiles = (patch: string) =>
  [...patch.matchAll(/^diff --git a\/.+ b\/(.+)$/gm)].map((match) => match[1]!);
// A data URL is only trusted when its first bytes really are the image type it claims.
const screenshotMagic: Record<string, (head: Buffer) => boolean> = {
  png: (head) => head.subarray(0, 4).toString("hex") === "89504e47",
  jpeg: (head) => head.subarray(0, 3).toString("hex") === "ffd8ff",
  webp: (head) =>
    head.subarray(0, 4).toString("latin1") === "RIFF" &&
    head.subarray(8, 12).toString("latin1") === "WEBP",
};
const screenshotsAreImages = (screenshots: ReadonlyArray<string> | undefined) =>
  (screenshots ?? []).every((url) => {
    const match = /^data:image\/(png|jpeg|webp);base64,(.*)$/.exec(url);
    return !!match && screenshotMagic[match[1]!]!(Buffer.from(match[2]!.slice(0, 64), "base64"));
  });
const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).toSorted(([a], [b]) => a.localeCompare(b)))
      : item,
  );
const describedText = (details: Partial<CustomAppModDetails> | undefined) =>
  [
    details?.intent,
    details?.context,
    details?.author,
    details?.goal,
    ...(details?.examples ?? []),
    ...(details?.preservedBehaviors ?? []),
    ...(details?.surfaces ?? []),
    ...(details?.changes ?? []),
    ...(details?.acceptanceChecks ?? []),
  ]
    .filter((text): text is string => !!text)
    .join("\n");
const privacyOf = (patch: string, details: Partial<CustomAppModDetails> | undefined) =>
  mergeModPrivacy(scanPatchPrivacy(patch), scanModText(describedText(details), "description"));
// Review exactly the patch Git computes, including full pre- and post-image IDs.
// No local diff drivers, rename heuristics or colour escapes in a portable file.
const patchArgs = [
  "diff",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-renames",
  "--full-index",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "--diff-algorithm=myers",
  "--unified=3",
];
const decodeRevertMod = Schema.decodeEffect(CustomAppRevertModInput);
const decodeRestoreCheckpoint = Schema.decodeEffect(CustomAppRestoreCheckpointInput);
const decodeInstallMod = Schema.decodeEffect(CustomAppInstallModInput);
const CuratedModManifest = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  tagline: Schema.String,
  app: CustomAppId,
  author: Schema.Struct({
    name: Schema.String,
    github: Schema.String,
  }),
  version: Schema.String,
  previewKind: Schema.String,
});
const decodeCuratedModManifest = Schema.decodeEffect(Schema.fromJsonString(CuratedModManifest));
const modManifestPath = /^mods\/([^/]+)\/mod\.json$/;
const ModsCatalog = Schema.Struct({
  revision: Schema.String,
  mods: Schema.Array(CuratedModRecipe),
});
type ModsCatalog = typeof ModsCatalog.Type;
const decodeModsCatalog = Schema.decodeEffect(Schema.fromJsonString(ModsCatalog));
const encodeModsCatalog = Schema.encodeEffect(Schema.fromJsonString(ModsCatalog));
const LABS_REPOSITORY = "https://github.com/BuilderIO/agent-native-labs.git";
const PUBLIC_REPOSITORY = "https://github.com/BuilderIO/agent-native.git";
const PROD_BRANCH = "main";
// A public app's recipes and setups live beside its source: templates/<app>/mods/<id>/mod.json.
const publicModManifestPath = /^templates\/([^/]+)\/mods\/([^/]+)\/mod\.json$/;
// What a public app needs checked out to build and run: its template, the workspace packages and
// the scripts that build them. The public repo has no pin overlay, so main is the framework.
// recap-cli's build reads .github/workflows/pr-visual-recap.yml from the repo root.
const PUBLIC_PREVIEW_CHECKOUT = ["packages", "scripts", ".github/workflows"];
const publicShareCheckout = (appId: string) => [
  `templates/${appId}/mods`,
  `templates/${appId}/setups`,
];
// What labs' catalog sync script and its spec read, so a share worktree can draft a recipe.
const SHARE_CHECKOUT = [
  "mods",
  "setups",
  "scripts",
  ".agent-native",
  "templates/dispatch/server/lib",
];
// A share worktree is ready to draft in once these are checked out.
const SHARE_READY = ["mods", "scripts/sync-starter-catalog.ts"];
// Labs code outside templates/ that apps import: content-2's specs import fleet/v2/flows, so its
// type check fails without it.
const APP_SHARED_CHECKOUT = ["fleet/v2/flows"];
const deviceCode = /one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/;
const tokenVariables = ["GH_TOKEN", "GITHUB_TOKEN"] as const;
// Every variable core's runtime and migration resolvers read without an app prefix; the runner
// pins prefixed ones. Values already in the environment win over every .env loader.
const databaseVariables = [
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "NETLIFY_DATABASE_URL",
  "NETLIFY_DATABASE_URL_UNPOOLED",
] as const;

export class CustomApps extends Context.Service<
  CustomApps,
  {
    readonly status: (appId?: string) => Effect.Effect<CustomAppStatusResult, CustomAppError>;
    readonly prepare: (
      appId: string,
      previewMode?: CustomAppPreviewMode,
      presentation?: PreviewPresentation,
    ) => Effect.Effect<CustomAppPrepareResult, CustomAppError>;
    readonly stop: (appId: string) => Effect.Effect<CustomAppRecord, CustomAppError>;
    readonly fork: (appId: string) => Effect.Effect<CustomAppForkResult, CustomAppError>;
    readonly githubAuth: Effect.Effect<CustomAppGithubAuth, CustomAppError>;
    readonly githubSignIn: Effect.Effect<CustomAppGithubSignIn, CustomAppError>;
    readonly publish: (
      appId: string,
      summary: string,
      modTrailer?: string,
    ) => Effect.Effect<CustomAppRecord, CustomAppError>;
    readonly saveMod: (
      input: CustomAppSaveModInput,
    ) => Effect.Effect<CustomAppSaveModResult, CustomAppError>;
    readonly transferMod: (
      input: CustomAppTransferModInput,
    ) => Effect.Effect<CustomAppTransferModResult, CustomAppError>;
    readonly listMods: (appId?: string) => Effect.Effect<CustomAppModsListResult, CustomAppError>;
    readonly installMod: (
      appId: string,
      modId: string,
      presentation?: PreviewPresentation,
    ) => Effect.Effect<CustomAppInstallModResult, CustomAppError>;
    readonly revertMod: (
      appId: string,
      commitSha: string,
    ) => Effect.Effect<CustomAppRevertModResult, CustomAppError>;
    readonly checkpoints: (
      appId: string,
    ) => Effect.Effect<CustomAppCheckpointsResult, CustomAppError>;
    readonly restoreCheckpoint: (
      appId: string,
      checkpointId: string,
    ) => Effect.Effect<CustomAppRevertModResult, CustomAppError>;
    readonly select: (
      appId: string,
      mode: "custom" | "prod",
    ) => Effect.Effect<CustomAppRecord, CustomAppError>;
    readonly resync: (appId: string) => Effect.Effect<CustomAppResyncResult, CustomAppError>;
    readonly revert: (appId: string) => Effect.Effect<CustomAppRevertResult, CustomAppError>;
    readonly shareMod: (appId: string) => Effect.Effect<CustomAppShareModResult, CustomAppError>;
    readonly changes: Stream.Stream<CustomAppStatusResult, CustomAppError>;
  }
>()("t3/customApps/CustomApps") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const requireEditing = settings.getSettings.pipe(
    Effect.map((settings) => settings.localAppEditingEnabled),
    Effect.orElseSucceed(() => false),
    Effect.filterOrFail(
      Boolean,
      () =>
        new CustomAppError({
          operation: "edit",
          reason: "local_editing_disabled",
        }),
    ),
  );
  const withEditing =
    <Args extends readonly unknown[], A>(
      run: (...args: Args) => Effect.Effect<A, CustomAppError>,
    ) =>
    (...args: Args) =>
      requireEditing.pipe(Effect.flatMap(() => run(...args)));
  const previews = yield* LocalAppPreview.LocalAppPreview;
  const config = yield* ServerConfig.ServerConfig;
  const paths = yield* Path.Path;
  const { join } = paths;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const fs = yield* FileSystem.FileSystem;
  const runner = yield* ProcessRunner.ProcessRunner;
  const scope = yield* Effect.scope;
  const root = join(config.baseDir, "custom-apps");
  const statePath = join(root, "state.json");
  // Where an app's source comes from. Labs apps need Labs access; public apps use a plain clone of
  // the public repo and never reach the Labs repository or its access check.
  const labsSource = {
    labs: true,
    repository: LABS_REPOSITORY,
    clone: join(root, "agent-native-labs"),
    catalogPath: join(root, "mods-catalog.json"),
  };
  const publicSource = {
    labs: false,
    repository: PUBLIC_REPOSITORY,
    clone: join(root, "agent-native"),
    catalogPath: join(root, "mods-catalog-public.json"),
  };
  type Source = typeof labsSource | typeof publicSource;
  // A saved record keeps the source it was forked from, so an app that graduates to the public repo
  // leaves work already forked from Labs where it is. Callers load state first.
  const usesLabs = (appId: string) => customAppUsesLabs(appId, recordFor(appId));
  const sourceOf = (appId: string): Source => (usesLabs(appId) ? labsSource : publicSource);
  const defaultPreviewMode = (appId: string): CustomAppPreviewMode =>
    usesLabs(appId) ? "labs" : "local-server";
  const sharedCheckout = (source: Source): readonly string[] =>
    source.labs ? APP_SHARED_CHECKOUT : [];
  const worktree = (appId: string) => join(root, "worktrees", appId);
  const shareWorktree = (appId: string) => join(root, "shares", appId);
  const shareBranch = (customBranch: string) => `mod/${customBranch.replace(/^custom\//, "")}`;
  const localServerData = (appId: string) => join(root, "local-server", appId);
  const lock = yield* Semaphore.make(1);
  // git can't update origin/main from two fetches at once, and a listing mid-clone would read an
  // empty repository, so clones and fetches take turns.
  const fetchLock = yield* Semaphore.make(1);
  const catalogLock = yield* Semaphore.make(1);
  const snapshots = yield* SubscriptionRef.make<CustomAppStatusResult>({
    apps: {},
  });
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
        const preview = previews.running().get(id);
        // During a mode switch, the shell's registry lags the new runner until the record is saved.
        const previewUrl =
          preview?.mode === (record.previewMode ?? defaultPreviewMode(id))
            ? preview.url
            : undefined;
        return [
          id,
          {
            ...record,
            // A saved selection outlives the local process. Report the same version the pane can open.
            mode: previewUrl ? record.mode : "prod",
            ...(previewUrl ? { localPreview: { url: previewUrl } } : {}),
            ...(installedMods && installedMods.length > 0 ? { installedMods } : {}),
          },
        ];
      }),
    ),
  });
  const io = <A, E, R>(operation: string, effect: Effect.Effect<A, E, R>) =>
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
        yield* encodePreviewRegistry(Object.fromEntries(previews.running())).pipe(Effect.orDie),
      ),
    );
    yield* io(
      "write preview registry",
      fs.rename(join(root, "local-previews.json.tmp"), join(root, "local-previews.json")),
    );
    yield* SubscriptionRef.set(snapshots, snapshot(state));
  });
  // Unregister the old preview before a new runner can take its port, so no stale labs entry
  // covers a local-server listener.
  const unregisterPreview = Effect.fn("CustomApps.unregisterPreview")(function* (appId: string) {
    yield* previews.stop(appId);
    yield* emit();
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
        (cause) =>
          new CustomAppError({
            operation: "validate",
            reason: "invalid_input",
            cause,
          }),
      ),
    );
  });
  const requireRecord = Effect.fn("CustomApps.requireRecord")(function* (appId: string) {
    yield* validate(appId);
    yield* load();
    const record = recordFor(appId);
    if (!record)
      return yield* new CustomAppError({
        operation: "lookup",
        reason: "not_forked",
      });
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
    gitIndexFile?: string,
  ) {
    const result = yield* runner
      .run({
        command,
        args,
        cwd,
        timeout: "10 minutes",
        timeoutBehavior: "timedOutResult",
        env: gitIndexFile
          ? { ...commandEnv(command), GIT_INDEX_FILE: gitIndexFile }
          : commandEnv(command),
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
  const fetchProd = (source: Source) =>
    git(
      ["fetch", "origin", `+refs/heads/${PROD_BRANCH}:refs/remotes/origin/${PROD_BRANCH}`],
      source.clone,
      "fetch prod",
    ).pipe(fetchLock.withPermit);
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
    ).pipe(Effect.orElseSucceed(() => undefined));
    if (result?.code === 0 && !result.stdoutTruncated && !result.stdoutInvalidUtf8) {
      const mods = parseInstalledModsFromGitLog(result.stdout);
      installedModsByApp.set(appId, mods);
      return mods;
    }
  });
  const refreshUnlocked = Effect.fnUntraced(function* (appId: string | undefined) {
    if (appId !== undefined) yield* validate(appId);
    yield* load();
    for (const id of Object.keys(state.apps)) {
      if (appId !== undefined && id !== appId) continue;
      yield* refreshInstalledMods(id);
    }
    yield* SubscriptionRef.set(snapshots, snapshot(state));
    return current(appId);
  });
  const current = (appId: string | undefined): CustomAppStatusResult =>
    appId === undefined
      ? snapshot(state)
      : {
          apps: recordFor(appId) ? { [appId]: snapshot(state).apps[appId]! } : {},
        };
  // A prepare can hold the lock for minutes (cold install); status answers from memory meanwhile.
  const status = Effect.fn("CustomApps.list")(function* (appId: string | undefined) {
    if (appId !== undefined) yield* validate(appId);
    const fresh = yield* refreshUnlocked(appId).pipe(lock.withPermitsIfAvailable(1));
    return Option.getOrElse(fresh, () => current(appId));
  });
  const githubAuth = Effect.fn("CustomApps.githubAuth")(function* () {
    const host = githubHost();
    const status = yield* run(
      "gh",
      ["auth", "status", "--hostname", host],
      config.baseDir,
      "check GitHub sign-in",
      [0, 1],
    );
    if (status.code !== 0 && !/not logged into any GitHub hosts/i.test(status.stderr)) {
      return yield* commandError("check GitHub sign-in", status);
    }
    const repo =
      status.code === 0
        ? yield* run(
            "gh",
            [
              "api",
              "--hostname",
              "github.com",
              "--include",
              "repos/BuilderIO/agent-native-labs",
              "--jq",
              ".full_name",
            ],
            config.baseDir,
            "check Labs repository access",
            [0, 1],
          )
        : undefined;
    if (repo && repo.code !== 0 && !/^HTTP\/\S+ 404\b/m.test(repo.stdout)) {
      return yield* commandError("check Labs repository access", repo);
    }
    const login = /account (\S+)/.exec(`${status.stdout}\n${status.stderr}`)?.[1];
    return {
      signedIn: status.code === 0,
      host,
      labsAccess: repo?.code === 0 ? "allowed" : "denied",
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
            : Effect.fail(
                new CustomAppError({
                  operation,
                  reason: "command",
                  cause: result,
                }),
              ),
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
  // Repo-local push.default=nothing makes a `git push` without a refspec fail in every worktree
  // of the clone, so no branch can bare-push to labs, whatever it tracks. Only pushes that name
  // their refspec, like the share prompt's, go through.
  const refuseBarePushes = (source: Source) =>
    git(["config", "push.default", "nothing"], source.clone, "refuse bare pushes");
  const requireLabsAccess = Effect.fn("CustomApps.requireLabsAccess")(function* (
    operation: string,
  ) {
    const auth = yield* githubAuth();
    if (!auth.signedIn) {
      return yield* new CustomAppError({
        operation,
        reason: "github_not_signed_in",
      });
    }
    if (auth.labsAccess !== "allowed") {
      return yield* new CustomAppError({
        operation,
        reason: "labs_access_denied",
      });
    }
  });
  const ensureSourceClone = Effect.fn("CustomApps.ensureSourceClone")(function* (
    source: Source,
    operation: string,
  ) {
    if (source.labs) yield* requireLabsAccess(operation);
    yield* io("create directory", fs.makeDirectory(join(root, "worktrees"), { recursive: true }));
    yield* Effect.gen(function* () {
      if (yield* io("read", fs.exists(join(source.clone, ".git")))) return;
      yield* git(
        ["clone", "--filter=blob:none", "--no-checkout", source.repository, source.clone],
        root,
        "clone repository",
      );
    }).pipe(fetchLock.withPermit);
    yield* refuseBarePushes(source);
    return source;
  });
  const ensureClone = Effect.fn("CustomApps.ensureClone")(function* (
    appId: string,
    operation: string,
  ) {
    yield* load();
    return yield* ensureSourceClone(sourceOf(appId), operation);
  });
  const forkUnlocked = Effect.fn("CustomApps.fork")(function* (appId: string) {
    yield* validate(appId);
    const source = yield* ensureClone(appId, "fork");
    const { clone } = source;
    yield* load();
    yield* fetchProd(source);
    const existing = recordFor(appId);
    let branch = existing?.branch;
    if (!branch) {
      // A public app is editable with no sign-in; its branch names a local owner until the person
      // chooses to share through their own fork.
      const read = source.labs
        ? yield* run("gh", ["api", "user", "-q", ".login"], root, "read GitHub login")
        : yield* run("gh", ["api", "user", "-q", ".login"], root, "read GitHub login", [0, 1]).pipe(
            Effect.orElseSucceed(() => ({ code: 1, stdout: "" })),
          );
      const login = read.code === 0 ? read.stdout.trim() : source.labs ? "" : "local";
      if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(login))
        return yield* new CustomAppError({
          operation: "read GitHub login",
          reason: "command",
        });
      branch = `custom/${login}/${appId}`;
    }
    const path = worktree(appId);
    if (!(yield* io("read", fs.exists(path)))) {
      const local = yield* git(
        ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
        clone,
        "find local branch",
        [0, 1],
      );
      yield* git(
        local.code === 0
          ? ["worktree", "add", "--no-checkout", path, branch]
          : [
              "worktree",
              "add",
              "--no-checkout",
              "--no-track",
              "-b",
              branch,
              path,
              `origin/${PROD_BRANCH}`,
            ],
        clone,
        "create worktree",
      );
      // The full tree is ~50k files; the agent only edits this app, so check out just it.
      yield* git(
        ["sparse-checkout", "set", "--cone", `templates/${appId}`, ...sharedCheckout(source)],
        path,
        "limit checkout",
      );
      yield* git(["checkout", branch], path, "check out app");
      // A remote without this app's template would save a path that never exists. Undo what this
      // call made so a retry, once the source has the template, starts clean.
      if (!(yield* io("read", fs.exists(join(path, "templates", appId))))) {
        yield* git(["worktree", "remove", "--force", path], clone, "remove worktree");
        if (local.code !== 0 && !existing) {
          yield* git(["branch", "-D", branch], clone, "delete local branch");
        }
        return yield* new CustomAppError({
          operation: "fork",
          reason: "app_unavailable",
          detail: `templates/${appId} is not in the source repository`,
        });
      }
    } else {
      // A fork interrupted before saving its record can leave a Labs worktree at the path
      // now used by a public app. Never adopt or modify that checkout as a public fork.
      if (!existing && !source.labs) {
        const common = yield* git(["rev-parse", "--git-common-dir"], path, "identify worktree");
        const actual = yield* io(
          "read worktree",
          fs.realPath(paths.resolve(path, common.stdout.trim())),
        );
        const expected = yield* io("read clone", fs.realPath(join(clone, ".git")));
        if (paths.relative(expected, actual) !== "") {
          return yield* new CustomAppError({
            operation: "fork",
            reason: "command",
            detail:
              "An existing checkout belongs to another repository. Your local files are unchanged.",
          });
        }
      }
      // Worktrees made before a folder joined APP_SHARED_CHECKOUT get it here. Only a type check
      // needs it, so a worktree git won't update (mid-merge, say) still opens.
      const missing = yield* Effect.filter(sharedCheckout(source), (folder) =>
        io("read", fs.exists(join(path, folder))).pipe(Effect.map((exists) => !exists)),
      );
      if (missing.length > 0) {
        yield* git(["sparse-checkout", "add", ...missing], path, "add shared checkout").pipe(
          Effect.catch((error) => Effect.logWarning("Couldn't add the shared checkout", { error })),
        );
      }
    }
    // Custom branches made before --no-track have labs main as their upstream.
    const upstream = yield* git(
      ["config", "--get", `branch.${branch}.merge`],
      clone,
      "read upstream",
      [0, 1],
    );
    if (upstream.code === 0) {
      yield* git(["branch", "--unset-upstream", branch], clone, "clear upstream");
    }
    if (!existing) {
      yield* save({
        ...state.apps,
        [appId]: {
          branch,
          url: "",
          mode: "prod",
          source: source.labs ? "labs" : "public",
          autoSelect: true,
          build: { sha: "", state: "none", updatedAt: yield* timestamp },
        },
      });
    }
    return { path, appPath: join(path, "templates", appId), branch };
  });
  const fork = Effect.fn("CustomApps.forkLocked")(forkUnlocked, lock.withPermit);
  // Publish, resync, mod revert and share all start here, so clones made before
  // refuseBarePushes get it before any of them.
  const checkBranch = Effect.fn("CustomApps.checkBranch")(function* (
    appId: string,
    branch: string,
  ) {
    yield* refuseBarePushes(sourceOf(appId));
    const result = yield* git(
      ["branch", "--show-current"],
      worktree(appId),
      "read worktree branch",
    );
    if (result.stdout.trim() !== branch)
      return yield* new CustomAppError({
        operation: "publish",
        reason: "wrong_branch",
      });
  });
  const conflicts = Effect.fn("CustomApps.conflicts")(function* (appId: string) {
    const result = yield* git(
      ["diff", "--name-only", "--diff-filter=U", "-z"],
      worktree(appId),
      "read merge conflicts",
    );
    return result.stdout.split("\0").filter(Boolean);
  });
  // A Labs checkout made before the app went public gets templates/<id> from the public pin, and
  // public-sync.py excludes that folder from git. Edits there never reach a commit.
  const appFolderExcluded = (appId: string) =>
    git(
      ["check-ignore", "-q", "--no-index", "--", `templates/${appId}`],
      worktree(appId),
      "read excludes",
      [0, 1],
    ).pipe(Effect.map((result) => result.code === 0));
  const ensureLocalPreviewUnlocked = Effect.fn("CustomApps.ensureLocalPreview")(function* (
    appId: string,
    path: string,
    appPath: string,
    previewMode: CustomAppPreviewMode,
  ) {
    if (previews.running().get(appId)?.mode === previewMode) return;
    if (usesLabs(appId)) {
      const pinPath = join(path, "PUBLIC_PIN");
      const pin = (yield* io("read public pin", fs.exists(pinPath)))
        ? (yield* io("read public pin", fs.readFileString(pinPath))).trim()
        : "";
      const overlayPath = join(path, ".public-state");
      const overlay = (yield* io("read public overlay", fs.exists(overlayPath)))
        ? yield* io("read public overlay", fs.readFileString(overlayPath))
        : "";
      if (!pin || !overlay.startsWith(`pin\n${pin}\n`)) {
        // Re-overlaying the pin rewrites the app folder. Keep what is there first.
        if ((yield* io("read", fs.exists(appPath))) && (yield* appFolderExcluded(appId))) {
          const backups = join(root, "overlay-backups");
          const backup = join(backups, `${appId}-${(yield* timestamp).replaceAll(/\W/g, "")}`);
          yield* io("back up app folder", fs.makeDirectory(backups, { recursive: true }));
          yield* io("back up app folder", fs.copy(appPath, backup));
          yield* Effect.logWarning("Backed up an excluded app folder before refreshing it", {
            appId,
            backup,
          });
        }
        yield* git(
          ["sparse-checkout", "add", "scripts", "packages", ".agent-native"],
          path,
          "prepare framework checkout",
        );
        yield* run(
          "python3",
          ["scripts/public-sync.py", "--release"],
          path,
          "prepare pinned framework",
        );
      }
    } else {
      // The public repository already holds the framework, so no pin or overlay is involved.
      yield* git(
        ["sparse-checkout", "add", ...PUBLIC_PREVIEW_CHECKOUT],
        path,
        "prepare framework checkout",
      );
    }
    const metadata = yield* Effect.forEach(
      ["PUBLIC_PIN", `templates/${appId}/package.json`, "pnpm-lock.yaml"],
      (relative) =>
        io(
          "read dependency metadata",
          fs
            .exists(join(path, relative))
            .pipe(
              Effect.flatMap((exists) =>
                exists ? fs.readFileString(join(path, relative)) : Effect.succeed(""),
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
            new CustomAppError({
              operation: "read dependency metadata",
              reason: "io",
              cause,
            }),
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
          path,
          "install local frontend",
          frozen === "--frozen-lockfile" ? [0, 1] : [0],
        );
      const frozen = yield* install("--frozen-lockfile");
      // Labs' lockfile can lag a template's package.json; preview anyway without keeping drift.
      if (frozen.code !== 0) {
        if (!`${frozen.stdout}${frozen.stderr}`.includes("ERR_PNPM_OUTDATED_LOCKFILE"))
          return yield* commandError("install local frontend", frozen);
        yield* install("--no-frozen-lockfile");
        yield* git(["checkout", "--", "pnpm-lock.yaml"], path, "restore lockfile");
      }
      yield* run(
        "pnpm",
        ["--filter", `${appId}^...`, "--if-present", "run", "build"],
        path,
        "build frontend dependencies",
      );
      yield* io("write dependency marker", fs.writeFileString(marker, stamp));
    }
    if (previewMode === "local-server") {
      const runnerPath = join(root, "local-server-preview.mjs");
      yield* io("write preview runner", fs.writeFileString(runnerPath, localServerRunner));
      const database = join(localServerData(appId), "pglite");
      yield* io("create local database", fs.makeDirectory(database, { recursive: true }));
      // The desktop strips cookies from preview requests, so sign in with core's loopback-only
      // AUTH_DISABLED dev identity instead of a session or the desktop's SSO record. No keys or
      // labs data reach this server.
      yield* unregisterPreview(appId);
      yield* previews.start(appId, appPath, runnerPath, "local-server", {
        NODE_ENV: "development",
        AUTH_DISABLED: "1",
        AGENT_NATIVE_DISABLE_DESKTOP_SSO_FALLBACK: "1",
        // The house skin is the desktop's default for the public apps, and the reference skin is
        // never bundled into a desktop preview. Fleet launches set neither, so they are unaffected.
        ...(usesLabs(appId)
          ? {}
          : { AGENT_NATIVE_DEFAULT_SKIN: "house", AGENT_NATIVE_INCLUDE_REFERENCE_SKIN: "0" }),
        ...Object.fromEntries(databaseVariables.map((name) => [name, `pglite:${database}`])),
      });
      return;
    }
    const runnerPath = join(root, "local-preview.mjs");
    yield* io("write preview runner", fs.writeFileString(runnerPath, localPreviewRunner));
    const exclude = (yield* git(
      ["rev-parse", "--git-path", "info/exclude"],
      path,
      "find local excludes",
    )).stdout.trim();
    yield* io(
      "exclude preview config",
      fs.writeFileString(exclude, "\n.agent-native-local.vite.mjs\n", {
        flag: "a",
      }),
    );
    yield* unregisterPreview(appId);
    yield* previews.start(appId, appPath, runnerPath, "labs");
  });
  const saveLocalCommit = Effect.fn("CustomApps.saveLocalCommit")(function* (
    appId: string,
    record: typeof StoredRecord.Type,
  ) {
    const sha = (yield* git(["rev-parse", "HEAD"], worktree(appId), "read commit")).stdout.trim();
    // Saving the branch preserves the pane selection, including a return to production.
    const { deployedUrl: _unused, ...rest } = record;
    const next = {
      ...rest,
      url: "",
      conflicts: [],
      build: { sha, state: "success" as const, updatedAt: yield* timestamp },
    };
    yield* save({ ...state.apps, [appId]: next });
    return snapshot(state).apps[appId]!;
  });
  const removal = Effect.fn("CustomApps.removal")(function* (appId: string, sha: string) {
    const mods = yield* refreshInstalledMods(appId);
    const matches = mods?.filter((entry) => entry.commitSha.startsWith(sha));
    const mod = matches?.length === 1 ? matches[0] : undefined;
    if (!mod)
      return yield* new CustomAppError({ operation: "revert mod", reason: "invalid_input" });
    const instance = (yield* git(
      ["log", "-1", "--format=%(trailers:key=Mod-Instance,valueonly)", mod.commitSha],
      worktree(appId),
      "read mod instance",
    )).stdout.trim();
    const body = `This reverts commit ${mod.commitSha}.`;
    return {
      sha: mod.commitSha,
      body: instance ? `${body}\n\nReverted-Mod-Instance: ${instance}` : body,
    };
  });
  // Prepare the exact tree in a temporary index. A cancelled review or failed
  // commit must leave the user's files and staging area untouched.
  const saveMod = Effect.fn("CustomApps.saveMod")(
    function* (input: CustomAppSaveModInput) {
      const operation = "save mod";
      const { appId, confirm } = yield* decodeSaveMod(input).pipe(
        Effect.mapError(
          (cause) => new CustomAppError({ operation, reason: "invalid_input", cause }),
        ),
      );
      const record = yield* requireRecord(appId);
      if (!previews.running().has(appId))
        return yield* new CustomAppError({ operation, reason: "build_not_ready" });
      const path = worktree(appId);
      const prefix = `templates/${appId}/`;
      const changed = () => new CustomAppError({ operation, reason: "mod_changed" });
      const outOfScope = () => new CustomAppError({ operation, reason: "mod_scope" });
      yield* checkBranch(appId, record.branch);
      for (const ref of ["MERGE_HEAD", "REVERT_HEAD", "CHERRY_PICK_HEAD"]) {
        if (
          (yield* git(["rev-parse", "--verify", "--quiet", ref], path, operation, [0, 1])).code ===
          0
        )
          return yield* outOfScope();
      }
      const head = (yield* git(["rev-parse", "HEAD"], path, operation)).stdout.trim();
      const status = yield* git(
        ["status", "--porcelain=v1", "--no-renames", "--untracked-files=all", "-z"],
        path,
        operation,
      );
      if (status.stdoutTruncated || status.stdoutInvalidUtf8) return yield* outOfScope();
      const paths: string[] = [];
      for (const row of status.stdout.split("\0").filter(Boolean)) {
        const file = row.slice(3);
        if (
          ![" M ", " D ", "?? "].includes(row.slice(0, 3)) ||
          !file.startsWith(prefix) ||
          /[\p{Cc}\p{Cf}]|\/\./u.test(file)
        )
          return yield* outOfScope();
        paths.push(file);
      }
      const temp = yield* io("prepare mod", fs.makeTempDirectoryScoped({ prefix: "app-mod-" }));
      const index = join(temp, "index");
      const stage = (args: readonly string[]) => run("git", args, path, operation, [0], index);
      yield* stage(["read-tree", head]);
      if (paths.length) {
        yield* stage(["--literal-pathspecs", "add", "--all", "--", ...paths]);
        // Bind the list the user sees to the staged snapshot. A file can be
        // replaced by a directory between status and add. Don't include links,
        // nested repositories or any path we didn't offer for review.
        const diff = yield* stage(["diff", "--cached", "--raw", "--no-renames", "-z", head]);
        if (diff.stdoutTruncated || diff.stdoutInvalidUtf8) return yield* outOfScope();
        const entries = diff.stdout.split("\0");
        const pending = new Set(paths);
        if (entries.length !== paths.length * 2 + 1) return yield* changed();
        for (let i = 0; i < entries.length - 1; i += 2) {
          if (!/^:(?:100644|100755|000000) (?:100644|100755|000000) /.test(entries[i]!))
            return yield* outOfScope();
          if (!pending.delete(entries[i + 1]!)) return yield* changed();
        }
      }
      const tree = (yield* stage(["write-tree"])).stdout.trim();
      const revision = yield* io(
        "identify mod",
        digest
          .digest(
            Digest.sha256,
            new TextEncoder().encode([appId, record.branch, head, tree].join("\0")),
          )
          .pipe(Effect.map(Hex.encode)),
      );
      if (!confirm)
        return {
          _tag: "Review" as const,
          revision,
          files: paths.map((file) => file.slice(prefix.length)),
        };
      if (!paths.length || confirm.revision !== revision) return yield* changed();
      const instance = yield* random.uuidV4();
      const message = buildCustomCommitMessage(appId, confirm.summary, `personal/${instance}`);
      yield* checkBranch(appId, record.branch);
      if (
        (yield* git(["rev-parse", "HEAD"], path, operation)).stdout.trim() !== head ||
        (yield* git(["diff", "--cached", "--quiet", head], path, operation, [0, 1])).code !== 0
      )
        return yield* changed();
      yield* stage(["commit", "-m", message, "--trailer", `Mod-Instance: ${instance}`]);
      const committed = yield* git(["log", "-1", "--format=%T %P"], path, operation);
      if (committed.stdout.trim() !== tree + " " + head) return yield* changed();
      // Sync only paths whose original index entries are still untouched. A
      // concurrent staged edit belongs to the user, as does any later disk edit.
      if (
        (yield* git(
          ["--literal-pathspecs", "diff", "--cached", "--quiet", head, "--", ...paths],
          path,
          operation,
          [0, 1],
        )).code !== 0
      )
        return yield* changed();
      yield* git(
        ["--literal-pathspecs", "restore", "--staged", "--source=" + tree, "--", ...paths],
        path,
        operation,
      );
      const mods = yield* refreshInstalledMods(appId);
      if (mods?.[0]?.id !== "personal/" + instance) return yield* changed();
      return { _tag: "Saved" as const, record: yield* saveLocalCommit(appId, record) };
    },
    Effect.scoped,
    lock.withPermit,
  );
  // Only a normal, already tracked UI file is portable. Inspect the resulting
  // Git tree, not path strings claimed by a package or parsed out of patch text.
  const describeChanges = Effect.fn("CustomApps.describeChanges")(function* (
    appId: string,
    base: string,
    target: string,
  ) {
    const operation = "inspect mod";
    const invalid = () => new CustomAppError({ operation, reason: "mod_scope" });
    const path = worktree(appId);
    const raw = yield* git(
      ["diff", "--raw", "--no-renames", "-z", base, target, "--"],
      path,
      operation,
    );
    if (raw.stdoutTruncated || raw.stdoutInvalidUtf8 || !raw.stdout) return yield* invalid();
    const fields = raw.stdout.split("\0");
    const files: string[] = [];
    const prefix = "templates/" + appId + "/";
    for (let i = 0; i < fields.length - 1; i += 2) {
      const file = fields[i + 1];
      if (
        !/^:100644 100644 [a-f0-9]+ [a-f0-9]+ M$/.test(fields[i]!) ||
        !file?.startsWith(prefix + "app/") ||
        !/^app\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(?:tsx?|css)$/.test(
          file.slice(prefix.length),
        )
      )
        return yield* invalid();
      files.push(file.slice(prefix.length));
    }
    const diff = yield* git([...patchArgs, base, target, "--"], path, operation);
    if (
      diff.stdoutInvalidUtf8 ||
      diff.stdoutTruncated ||
      !diff.stdout ||
      /^Binary files /m.test(diff.stdout) ||
      /[^\P{Cc}\t\n]|\p{Bidi_Control}/u.test(diff.stdout)
    )
      return yield* invalid();
    return { files, patch: diff.stdout };
  });
  const transferMod = Effect.fn("CustomApps.transferMod")(
    function* (input: CustomAppTransferModInput) {
      const operation = "transfer mod";
      const invalid = () => new CustomAppError({ operation, reason: "invalid_input" });
      const changed = () => new CustomAppError({ operation, reason: "mod_changed" });
      const request = yield* decodeTransfer(input).pipe(Effect.mapError(invalid));
      const { appId } = request;
      const record = yield* requireRecord(appId);
      if (!previews.running().has(appId))
        return yield* new CustomAppError({ operation, reason: "build_not_ready" });
      if (usesLabs(appId)) yield* requireLabsAccess(operation);
      yield* checkBranch(appId, record.branch);
      const path = worktree(appId);
      const mods = yield* refreshInstalledMods(appId);
      if (!mods) return yield* changed();
      const bytes = (text: string) => new TextEncoder().encode(text);
      const fingerprint = (...parts: string[]) =>
        io(
          operation,
          digest.digest(Digest.sha256, bytes(parts.join("\0"))).pipe(Effect.map(Hex.encode)),
        );
      if (request._tag === "Export") {
        const { commitSha } = request;
        const mod = mods.find((entry) => entry.commitSha === commitSha);
        const prefix = "custom(" + appId + "): ";
        if (!mod?.subject.startsWith(prefix)) return yield* invalid();
        const parents = (yield* git(
          ["log", "-1", "--format=%P", commitSha],
          path,
          operation,
        )).stdout.trim();
        if (!/^[a-f0-9]{40}$/.test(parents)) return yield* invalid();
        const name = mod.subject.slice(prefix.length);
        const { files, patch } = yield* describeChanges(appId, parents, commitSha);
        const version = yield* fingerprint(appId, mod.id, name, patch);
        if (!screenshotsAreImages(request.details.screenshots)) return yield* invalid();
        const details: CustomAppModDetails = {
          ...request.details,
          sharedAt: yield* timestamp,
          baseCommit: parents,
        };
        const privacy = privacyOf(patch, details);
        const revision = yield* fingerprint("export", version, canonicalJson(request.details));
        const shown = { name, patch, files, version, details, privacy };
        if (!request.confirm) return { _tag: "Preview" as const, ...shown, revision };
        if (request.confirm.revision !== revision) return yield* changed();
        if (privacy.blocking.length > 0)
          return yield* new CustomAppError({
            operation,
            reason: "privacy_blocked",
            detail: [...new Set(privacy.blocking.map((finding) => finding.kind))].join(", "),
          });
        const contents = yield* encodePersonalMod({
          format: "workspace-mod-v1",
          appId,
          id: mod.id,
          name,
          patch,
          version,
          details,
        }).pipe(Effect.mapError(invalid));
        if (bytes(contents).byteLength > CUSTOM_APP_MOD_MAX_BYTES) return yield* invalid();
        return { _tag: "Exported" as const, contents, ...shown };
      }
      const { contents, confirm } = request;
      if (bytes(contents).byteLength > CUSTOM_APP_MOD_MAX_BYTES) return yield* invalid();
      const pkg = yield* decodePersonalMod(contents).pipe(Effect.mapError(invalid));
      if (pkg.appId !== appId) return yield* new CustomAppError({ operation, reason: "wrong_app" });
      const { id, name, version, patch, details } = pkg;
      if (
        (yield* fingerprint(appId, id, name, patch)) !== version ||
        !screenshotsAreImages(details?.screenshots)
      )
        return yield* invalid();
      if (mods.some((entry) => entry.id === id))
        return yield* new CustomAppError({ operation, reason: "already_installed" });
      const privacy = privacyOf(patch, details);
      const shown = { name, version, privacy, ...(details ? { details } : {}) };
      const head = (yield* git(["rev-parse", "HEAD"], path, operation)).stdout.trim();
      const verifyTarget = Effect.fnUntraced(function* () {
        yield* checkBranch(appId, record.branch);
        if ((yield* git(["rev-parse", "HEAD"], path, operation)).stdout.trim() !== head)
          return yield* changed();
        const status = yield* git(
          ["status", "--porcelain=v1", "--untracked-files=all", "-z"],
          path,
          operation,
        );
        if (status.stdout || status.stdoutInvalidUtf8 || status.stdoutTruncated)
          return yield* new CustomAppError({ operation, reason: "dirty" });
        for (const ref of ["MERGE_HEAD", "REVERT_HEAD", "CHERRY_PICK_HEAD"]) {
          if (
            (yield* git(["rev-parse", "--verify", "--quiet", ref], path, operation, [0, 1]))
              .code === 0
          )
            return yield* new CustomAppError({ operation, reason: "dirty" });
        }
      });
      yield* verifyTarget();
      const temp = yield* io(operation, fs.makeTempDirectoryScoped({ prefix: "mod-import-" }));
      const patchFile = join(temp, "change.patch");
      const stage = (args: readonly string[]) =>
        run("git", args, path, operation, [0], join(temp, "index"));
      yield* io(operation, fs.writeFileString(patchFile, patch));
      yield* stage(["read-tree", head]);
      // A mod that no longer fits is still shown, with its intent, so the person (or their
      // agent) can see what it was for. It can never be installed from this state.
      const conflicted = Effect.fnUntraced(function* (files: ReadonlyArray<string>) {
        const revision = yield* fingerprint(path, appId, record.branch, head, "conflict", version);
        if (confirm) return yield* new CustomAppError({ operation, reason: "mod_conflict" });
        return {
          _tag: "Review" as const,
          ...shown,
          patch,
          files: patchFiles(patch),
          revision,
          conflict: files,
        };
      });
      const applied = yield* run(
        "git",
        ["apply", "--cached", "--whitespace=nowarn", "--", patchFile],
        path,
        operation,
        [0, 1, 128],
        join(temp, "index"),
      );
      if (applied.code !== 0) {
        const failed = [...applied.stderr.matchAll(/^error: (?:patch failed: |)(.+?)(?::\d+|: )/gm)]
          .map((match) => match[1]!)
          .filter((file) => patchFiles(patch).includes(file));
        return yield* conflicted(failed.length > 0 ? [...new Set(failed)] : patchFiles(patch));
      }
      const tree = (yield* stage(["write-tree"])).stdout.trim();
      const preview = yield* describeChanges(appId, head, tree);
      if (preview.patch !== patch) return yield* conflicted(patchFiles(patch));
      const revision = yield* fingerprint(path, appId, record.branch, head, tree, version);
      if (!confirm) return { _tag: "Review" as const, ...shown, ...preview, revision };
      if (revision !== confirm.revision) return yield* changed();
      // A failed hook must not apply the patch to the running app. Commit only
      // the reviewed index, then carry that change into a still-clean checkout.
      const instance = yield* random.uuidV4();
      yield* verifyTarget();
      yield* stage([
        "commit",
        "-m",
        buildCustomCommitMessage(appId, name, id),
        "--trailer",
        "Mod-Instance: " + instance,
        // The author's own words stay in history, next to the change they explain.
        ...(details ? ["--trailer", "Mod-Intent: " + details.intent.replace(/\s+/g, " ")] : []),
      ]);
      const committed = yield* git(["log", "-1", "--format=%T %P"], path, operation);
      if (committed.stdout.trim() !== tree + " " + head) return yield* changed();
      yield* git(["read-tree", "-m", "-u", head, tree], path, operation);
      const installed = yield* refreshInstalledMods(appId);
      if (installed?.[0]?.id !== id) return yield* changed();
      return { _tag: "Installed" as const, record: yield* saveLocalCommit(appId, record) };
    },
    Effect.scoped,
    lock.withPermit,
  );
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
        (cause) =>
          new CustomAppError({
            operation: "publish",
            reason: "invalid_input",
            cause,
          }),
      ),
    );
    const record = yield* requireRecord(appId);
    yield* checkBranch(appId, record.branch);
    if ((yield* conflicts(appId)).length)
      return yield* new CustomAppError({
        operation: "publish",
        reason: "conflicts",
      });
    const path = worktree(appId);
    // Git would report nothing to commit, which reads as a saved no-op.
    if (yield* appFolderExcluded(appId))
      return yield* new CustomAppError({ operation: "publish", reason: "ignored_changes" });
    const dirty = (yield* git(
      ["status", "--porcelain"],
      path,
      "read worktree status",
    )).stdout.trim();
    if (modTrailer && !dirty) {
      // A retry of an existing save is harmless. A recipe alone isn't an installation.
      const mods = yield* refreshInstalledMods(appId);
      if (!mods?.some((mod) => mod.id === modTrailer))
        return yield* new CustomAppError({ operation: "publish", reason: "invalid_input" });
    }
    const merging = yield* git(
      ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"],
      path,
      "read merge state",
      [0, 1],
    );
    if (dirty || merging.code === 0) {
      const reverting = yield* git(
        ["rev-parse", "--verify", "--quiet", "REVERT_HEAD"],
        path,
        "read revert state",
        [0, 1],
      );
      const message = buildCustomCommitMessage(appId, summary, modTrailer);
      const commitMessage =
        reverting.code === 0
          ? `${message}\n\n${(yield* removal(appId, reverting.stdout.trim())).body}`
          : message;
      const trailers = modTrailer ? ["--trailer", `Mod-Instance: ${yield* random.uuidV4()}`] : [];
      yield* git(["add", "--all"], path, "stage changes");
      yield* git(["commit", "-m", commitMessage, ...trailers], path, "commit changes");
    }
    if ((yield* git(["status", "--porcelain"], path, "verify clean worktree")).stdout.trim())
      return yield* new CustomAppError({
        operation: "publish",
        reason: "dirty",
      });
    yield* refreshInstalledMods(appId);
    return yield* saveLocalCommit(appId, record);
  }, lock.withPermit);
  // The clone is blobless and never checked out, so recipes are read through git at one main
  // commit. `git show` fetches each blob on first read, so offline a read can fail partway. Labs
  // keeps recipes under `mods/`; the public repo keeps them beside each app's template.
  const readMods = Effect.fn("CustomApps.readMods")(function* (source: Source, revision: string) {
    const { clone } = source;
    // With no public apps, ls-tree would list the whole repo instead of nothing.
    if (!source.labs && PUBLIC_CUSTOM_APP_IDS.length === 0) return [];
    const files = (yield* git(
      [
        "ls-tree",
        "-r",
        "--name-only",
        revision,
        ...(source.labs ? ["mods"] : PUBLIC_CUSTOM_APP_IDS.map((id) => `templates/${id}/mods`)),
      ],
      clone,
      "list mod recipes",
    )).stdout.split("\n");
    const entries = files.flatMap((file) => {
      const match = source.labs ? modManifestPath.exec(file) : publicModManifestPath.exec(file);
      if (!match) return [];
      const [id, dir] = source.labs
        ? [match[1]!, `mods/${match[1]}`]
        : [match[2]!, `templates/${match[1]}/mods/${match[2]}`];
      return files.includes(`${dir}/MOD.md`)
        ? [{ id, dir, app: source.labs ? undefined : match[1] }]
        : [];
    });
    const show = (file: string) =>
      git(["show", `${revision}:${file}`], clone, "read mod recipe").pipe(
        Effect.map((result) => result.stdout),
      );
    const recipes = yield* Effect.forEach(entries, ({ id, dir, app }) =>
      Effect.gen(function* () {
        const manifest = yield* decodeCuratedModManifest(yield* show(`${dir}/mod.json`)).pipe(
          Effect.option,
        );
        if (Option.isNone(manifest) || manifest.value.id !== id) return [];
        if (app !== undefined && manifest.value.app !== app) return [];
        const { author, ...fields } = manifest.value;
        const modMd = yield* show(`${dir}/MOD.md`);
        return [
          {
            ...fields,
            authorName: author.name,
            authorGithub: author.github,
            modMd,
          } satisfies CuratedModRecipe,
        ];
      }),
    );
    return recipes.flat();
  });
  // The atomic writer retries Windows rename locks; a save that still fails keeps the old catalog.
  const saveCatalog = Effect.fn("CustomApps.saveCatalog")(function* (
    source: Source,
    catalog: ModsCatalog,
  ) {
    yield* encodeModsCatalog(catalog).pipe(
      Effect.flatMap((contents) =>
        writeFileStringAtomically({ filePath: source.catalogPath, contents }),
      ),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, paths),
      Effect.catchCause((cause) => Effect.logWarning("Could not save the mods catalog", { cause })),
    );
  });
  // Reads a source's main recipes at one commit and keeps the last complete read, which stands in
  // whenever a read fails (offline, or a blob not fetched yet). Undefined until the first read.
  const refreshCatalog = Effect.fn("CustomApps.refreshCatalog")(function* (source: Source) {
    const saved = Option.getOrUndefined(
      yield* fs
        .readFileString(source.catalogPath)
        .pipe(Effect.flatMap(decodeModsCatalog), Effect.option),
    );
    return yield* Effect.gen(function* () {
      if (!(yield* io("read", fs.exists(join(source.clone, ".git"))))) return saved;
      yield* fetchProd(source).pipe(Effect.ignore);
      // `.git` survives an interrupted clone, so the clone is ready only once origin/main resolves.
      const resolved = yield* git(
        ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${PROD_BRANCH}`],
        source.clone,
        "read main",
        [0, 1, 128],
      );
      const revision = resolved.stdout.trim();
      if (resolved.code !== 0 || revision === saved?.revision) return saved;
      const catalog = { revision, mods: yield* readMods(source, revision) };
      yield* saveCatalog(source, catalog);
      return catalog;
    }).pipe(Effect.catch((error) => (saved ? Effect.succeed(saved) : Effect.fail(error))));
  }, catalogLock.withPermit);
  // Public apps need no sign-in, so their source is cloned on first read; Labs waits for access.
  const listMods = Effect.fn("CustomApps.listMods")(function* (appId: string | undefined) {
    if (appId !== undefined) yield* validate(appId);
    if (!loaded) yield* load().pipe(lock.withPermit);
    const sources = appId === undefined ? [labsSource, publicSource] : [sourceOf(appId)];
    const recipes = yield* Effect.forEach(sources, (source) =>
      Effect.gen(function* () {
        if (!source.labs) {
          if (PUBLIC_CUSTOM_APP_IDS.length === 0) return [];
          yield* ensureSourceClone(source, "list mods");
        }
        // Only offer recipes from the same source installMod will use.
        const catalog = yield* refreshCatalog(source);
        return (
          catalog?.mods.filter(
            (recipe) =>
              (appId === undefined || recipe.app === appId) && usesLabs(recipe.app) === source.labs,
          ) ?? []
        );
      }).pipe(Effect.orElseSucceed(() => [])),
    );
    return { mods: recipes.flat() };
  });
  const revertMod = Effect.fn("CustomApps.revertMod")(function* (appId: string, commitSha: string) {
    yield* decodeRevertMod({ appId, commitSha }).pipe(
      Effect.mapError(
        (cause) =>
          new CustomAppError({
            operation: "revert mod",
            reason: "invalid_input",
            cause,
          }),
      ),
    );
    const record = yield* requireRecord(appId);
    yield* checkBranch(appId, record.branch);
    const path = worktree(appId);
    const unresolved = yield* conflicts(appId);
    if (unresolved.length) {
      yield* save({
        ...state.apps,
        [appId]: { ...record, conflicts: unresolved },
      });
      return { conflicts: unresolved };
    }
    if ((yield* git(["status", "--porcelain"], path, "read worktree status")).stdout.trim())
      return yield* new CustomAppError({
        operation: "revert mod",
        reason: "dirty",
      });
    const target = yield* removal(appId, commitSha);
    const reverted = yield* git(
      ["revert", "--no-commit", target.sha],
      path,
      "revert mod commit",
      [0, 1],
    );
    if (reverted.code !== 0) {
      const paths = yield* conflicts(appId);
      if (paths.length) {
        yield* save({
          ...state.apps,
          [appId]: { ...record, conflicts: paths },
        });
        return { conflicts: paths };
      }
      return yield* new CustomAppError({
        operation: "revert mod",
        reason: "command",
        cause: reverted,
      });
    }
    yield* git(["commit", "-m", `Remove mod\n\n${target.body}`], path, "commit mod removal");
    yield* refreshInstalledMods(appId);
    return { conflicts: [], record: yield* saveLocalCommit(appId, record) };
  }, lock.withPermit);
  // The app's own commits are its versions. Upstream merges are not shown.
  const checkpointLog = Effect.fn("CustomApps.checkpointLog")(function* (appId: string) {
    const result = yield* git(
      [
        "log",
        "--no-merges",
        "--max-count=50",
        "--format=%H%x1f%ct%x1f%s%x1e",
        `origin/${PROD_BRANCH}..HEAD`,
      ],
      worktree(appId),
      "read checkpoints",
    );
    return result.stdout.split("\u001e").flatMap((entry) => {
      const [id = "", at = "", subject = ""] = entry.trim().split("\u001f");
      if (!/^[0-9a-f]{40}$/.test(id)) return [];
      const title = subject.replace(/^custom\([^)]*\):\s*/, "").trim() || "Saved changes";
      return [{ id, at: Number(at), title }];
    });
  });
  const checkpoints = Effect.fn("CustomApps.checkpoints")(function* (appId: string) {
    yield* requireRecord(appId);
    const entries = yield* checkpointLog(appId);
    const status = yield* git(["status", "--porcelain"], worktree(appId), "read worktree status");
    return {
      dirty: status.stdout.trim().length > 0,
      checkpoints: [
        ...entries.map((entry, index) => ({ ...entry, current: index === 0 })),
        { id: "original", title: "Original", current: entries.length === 0 },
      ],
    };
  }, lock.withPermit);
  // Restoring only adds commits: unsaved edits are committed first, then the target's files are
  // committed on top. User data lives outside the worktree and is never touched.
  const restoreCheckpoint = Effect.fn("CustomApps.restoreCheckpoint")(function* (
    appId: string,
    checkpointId: string,
  ) {
    const operation = "restore checkpoint";
    yield* decodeRestoreCheckpoint({ appId, checkpointId }).pipe(
      Effect.mapError((cause) => new CustomAppError({ operation, reason: "invalid_input", cause })),
    );
    const record = yield* requireRecord(appId);
    yield* checkBranch(appId, record.branch);
    const path = worktree(appId);
    const unresolved = yield* conflicts(appId);
    if (unresolved.length) {
      yield* save({ ...state.apps, [appId]: { ...record, conflicts: unresolved } });
      return { conflicts: unresolved };
    }
    const base = (yield* git(
      ["merge-base", `origin/${PROD_BRANCH}`, "HEAD"],
      path,
      "read app base",
    )).stdout.trim();
    const target =
      checkpointId === "original"
        ? { id: base, title: "Original" }
        : (yield* checkpointLog(appId)).find((entry) => entry.id === checkpointId);
    if (!target) return yield* new CustomAppError({ operation, reason: "invalid_input" });
    if ((yield* git(["status", "--porcelain"], path, "read worktree status")).stdout.trim()) {
      yield* git(["add", "--all"], path, "stage changes");
      yield* git(
        ["commit", "-m", buildCustomCommitMessage(appId, `Before restoring ${target.title}`)],
        path,
        "save unsaved changes",
      );
    }
    const targetBase = (yield* git(
      ["merge-base", `origin/${PROD_BRANCH}`, target.id],
      path,
      "read version base",
    )).stdout.trim();
    let tree = (yield* git(
      ["rev-parse", `${target.id}^{tree}`],
      path,
      "read version",
    )).stdout.trim();
    if (targetBase !== base) {
      // The version predates an upstream merge: lay its own changes onto the current upstream.
      const merged = yield* git(
        [
          "merge-tree",
          "--write-tree",
          "--name-only",
          "--no-messages",
          `--merge-base=${targetBase}`,
          base,
          target.id,
        ],
        path,
        "replay version",
        [0, 1],
      );
      const [result = "", ...paths] = merged.stdout.trim().split("\n");
      if (merged.code !== 0) return { conflicts: paths.filter(Boolean) };
      tree = result.trim();
    }
    const head = (yield* git(["rev-parse", "HEAD^{tree}"], path, "read commit")).stdout.trim();
    if (tree !== head) {
      yield* git(["read-tree", "--reset", "-u", tree], path, "restore version");
      yield* git(
        [
          "commit",
          "-m",
          buildCustomCommitMessage(appId, `Restored: ${target.title}`),
          "--trailer",
          `Restored-To: ${checkpointId === "original" ? "original" : target.id}`,
        ],
        path,
        "commit restored version",
      );
    }
    yield* refreshInstalledMods(appId);
    return { conflicts: [], record: yield* saveLocalCommit(appId, record) };
  }, lock.withPermit);
  const select = Effect.fn("CustomApps.select")(function* (appId: string, mode: "custom" | "prod") {
    const record = yield* requireRecord(appId);
    if (mode === "custom" && usesLabs(appId)) yield* requireLabsAccess("select");
    const previewMode = record.previewMode ?? defaultPreviewMode(appId);
    if (mode === "custom" && previews.running().get(appId)?.mode !== previewMode) {
      if (record.build.state !== "success") {
        return yield* new CustomAppError({
          operation: "select",
          reason: "build_not_ready",
        });
      }
      const path = worktree(appId);
      if (!(yield* io("read", fs.exists(path)))) {
        return yield* new CustomAppError({
          operation: "select",
          reason: "build_not_ready",
        });
      }
      yield* ensureLocalPreviewUnlocked(appId, path, join(path, "templates", appId), previewMode);
    }
    yield* save({
      ...state.apps,
      [appId]: { ...record, mode, autoSelect: mode === "custom" },
    });
    yield* emit();
    return snapshot(state).apps[appId]!;
  }, lock.withPermit);
  const resync = Effect.fn("CustomApps.resync")(function* (appId: string) {
    const record = yield* requireRecord(appId);
    if (usesLabs(appId)) yield* requireLabsAccess("resync");
    yield* checkBranch(appId, record.branch);
    const path = worktree(appId);
    const unresolved = yield* conflicts(appId);
    if (unresolved.length) {
      yield* save({
        ...state.apps,
        [appId]: { ...record, conflicts: unresolved },
      });
      return { conflicts: unresolved };
    }
    if ((yield* git(["status", "--porcelain"], path, "read worktree status")).stdout.trim())
      return yield* new CustomAppError({
        operation: "resync",
        reason: "dirty",
      });
    yield* fetchProd(sourceOf(appId));
    const merged = yield* git(
      ["merge", "--no-edit", `origin/${PROD_BRANCH}`],
      path,
      "merge prod",
      [0, 1],
    );
    if (merged.code !== 0) {
      const paths = yield* conflicts(appId);
      if (paths.length) {
        yield* save({
          ...state.apps,
          [appId]: { ...record, conflicts: paths },
        });
        return { conflicts: paths };
      }
      return yield* new CustomAppError({
        operation: "merge prod",
        reason: "command",
        cause: merged,
      });
    }
    yield* refreshInstalledMods(appId);
    return { conflicts: [], record: yield* saveLocalCommit(appId, record) };
  }, lock.withPermit);
  // The branch a share worktree has checked out: undefined when the folder isn't a worktree git
  // can read, and empty when HEAD is detached.
  const shareHead = Effect.fn("CustomApps.shareHead")(function* (path: string) {
    if (!(yield* io("read", fs.exists(join(path, ".git"))))) return undefined;
    const head = yield* git(
      ["symbolic-ref", "--quiet", "--short", "HEAD"],
      path,
      "read share branch",
      [0, 1, 128],
    );
    return head.code === 128 ? undefined : head.code === 0 ? head.stdout.trim() : "";
  });
  // A share draft holds the user's recipe until a remote has it: uncommitted edits, or a branch
  // tip that no remote-tracking ref holds. A worktree that's detached or on another branch is left
  // alone. Without a record, the worktree's branch names the draft.
  const readShare = Effect.fn("CustomApps.readShare")(function* (
    appId: string,
    customBranch: string | undefined,
  ) {
    yield* load();
    const { clone } = sourceOf(appId);
    const path = shareWorktree(appId);
    const head = yield* shareHead(path);
    const branch = customBranch
      ? shareBranch(customBranch)
      : head?.startsWith("mod/")
        ? head
        : undefined;
    const found = branch
      ? yield* git(
          ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
          clone,
          "find share branch",
          [0, 1],
        )
      : undefined;
    const tip = found?.code === 0 ? found.stdout.trim() : undefined;
    if (head === undefined && tip === undefined) return undefined;
    const draft = { path, ...(branch ? { branch } : {}) };
    const elsewhere = head !== undefined && head !== branch;
    const dirty =
      head === branch &&
      (yield* git(["status", "--porcelain"], path, "read share draft")).stdout.trim() !== "";
    const unpushed =
      tip !== undefined &&
      (yield* git(
        ["rev-list", "--count", tip, "--not", "--remotes"],
        clone,
        "read share draft",
      )).stdout.trim() !== "0";
    return {
      draft,
      checkedOut: head !== undefined,
      tip,
      keep: elsewhere || dirty || unpushed,
    };
  });
  // Removes only what readShare found: an unforced remove refuses files written since, and the
  // branch goes only while its tip is still the commit readShare found on a remote.
  const removeShare = Effect.fn("CustomApps.removeShare")(function* (
    appId: string,
    share: {
      readonly draft: { readonly path: string; readonly branch?: string };
      readonly checkedOut: boolean;
      readonly tip: string | undefined;
    },
  ) {
    const { clone } = sourceOf(appId);
    if (share.checkedOut) {
      yield* git(["worktree", "remove", share.draft.path], clone, "remove share worktree");
    }
    if (share.tip && share.draft.branch) {
      yield* git(
        ["update-ref", "-d", `refs/heads/${share.draft.branch}`, share.tip],
        clone,
        "delete share branch",
      );
    }
  });
  const revert = Effect.fn("CustomApps.revert")(function* (appId: string) {
    yield* validate(appId);
    yield* load();
    const { clone } = sourceOf(appId);
    const record = recordFor(appId);
    const path = worktree(appId);
    // Both worktrees are read before anything is removed, so a failed read changes nothing.
    const share = yield* readShare(appId, record?.branch);
    const checkedOut = yield* io("read", fs.exists(path));
    const local = record
      ? yield* git(
          ["show-ref", "--verify", "--quiet", `refs/heads/${record.branch}`],
          clone,
          "find local branch",
          [0, 1],
        )
      : undefined;
    yield* previews.stop(appId);
    yield* io(
      "remove dependency marker",
      fs.remove(join(root, `${appId}.dependencies`), { force: true }),
    );
    yield* io(
      "remove local server data",
      fs.remove(localServerData(appId), { recursive: true, force: true }),
    );
    yield* emit();
    if (record) {
      yield* save({
        ...state.apps,
        [appId]: { ...record, mode: "prod", autoSelect: false },
      });
      if (checkedOut) yield* git(["worktree", "remove", "--force", path], clone, "remove worktree");
      if (local?.code === 0) {
        yield* git(["branch", "-D", record.branch], clone, "delete local branch");
      }
      const apps = { ...state.apps };
      delete apps[appId];
      installedModsByApp.delete(appId);
      yield* save(apps);
    }
    // The app is reverted by now; a share cleanup that fails only leaves the draft.
    if (!share) return { appId };
    const kept = { appId, shareDraft: share.draft };
    if (share.keep) return kept;
    return yield* removeShare(appId, share).pipe(
      Effect.as({ appId }),
      Effect.catch((error) =>
        Effect.logWarning("Kept a share draft that changed during revert", {
          error,
        }).pipe(Effect.as(kept)),
      ),
    );
  }, lock.withPermit);
  const prepare = Effect.fn("CustomApps.prepare")(function* (
    appId: string,
    requestedMode?: CustomAppPreviewMode,
    presentation: PreviewPresentation = "show",
  ) {
    const result = yield* forkUnlocked(appId);
    const current = yield* requireRecord(appId);
    const visibleMode = current.mode === "custom" ? previews.running().get(appId)?.mode : undefined;
    // Starting the dev server says nothing about whether the edit or even its
    // first render is ready. Keep the current pane live while the agent works.
    const background = presentation === "background";
    const previewMode =
      requestedMode ??
      (background ? visibleMode : current.previewMode) ??
      defaultPreviewMode(appId);
    const show = !background || visibleMode === previewMode;
    yield* Effect.gen(function* () {
      yield* ensureLocalPreviewUnlocked(appId, result.path, result.appPath, previewMode);
      const { previewMode: _, ...record } = yield* requireRecord(appId);
      yield* refreshInstalledMods(appId);
      yield* save({
        ...state.apps,
        [appId]: {
          ...record,
          mode: show ? "custom" : "prod",
          autoSelect: show,
          // Labs is the default only for Labs apps; a public app prepared on Labs must say so, or
          // the snapshot compares its runner against local-server and shows no preview.
          ...(previewMode === "local-server" || !usesLabs(appId) ? { previewMode } : {}),
        },
      });
    }).pipe(
      // Never leave a runner whose server differs from the mode the saved record names.
      Effect.onError(() =>
        previews.running().get(appId)?.mode ===
        (recordFor(appId)?.previewMode ?? defaultPreviewMode(appId))
          ? Effect.void
          : previews.stop(appId),
      ),
    );
    yield* emit();
    return { ...result, record: snapshot(state).apps[appId]! };
  }, lock.withPermit);
  const requireMod = (
    mods: ReadonlyArray<CuratedModRecipe>,
    appId: string,
    modId: string,
  ): Effect.Effect<CuratedModRecipe, CustomAppError> => {
    const recipe = mods.find((mod) => mod.id === modId);
    if (!recipe)
      return Effect.fail(new CustomAppError({ operation: "install mod", reason: "unknown_mod" }));
    if (recipe.app !== appId)
      return Effect.fail(new CustomAppError({ operation: "install mod", reason: "wrong_app" }));
    return Effect.succeed(recipe);
  };
  const installMod = Effect.fn("CustomApps.installMod")(function* (
    appId: string,
    modId: string,
    presentation?: PreviewPresentation,
  ) {
    yield* decodeInstallMod({ appId, modId }).pipe(
      Effect.mapError(
        (cause) =>
          new CustomAppError({
            operation: "install mod",
            reason: "invalid_input",
            cause,
          }),
      ),
    );
    // One read of labs main checks the id and names the trailer's commit before anything forks,
    // so a mistyped id never forks the app and a mod newer than the bundled list still installs.
    const source = yield* ensureClone(appId, "install mod");
    const catalog = yield* refreshCatalog(source);
    if (!catalog)
      return yield* new CustomAppError({
        operation: "read labs main",
        reason: "command",
      });
    const mod = yield* requireMod(catalog.mods, appId, modId);
    const revision = (yield* git(
      [
        "log",
        "-1",
        "--format=%h",
        catalog.revision,
        "--",
        source.labs ? `mods/${modId}` : `templates/${appId}/mods/${modId}`,
      ],
      source.clone,
      "read mod revision",
    )).stdout.trim();
    const prepared = yield* prepare(appId, undefined, presentation);
    return { ...prepared, mod, modTrailer: `${modId}@${revision}` };
  });
  // The custom branch never leaves this desktop, so a recipe shared with Labs is drafted on its
  // own branch from labs main. A ready share worktree is returned as is, keeping the draft, and a
  // setup cut short is finished without resetting the branch.
  const shareMod = Effect.fn("CustomApps.shareMod")(function* (appId: string) {
    const record = yield* requireRecord(appId);
    yield* checkBranch(appId, record.branch);
    const source = sourceOf(appId);
    const { clone } = source;
    const path = shareWorktree(appId);
    const branch = shareBranch(record.branch);
    const result = { path, branch, sourcePath: worktree(appId) };
    let head = yield* shareHead(path);
    if (head === undefined) {
      // A share folder deleted by hand stays registered, which blocks adding it again.
      yield* git(["worktree", "prune"], clone, "prune worktrees");
      const existing =
        (yield* git(
          ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
          clone,
          "find share branch",
          [0, 1],
        )).code === 0;
      if (!existing) yield* fetchProd(source);
      yield* git(
        existing
          ? ["worktree", "add", "--no-checkout", path, branch]
          : // Without an upstream the branch doesn't name labs main; pushes need a refspec anyway.
            [
              "worktree",
              "add",
              "--no-checkout",
              "--no-track",
              "-b",
              branch,
              path,
              `origin/${PROD_BRANCH}`,
            ],
        clone,
        "create share worktree",
      );
      head = branch;
    }
    if (head !== branch) {
      return yield* new CustomAppError({
        operation: "share mod",
        reason: "command",
        detail: `${path} is not on ${branch}.`,
      });
    }
    const ready = yield* Effect.forEach(
      source.labs ? SHARE_READY : [`templates/${appId}/mods`],
      (file) => io("read", fs.exists(join(path, file))),
    );
    if (ready.every(Boolean)) return result;
    yield* git(
      [
        "sparse-checkout",
        "set",
        "--cone",
        ...(source.labs ? SHARE_CHECKOUT : publicShareCheckout(appId)),
      ],
      path,
      "limit checkout",
    );
    yield* git(["checkout", branch], path, "check out share branch");
    return result;
  }, lock.withPermit);
  const stop = Effect.fn("CustomApps.stop")(function* (appId: string) {
    const record = yield* requireRecord(appId);
    yield* previews.stop(appId);
    yield* save({
      ...state.apps,
      [appId]: { ...record, mode: "prod", autoSelect: false },
    });
    yield* emit();
    return snapshot(state).apps[appId]!;
  }, lock.withPermit);
  yield* emit();
  yield* previews.changes.pipe(
    Stream.runForEach(() =>
      emit().pipe(
        lock.withPermit,
        // One failed write must not end this subscription; the next change writes again.
        Effect.catchTags({
          CustomAppError: (error) =>
            Effect.logWarning("Failed to write the local preview registry", error),
        }),
      ),
    ),
    Effect.forkIn(scope),
  );
  yield* Effect.addFinalizer(() =>
    io(
      "remove preview registry",
      fs.remove(join(root, "local-previews.json"), { force: true }),
    ).pipe(Effect.orDie),
  );
  return CustomApps.of({
    status,
    fork: withEditing(fork),
    githubAuth: githubAuth(),
    githubSignIn: requireEditing.pipe(Effect.andThen(githubSignIn())),
    prepare: withEditing(prepare),
    stop,
    publish: withEditing(publish),
    saveMod: withEditing(saveMod),
    transferMod: withEditing(transferMod),
    listMods,
    installMod: withEditing(installMod),
    revertMod: withEditing(revertMod),
    checkpoints,
    restoreCheckpoint: withEditing(restoreCheckpoint),
    select: withEditing(select),
    resync: withEditing(resync),
    revert: withEditing(revert),
    shareMod: withEditing(shareMod),
    changes: Stream.unwrap(
      load().pipe(lock.withPermit, Effect.as(SubscriptionRef.changes(snapshots))),
    ),
  });
});

export const layer = Layer.effect(CustomApps, make);

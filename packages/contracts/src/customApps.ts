import * as Schema from "effect/Schema";

export const CustomAppId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  Schema.isMaxLength(80),
);
/**
 * Apps forked from the public agent-native repo (`templates/<id>`), with no GitHub sign-in. Add an id
 * once its template exists there; other ids use Labs. A record with no `source` stays on Labs.
 */
export const PUBLIC_CUSTOM_APP_IDS: readonly string[] = ["design", "clips"];
export const customAppUsesLabs = (
  appId: string,
  record?: { readonly source?: "labs" | "public" },
): boolean => (record ? record.source !== "public" : !PUBLIC_CUSTOM_APP_IDS.includes(appId));
export const CustomAppModTrailer = Schema.String.check(
  Schema.isPattern(/^[a-z0-9-]+(?:\/[a-z0-9-]+)?(?:@[A-Za-z0-9._-]+)?$/),
  Schema.isMaxLength(120),
);
export const CustomAppMode = Schema.Literals(["custom", "prod"]);
/**
 * Where a custom app's local preview gets its server: `labs` proxies server requests to labs with
 * the person's session; `local-server` runs the app's own server with a local database. A new app
 * starts in `labs`, and a prepare that omits the mode keeps the stored one.
 */
export const CustomAppPreviewMode = Schema.Literals(["labs", "local-server"]);
export type CustomAppPreviewMode = typeof CustomAppPreviewMode.Type;
export const CustomAppLocalPreview = Schema.Struct({
  url: Schema.String,
  mode: CustomAppPreviewMode,
});
export type CustomAppLocalPreview = typeof CustomAppLocalPreview.Type;
/** Running previews the desktop shell may load; a bare URL is an older entry for a labs preview. */
export const CustomAppLocalPreviewRegistry = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, CustomAppLocalPreview]),
);
export const CustomAppBuild = Schema.Struct({
  sha: Schema.String,
  state: Schema.Literals(["pending", "success", "failure", "none"]),
  targetUrl: Schema.optionalKey(Schema.String),
  updatedAt: Schema.String,
});
export const InstalledMod = Schema.Struct({
  id: Schema.String,
  commitSha: Schema.String,
  subject: Schema.String,
  appliedAt: Schema.String,
});
export type InstalledMod = typeof InstalledMod.Type;
export const CuratedModRecipe = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  tagline: Schema.String,
  app: CustomAppId,
  authorName: Schema.String,
  authorGithub: Schema.String,
  version: Schema.String,
  previewKind: Schema.String,
  modMd: Schema.String,
});
export type CuratedModRecipe = typeof CuratedModRecipe.Type;
export const CustomAppRecord = Schema.Struct({
  branch: Schema.String,
  url: Schema.String,
  deployedUrl: Schema.optionalKey(Schema.String),
  mode: CustomAppMode,
  build: CustomAppBuild,
  conflicts: Schema.optionalKey(Schema.Array(Schema.String)),
  localPreview: Schema.optionalKey(Schema.Struct({ url: Schema.String })),
  previewMode: Schema.optionalKey(CustomAppPreviewMode),
  /** Which repository the app was forked from; a record without it was forked from Labs. */
  source: Schema.optionalKey(Schema.Literals(["labs", "public"])),
  installedMods: Schema.optionalKey(Schema.Array(InstalledMod)),
});
export type CustomAppRecord = typeof CustomAppRecord.Type;
export const CustomAppInput = Schema.Struct({ appId: CustomAppId });
export const CustomAppPrepareInput = Schema.Struct({
  appId: CustomAppId,
  previewMode: Schema.optionalKey(CustomAppPreviewMode),
});
export const CustomAppStatusInput = Schema.Struct({
  appId: Schema.optionalKey(CustomAppId),
});
export const CustomAppStatusResult = Schema.Struct({
  apps: Schema.Record(CustomAppId, CustomAppRecord),
});
export type CustomAppStatusResult = typeof CustomAppStatusResult.Type;
export const CustomAppModsListInput = Schema.Struct({
  appId: Schema.optionalKey(CustomAppId),
});
export const CustomAppModsListResult = Schema.Struct({
  mods: Schema.Array(CuratedModRecipe),
});
export type CustomAppModsListResult = typeof CustomAppModsListResult.Type;
export const CustomAppRevertModInput = Schema.Struct({
  appId: CustomAppId,
  commitSha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,40}$/)),
});
export const CustomAppRevertModResult = Schema.Struct({
  conflicts: Schema.Array(Schema.String),
  record: Schema.optionalKey(CustomAppRecord),
});
export type CustomAppRevertModResult = typeof CustomAppRevertModResult.Type;
export const CustomAppCheckpointsInput = Schema.Struct({ appId: CustomAppId });
export const CustomAppCheckpoint = Schema.Struct({
  /** A commit on the app's branch, or "original" for where it started. */
  id: Schema.String,
  title: Schema.String,
  /** Seconds since the epoch. */
  at: Schema.optionalKey(Schema.Number),
  current: Schema.Boolean,
});
export type CustomAppCheckpoint = typeof CustomAppCheckpoint.Type;
export const CustomAppCheckpointsResult = Schema.Struct({
  checkpoints: Schema.Array(CustomAppCheckpoint),
  dirty: Schema.Boolean,
});
export type CustomAppCheckpointsResult = typeof CustomAppCheckpointsResult.Type;
export const CustomAppRestoreCheckpointInput = Schema.Struct({
  appId: CustomAppId,
  checkpointId: Schema.String.check(Schema.isPattern(/^(?:original|[0-9a-f]{40})$/)),
});
export const CustomAppForkResult = Schema.Struct({
  path: Schema.String,
  appPath: Schema.String,
  branch: Schema.String,
});
export type CustomAppForkResult = typeof CustomAppForkResult.Type;
export const CustomAppPrepareResult = Schema.Struct({
  ...CustomAppForkResult.fields,
  record: CustomAppRecord,
});
export type CustomAppPrepareResult = typeof CustomAppPrepareResult.Type;
export const CustomAppInstallModInput = Schema.Struct({
  appId: CustomAppId,
  modId: CustomAppId,
});
export const CustomAppInstallModResult = Schema.Struct({
  ...CustomAppPrepareResult.fields,
  mod: CuratedModRecipe,
  modTrailer: CustomAppModTrailer,
});
export type CustomAppInstallModResult = typeof CustomAppInstallModResult.Type;
export const CustomAppShareModResult = Schema.Struct({
  path: Schema.String,
  branch: Schema.String,
  sourcePath: Schema.String,
});
export type CustomAppShareModResult = typeof CustomAppShareModResult.Type;
const CustomAppSummary = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(200),
  // Keep the commit subject separate from Git trailers on every write path.
  Schema.makeFilter((value: string) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)),
);
export const CustomAppPublishInput = Schema.Struct({
  appId: CustomAppId,
  summary: CustomAppSummary,
  modTrailer: Schema.optionalKey(CustomAppModTrailer),
});
const ModReviewRevision = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
export const CustomAppSaveModInput = Schema.Struct({
  appId: CustomAppId,
  confirm: Schema.optionalKey(
    Schema.Struct({ revision: ModReviewRevision, summary: CustomAppSummary }),
  ),
});
export type CustomAppSaveModInput = typeof CustomAppSaveModInput.Type;
export const CustomAppSaveModResult = Schema.Union([
  Schema.TaggedStruct("Review", {
    revision: ModReviewRevision,
    files: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("Saved", { record: CustomAppRecord }),
]);
export type CustomAppSaveModResult = typeof CustomAppSaveModResult.Type;
export const CUSTOM_APP_MOD_MAX_BYTES = 1024 * 1024;
const ModContents = Schema.String.check(Schema.isMaxLength(CUSTOM_APP_MOD_MAX_BYTES));
/** One thing a sender wrote or a scan found, kept short enough to show on a review screen. */
const modLine = (max: number) =>
  Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(max));
const modList = Schema.Array(modLine(280)).check(Schema.isMaxLength(12));
const CUSTOM_APP_MOD_SCREENSHOT_MAX_CHARS = 150_000;
const CUSTOM_APP_MOD_SCREENSHOT_MAX_COUNT = 3;
const ModScreenshot = Schema.String.check(
  Schema.isPattern(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/),
  Schema.isMaxLength(CUSTOM_APP_MOD_SCREENSHOT_MAX_CHARS),
);
/** What the sender tells a recipient. Travels inside the package so the intent is never lost. */
const modDescription = {
  /** One line: what this mod does for the person using the app. */
  intent: modLine(280),
  context: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000))),
  /** Self-declared and unverified; the recipient is told so. */
  author: Schema.optionalKey(modLine(80)),
  screenshots: Schema.optionalKey(
    Schema.Array(ModScreenshot).check(Schema.isMaxLength(CUSTOM_APP_MOD_SCREENSHOT_MAX_COUNT)),
  ),
  /** Portable adaptation intent: lets an agent re-apply the mod when the app has moved on. */
  goal: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
  examples: Schema.optionalKey(modList),
  preservedBehaviors: Schema.optionalKey(modList),
  surfaces: Schema.optionalKey(modList),
  changes: Schema.optionalKey(modList),
  /** Descriptive only. Never executed. */
  acceptanceChecks: Schema.optionalKey(modList),
};
export const CustomAppModDescription = Schema.Struct(modDescription);
export type CustomAppModDescription = typeof CustomAppModDescription.Type;
export const CustomAppModDetails = Schema.Struct({
  ...modDescription,
  sharedAt: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/)),
  /** The commit the sender's mod was made on top of. */
  baseCommit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/))),
});
export type CustomAppModDetails = typeof CustomAppModDetails.Type;
/** Where something sensitive sits, never what it is. */
export const CustomAppModPrivacyFinding = Schema.Struct({
  kind: Schema.String,
  file: Schema.String,
  line: Schema.Number,
});
export const CustomAppModPrivacy = Schema.Struct({
  blocking: Schema.Array(CustomAppModPrivacyFinding),
  warnings: Schema.Array(CustomAppModPrivacyFinding),
});
export type CustomAppModPrivacy = typeof CustomAppModPrivacy.Type;
export const CustomAppTransferModInput = Schema.Union([
  Schema.TaggedStruct("Export", {
    appId: CustomAppId,
    commitSha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/)),
    details: CustomAppModDescription,
    /** Consent: the revision of the Preview the sender just read. Without it nothing leaves. */
    confirm: Schema.optionalKey(Schema.Struct({ revision: ModReviewRevision })),
  }),
  Schema.TaggedStruct("Import", {
    appId: CustomAppId,
    contents: ModContents,
    confirm: Schema.optionalKey(Schema.Struct({ revision: ModReviewRevision })),
  }),
]);
export type CustomAppTransferModInput = typeof CustomAppTransferModInput.Type;
const modPreview = {
  name: CustomAppSummary,
  patch: ModContents,
  files: Schema.Array(Schema.String),
  version: ModReviewRevision,
  details: Schema.optionalKey(CustomAppModDetails),
  privacy: CustomAppModPrivacy,
};
export const CustomAppTransferModResult = Schema.Union([
  Schema.TaggedStruct("Preview", { ...modPreview, revision: ModReviewRevision }),
  Schema.TaggedStruct("Exported", { ...modPreview, contents: ModContents }),
  Schema.TaggedStruct("Review", {
    ...modPreview,
    revision: ModReviewRevision,
    /** Files where the mod no longer applies to this app. Installing is refused while present. */
    conflict: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.TaggedStruct("Installed", { record: CustomAppRecord }),
]);
export type CustomAppTransferModResult = typeof CustomAppTransferModResult.Type;
export const CustomAppSelectInput = Schema.Struct({
  appId: CustomAppId,
  mode: CustomAppMode,
});
export const CustomAppResyncResult = Schema.Struct({
  conflicts: Schema.Array(Schema.String),
  record: Schema.optionalKey(CustomAppRecord),
});
export type CustomAppResyncResult = typeof CustomAppResyncResult.Type;
/** A Share as mod draft: its worktree path, and its branch when revert could tell which. */
export const CustomAppShareDraft = Schema.Struct({
  path: Schema.String,
  branch: Schema.optionalKey(Schema.String),
});
export const CustomAppRevertResult = Schema.Struct({
  appId: CustomAppId,
  /** A share draft revert left in place: it holds work no remote has, or was changed mid-revert. */
  shareDraft: Schema.optionalKey(CustomAppShareDraft),
});
export type CustomAppRevertResult = typeof CustomAppRevertResult.Type;
export const CustomAppGithubAuth = Schema.Struct({
  signedIn: Schema.Boolean,
  labsAccess: Schema.optionalKey(Schema.Literals(["allowed", "denied"])),
  host: Schema.String,
  login: Schema.optionalKey(Schema.String),
});
export type CustomAppGithubAuth = typeof CustomAppGithubAuth.Type;
export const CustomAppGithubSignIn = Schema.Struct({
  code: Schema.String,
  url: Schema.String,
});
export type CustomAppGithubSignIn = typeof CustomAppGithubSignIn.Type;
const CUSTOM_APP_SIGN_IN_PROMPT = "Sign in to GitHub to make your own version";

export class CustomAppError extends Schema.TaggedError<CustomAppError>()("CustomAppError", {
  operation: Schema.String,
  reason: Schema.Literals([
    "io",
    "command",
    "invalid_input",
    "not_forked",
    "dirty",
    "mod_changed",
    "mod_scope",
    "conflicts",
    "build_not_ready",
    "wrong_branch",
    "github_not_signed_in",
    "labs_access_denied",
    "unknown_mod",
    "wrong_app",
    "local_editing_disabled",
    "already_installed",
    "mod_conflict",
    "privacy_blocked",
    "app_unavailable",
    "ignored_changes",
  ]),
  cause: Schema.optionalKey(Schema.Defect()),
  /** Last lines of the failed command's output, so the person and agent see the real reason. */
  detail: Schema.optionalKey(Schema.String),
}) {
  override get message(): string {
    switch (this.reason) {
      case "invalid_input":
        return "Use a valid app id and a single-line summary of 1 to 200 characters.";
      case "mod_changed":
        return "The changes no longer match your review. Review them again before saving.";
      case "mod_scope":
        return "Save only this app’s source files. Resolve staged changes and other edits separately.";
      case "not_forked":
        return "Fork this app before changing or publishing it.";
      case "dirty":
        return "Commit or publish local changes before resyncing. Publishing requires a clean worktree after committing.";
      case "conflicts":
        return "Resolve and stage all merge conflicts, then publish again.";
      case "build_not_ready":
        return "The custom app has no successful build yet. Check custom_app_status after publishing.";
      case "wrong_branch":
        return "The app worktree is on a different branch. Check out its custom branch before publishing.";
      case "github_not_signed_in":
        return `${CUSTOM_APP_SIGN_IN_PROMPT}. Ask the user to sign in from the app menu; never ask for a token in chat. Retry once they have.`;
      case "labs_access_denied":
        return "You don't have access to the private repository for this app, so you can't customize its code or install mods.";
      case "unknown_mod":
        return "No curated mod has that id. Call custom_app_list_mods to see the recipes.";
      case "local_editing_disabled":
        return "Enable Local app editing in Settings → Labs to change an app on this desktop.";
      case "already_installed":
        return "This mod is already installed. Remove it first to install it again.";
      case "mod_conflict":
        return "This mod no longer fits this version of the app. Nothing was changed. Ask the sender for a new version, or have your agent adapt it from the intent.";
      case "privacy_blocked":
        return this.detail
          ? `This mod contains private data (${this.detail}), so it cannot be shared. Remove it and try again.`
          : "This mod contains private data, so it cannot be shared. Remove it and try again.";
      case "ignored_changes":
        return "This app's folder is excluded from git in this checkout, so its edits can't be saved. Revert the app to start again from the public version.";
      case "app_unavailable":
        return "This app is not available from its source repository yet. Try again later.";
      case "wrong_app":
        return "That mod is for a different app. custom_app_list_mods shows the app each recipe changes.";
      case "command":
        return this.detail
          ? `Custom app ${this.operation} failed: ${this.detail}`
          : `Custom app ${this.operation} failed. Check git/gh authentication, repository access and the worktree; retry without force pushing.`;
      case "io":
        return `Could not ${this.operation} custom app state.`;
    }
  }
}

export const CUSTOM_APPS_WS_METHODS = {
  customAppsPrepare: "customApps.prepare",
  customAppsStop: "customApps.stop",
  customAppsList: "customApps.list",
  customAppsSubscribe: "customApps.subscribe",
  customAppsSelect: "customApps.select",
  customAppsResync: "customApps.resync",
  customAppsRevert: "customApps.revert",
  customAppsPublish: "customApps.publish",
  customAppsSaveMod: "customApps.saveMod",
  customAppsTransferMod: "customApps.transferMod",
  customAppsListMods: "customApps.listMods",
  customAppsRevertMod: "customApps.revertMod",
  customAppsCheckpoints: "customApps.checkpoints",
  customAppsRestoreCheckpoint: "customApps.restoreCheckpoint",
  customAppsGithubAuth: "customApps.githubAuth",
  customAppsGithubSignIn: "customApps.githubSignIn",
} as const;

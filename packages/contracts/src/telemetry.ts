import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const bounded = (maxLength: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(maxLength));
const NonNegativeNumber = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

export const ClientTelemetryEventName = Schema.Literals([
  // Same names the public Agent-Native apps send, so one view covers both. The server sends
  // `pageview` to PostHog as `$pageview`.
  "pageview",
  "app_entered",
  "onboarding.started",
  "onboarding.stage_viewed",
  "onboarding.plan_selected",
  "onboarding.plan_connected",
  "onboarding.plan_failed",
  "onboarding.account_action",
  "onboarding.app_connect_clicked",
  "onboarding.app_connect_failed",
  "onboarding.completed",
  "onboarding.goal_selected",
  "onboarding.app_selected",
  "onboarding.browse_all_clicked",
  "onboarding.first_prompt_sent",
  "onboarding.skipped",
  "desktop.app.install_started",
  "desktop.app.installed",
  "desktop.app.install_cancelled",
  "desktop.app.install_failed",
  "desktop.app.install_unverified",
  "desktop.app.opened",
  "desktop.app.open_failed",
  "desktop.app.pinned",
  "desktop.app.chat_sent",
  "desktop.app.removed",
  "desktop.mod.install_started",
  "desktop.mod.install_finished",
  "desktop.mod.toggled",
  "desktop.mod.batch_applied",
  "desktop.mod.action",
  "desktop.mod.custom_action",
  "desktop.mod.waitlist_submitted",
  "desktop.store.viewed",
  "desktop.store.app_viewed",
  "desktop.store.searched",
  "desktop.publish_app.clicked",
  "desktop.publish_mod.clicked",
  "desktop.publish_app.completed",
  "desktop.publish_mod.completed",
  "desktop.error",
]);
export type ClientTelemetryEventName = typeof ClientTelemetryEventName.Type;

/** Where a human clicked Publish app or Publish mod. Closed so `source` can never carry a name. */
export const PublishIntentEntry = Schema.Literals([
  "my_apps_menu",
  "my_apps_detail",
  "app_chat",
  "mod_history",
  "mod_draft_review",
]);
export type PublishIntentEntry = typeof PublishIntentEntry.Type;

export const StoreTab = Schema.Literals(["discover", "apps", "mods", "community", "installed"]);
export type StoreTab = typeof StoreTab.Type;

/** What a person clicked to reach an app's Store page. */
export const StoreAppViewSource = Schema.Literals([
  "featured",
  "highlight",
  "list",
  "search",
  "related",
  "my_apps",
  "chat",
  "link",
]);
export type StoreAppViewSource = typeof StoreAppViewSource.Type;

/** Which first-run step an install gets after connecting an AI. Sent only for installs in the test. */
export const OnboardingGroup = Schema.Literals(["store", "goals"]);
export type OnboardingGroup = typeof OnboardingGroup.Type;

export const OnboardingGoal = Schema.Literals(["diagram", "photo", "design", "code"]);
export type OnboardingGoal = typeof OnboardingGoal.Type;

/** The apps the goals step can suggest. */
export const OnboardingApp = Schema.Literals([
  "excalidraw",
  "mermaid",
  "drawdb",
  "photocraft",
  "lightcraft",
  "squoosh",
  "figcraft",
  "opendesign",
  "openpencil",
  "code-server",
  "zed",
  "ghostty",
]);
export type OnboardingApp = typeof OnboardingApp.Type;

export const DownloadReason = Schema.Literals([
  "dns",
  "proxy",
  "tls",
  "timeout",
  "offline",
  "connection",
  "http",
  "unknown",
]);
export type DownloadReason = typeof DownloadReason.Type;

export const InstallAttempts = Schema.Literals(["none", "once", "multiple"]);
export const InstallRecovery = Schema.Literals([
  "provider_retry",
  "tool_redirect",
  "reconnect",
  "installer_retry",
]);
export type InstallRecovery = typeof InstallRecovery.Type;

export const ClientTelemetryProperties = Schema.Struct({
  downloadReason: Schema.optionalKey(DownloadReason),
  installAttempts: Schema.optionalKey(InstallAttempts),
  installRecovery: Schema.optionalKey(InstallRecovery),
  route: Schema.optionalKey(bounded(160)),
  stage: Schema.optionalKey(bounded(64)),
  plan: Schema.optionalKey(bounded(32)),
  alreadyConnected: Schema.optionalKey(Schema.Boolean),
  exploredWithoutAi: Schema.optionalKey(Schema.Boolean),
  onboardingGroup: Schema.optionalKey(OnboardingGroup),
  goal: Schema.optionalKey(OnboardingGoal),
  promptEdited: Schema.optionalKey(Schema.Boolean),
  connectedAppsCount: Schema.optionalKey(NonNegativeNumber),
  appId: Schema.optionalKey(bounded(128)),
  appKind: Schema.optionalKey(bounded(32)),
  version: Schema.optionalKey(bounded(64)),
  modId: Schema.optionalKey(bounded(160)),
  modKind: Schema.optionalKey(bounded(32)),
  modCount: Schema.optionalKey(NonNegativeNumber),
  jobKind: Schema.optionalKey(bounded(32)),
  action: Schema.optionalKey(bounded(64)),
  outcome: Schema.optionalKey(bounded(32)),
  source: Schema.optionalKey(bounded(64)),
  storeTab: Schema.optionalKey(StoreTab),
  foundApps: Schema.optionalKey(Schema.Boolean),
  pinned: Schema.optionalKey(Schema.Boolean),
  durationMs: Schema.optionalKey(NonNegativeNumber),
  errorCategory: Schema.optionalKey(bounded(64)),
  errorName: Schema.optionalKey(bounded(64)),
  isChunkError: Schema.optionalKey(Schema.Boolean),
});
export type ClientTelemetryProperties = typeof ClientTelemetryProperties.Type;

/** The shape of an SDK-generated PostHog session id (UUIDv7, lowercase). */
export const REPLAY_SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * The PostHog recorder's own session, sent only while the recorder is capturing. `sessionId` is
 * exactly what `posthog.get_session_id()` returned and `distinctId` what the SDK reports, so the
 * server can drop a pair that belongs to another install or environment. Only the PostHog sink
 * ever receives `sessionId`, never another sink or a property.
 */
export const TelemetryReplaySession = Schema.Struct({
  sessionId: Schema.String.check(Schema.isPattern(REPLAY_SESSION_ID_PATTERN)),
  distinctId: bounded(128),
});
export type TelemetryReplaySession = typeof TelemetryReplaySession.Type;

export const TelemetryTrackInput = Schema.Struct({
  event: ClientTelemetryEventName,
  properties: Schema.optionalKey(ClientTelemetryProperties),
  replaySession: Schema.optionalKey(TelemetryReplaySession),
});
export type TelemetryTrackInput = typeof TelemetryTrackInput.Type;

export const TelemetryTrackResult = Schema.Struct({
  recorded: Schema.Boolean,
});
export type TelemetryTrackResult = typeof TelemetryTrackResult.Type;

/**
 * What the renderer needs to record sessions: the PostHog project key and ingest host, and the
 * install's `distinct_id`. `null` while telemetry is off or no PostHog key is configured, so the
 * server's opt-out and key stay the only source of truth.
 */
export const TelemetryRecordingConfig = Schema.Struct({
  apiKey: TrimmedNonEmptyString,
  host: TrimmedNonEmptyString,
  distinctId: TrimmedNonEmptyString,
});
export type TelemetryRecordingConfig = typeof TelemetryRecordingConfig.Type;

export const TelemetryRecordingConfigResult = Schema.Struct({
  recording: Schema.NullOr(TelemetryRecordingConfig),
});
export type TelemetryRecordingConfigResult = typeof TelemetryRecordingConfigResult.Type;

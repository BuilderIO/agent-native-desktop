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
  "onboarding.skipped",
  "desktop.app.install_started",
  "desktop.app.installed",
  "desktop.app.install_cancelled",
  "desktop.app.install_failed",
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
  "desktop.publish_app.clicked",
  "desktop.publish_mod.clicked",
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

export const ClientTelemetryProperties = Schema.Struct({
  route: Schema.optionalKey(bounded(160)),
  stage: Schema.optionalKey(bounded(64)),
  plan: Schema.optionalKey(bounded(32)),
  alreadyConnected: Schema.optionalKey(Schema.Boolean),
  exploredWithoutAi: Schema.optionalKey(Schema.Boolean),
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
  pinned: Schema.optionalKey(Schema.Boolean),
  durationMs: Schema.optionalKey(NonNegativeNumber),
  errorCategory: Schema.optionalKey(bounded(64)),
  errorName: Schema.optionalKey(bounded(64)),
  isChunkError: Schema.optionalKey(Schema.Boolean),
});
export type ClientTelemetryProperties = typeof ClientTelemetryProperties.Type;

export const TelemetryTrackInput = Schema.Struct({
  event: ClientTelemetryEventName,
  properties: Schema.optionalKey(ClientTelemetryProperties),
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

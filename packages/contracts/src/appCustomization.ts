import * as Schema from "effect/Schema";
import { ProjectId, EnvironmentId, ThreadId } from "./baseSchemas.ts";

export const AppCustomizationInput = Schema.Struct({
  appId: Schema.Literal("mail-2"),
  operation: Schema.Literals(["status", "prepare", "select-thread", "apply", "sync"]),
  sourceRoot: Schema.optional(Schema.String),
  threadId: Schema.optional(ThreadId),
});
export type AppCustomizationInput = typeof AppCustomizationInput.Type;
export const AppCustomizationStatus = Schema.Struct({
  appId: Schema.String,
  phase: Schema.Literals([
    "absent",
    "editing",
    "preparing",
    "installing",
    "building",
    "ready",
    "error",
  ]),
  workspaceRoot: Schema.NullOr(Schema.String),
  editableRoot: Schema.optional(Schema.String),
  threadId: Schema.optional(ThreadId),
  projectId: Schema.NullOr(ProjectId),
  baselineSha: Schema.NullOr(Schema.String),
  sourceRoot: Schema.NullOr(Schema.String),
  artifactPath: Schema.NullOr(Schema.String),
  previousArtifactPath: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  timings: Schema.optional(
    Schema.Struct({
      copyMs: Schema.optional(Schema.Number),
      installMs: Schema.optional(Schema.Number),
      buildMs: Schema.optional(Schema.Number),
    }),
  ),
});
export type AppCustomizationStatus = typeof AppCustomizationStatus.Type;
export class AppCustomizationError extends Schema.TaggedError<AppCustomizationError>()(
  "AppCustomizationError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}
export const AppPresentationInput = Schema.Struct({
  environmentId: EnvironmentId,
  profileId: Schema.String,
  operation: Schema.Literals(["status", "original", "mine"]),
});
export const AppPresentationStatus = Schema.Struct({
  mode: Schema.Literals(["original", "mine"]),
  error: Schema.NullOr(Schema.String),
});
export type AppPresentationStatus = typeof AppPresentationStatus.Type;

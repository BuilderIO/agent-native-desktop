import * as Schema from "effect/Schema";

export const AppShortcutBindingSchema = Schema.Struct({
  appKey: Schema.String,
  accelerator: Schema.NullOr(Schema.String),
});
export type AppShortcutBinding = typeof AppShortcutBindingSchema.Type;
export const AppShortcutConfigSchema = Schema.Struct({
  version: Schema.Literal(1),
  bindings: Schema.Array(AppShortcutBindingSchema),
});
export type AppShortcutConfig = typeof AppShortcutConfigSchema.Type;
export const AppShortcutRowSchema = Schema.Struct({
  appKey: Schema.String,
  appId: Schema.String,
  name: Schema.String,
  workspaceName: Schema.String,
  accelerator: Schema.NullOr(Schema.String),
  status: Schema.Literals([
    "unbound",
    "registered",
    "paused",
    "conflict",
    "unavailable",
    "invalid",
  ]),
  error: Schema.NullOr(Schema.String),
});
export type AppShortcutRow = typeof AppShortcutRowSchema.Type;
export const AppShortcutStateSchema = Schema.Struct({ rows: Schema.Array(AppShortcutRowSchema) });
export type AppShortcutState = typeof AppShortcutStateSchema.Type;
export const AppShortcutSelectionSchema = Schema.Struct({ appKey: Schema.NullOr(Schema.String) });
export const AppShortcutOpenSchema = Schema.Struct({
  requestId: Schema.String,
  appKey: Schema.NullOr(Schema.String),
});
export type AppShortcutOpen = typeof AppShortcutOpenSchema.Type;
export const AppShortcutAckSchema = Schema.Struct({
  requestId: Schema.String,
  appKey: Schema.NullOr(Schema.String),
  opened: Schema.Boolean,
});
export type AppShortcutAck = typeof AppShortcutAckSchema.Type;

export interface AppShortcutsBridge {
  getState(): Promise<AppShortcutState>;
  setBinding(binding: AppShortcutBinding): Promise<AppShortcutState>;
  reportSelection(selection: { appKey: string | null }): Promise<void>;
  acknowledgeOpen(ack: AppShortcutAck): Promise<void>;
  setRecording(active: boolean): Promise<void>;
  onOpen(listener: (request: AppShortcutOpen) => void): () => void;
  onChanged(listener: () => void): () => void;
}

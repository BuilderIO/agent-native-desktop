import * as Schema from "effect/Schema";

export const NATIVE_BRIDGE_VERSION = 1;
export const NATIVE_BRIDGE_TAG = "an-native";
const text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const identifier = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));
const empty = Schema.Struct({});
const id = Schema.Struct({ id: identifier });
const url = Schema.String.check(Schema.isMaxLength(2048));
const NATIVE_STORAGE_MAX_KEY_LENGTH = 256;
export const NATIVE_STORAGE_MAX_VALUE_BYTES = 1024 * 1024;
export const NATIVE_STORAGE_QUOTA_BYTES = 20 * 1024 * 1024;
export const NATIVE_STORAGE_LIST_LIMIT = 1000;
const storageKey = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(NATIVE_STORAGE_MAX_KEY_LENGTH),
);
export const NativeCapability = Schema.Literals([
  "audio",
  "liveActivity",
  "notifications",
  "haptics",
  "device",
  "share",
  "files",
  "storage",
  "lifecycle",
  "backgroundSync",
]);
export type NativeCapability = typeof NativeCapability.Type;
export const NativePermission = Schema.Literals(["prompt", "granted", "denied", "unavailable"]);
export const NativeErrorCode = Schema.Literals([
  "INVALID_REQUEST",
  "UNSUPPORTED_VERSION",
  "FORBIDDEN_ORIGIN",
  "UNSUPPORTED",
  "PERMISSION_DENIED",
  "NOT_FOREGROUND",
  "BUSY",
  "NOT_FOUND",
  "INVALID_STATE",
  "IO_ERROR",
  "TIMEOUT",
  "CANCELLED",
  "VALUE_TOO_LARGE",
  "QUOTA_EXCEEDED",
]);
export type NativeErrorCode = typeof NativeErrorCode.Type;

export const NativeLiveState = Schema.Struct({
  title: text,
  subtitle: Schema.String.check(Schema.isMaxLength(256)),
  startedAt: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  progress: Schema.optional(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
  actions: Schema.Array(Schema.Struct({ title: text, url })).check(Schema.isMaxLength(3)),
});
export type NativeLiveState = typeof NativeLiveState.Type;
export const NativeAudioStatus = Schema.Struct({
  id: Schema.NullOr(identifier),
  state: Schema.Literals([
    "idle",
    "recording",
    "paused",
    "interrupted",
    "recovered",
    "stopped",
    "error",
  ]),
  chunks: Schema.Array(
    Schema.Struct({ id: identifier, bytes: Schema.Number, uploaded: Schema.Boolean }),
  ),
  sampleRate: Schema.Number,
  channels: Schema.Number,
});
export type NativeAudioStatus = typeof NativeAudioStatus.Type;
export const NativeNetworkType = Schema.Literals([
  "wifi",
  "cellular",
  "ethernet",
  "bluetooth",
  "vpn",
  "other",
  "none",
  "unknown",
]);
export type NativeNetworkType = typeof NativeNetworkType.Type;
export const NativeNetwork = Schema.Struct({
  online: Schema.Boolean,
  type: NativeNetworkType,
});
export type NativeNetwork = typeof NativeNetwork.Type;
export const NativeCapabilities = Schema.Struct({
  version: Schema.Literal(1),
  platform: Schema.Literals(["ios", "android", "web"]),
  capabilities: Schema.Record(
    NativeCapability,
    Schema.Struct({
      supported: Schema.Boolean,
      permission: NativePermission,
      limits: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
    }),
  ),
});
export type NativeCapabilities = typeof NativeCapabilities.Type;

export const nativeMethodParams = {
  getCapabilities: empty,
  "permissions.request": Schema.Struct({ capability: NativeCapability }),
  "permissions.revoke": Schema.Struct({ capability: NativeCapability }),
  "events.subscribe": Schema.Struct({ capability: NativeCapability }),
  "events.unsubscribe": Schema.Struct({ capability: NativeCapability }),
  "audio.start": Schema.Struct({
    sampleRate: Schema.Literals([16000, 24000, 44100, 48000]),
    channels: Schema.Literals([1, 2]),
    chunkSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
    upload: Schema.optional(Schema.Struct({ endpoint: url, token: text })),
  }),
  "audio.pause": id,
  "audio.resume": id,
  "audio.stop": id,
  "audio.status": empty,
  "audio.delete": id,
  "liveActivity.start": Schema.Struct({ state: NativeLiveState }),
  "liveActivity.update": Schema.Struct({ id: identifier, state: NativeLiveState }),
  "liveActivity.end": id,
  "notifications.schedule": Schema.Struct({
    title: text,
    body: text,
    seconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86400 })),
  }),
  "notifications.cancel": id,
  "notifications.registerPush": empty,
  "haptics.impact": Schema.Struct({ style: Schema.Literals(["light", "medium", "heavy"]) }),
  "device.status": empty,
  "share.open": Schema.Struct({ text }),
  "files.pick": empty,
  "device.getNetwork": empty,
  "storage.get": Schema.Struct({ key: storageKey }),
  "storage.set": Schema.Struct({
    key: storageKey,
    value: Schema.String.check(Schema.isMaxLength(2 * NATIVE_STORAGE_MAX_VALUE_BYTES)),
  }),
  "storage.delete": Schema.Struct({ key: storageKey }),
  "storage.list": Schema.Struct({
    prefix: Schema.optional(Schema.String.check(Schema.isMaxLength(NATIVE_STORAGE_MAX_KEY_LENGTH))),
  }),
  "backgroundSync.request": Schema.Struct({ tag: identifier }),
} as const;
export type NativeMethod = keyof typeof nativeMethodParams;
export type NativeParams<M extends NativeMethod> = (typeof nativeMethodParams)[M]["Type"];
const done = Schema.Struct({ ok: Schema.Literal(true) });
export const nativeMethodResults = {
  getCapabilities: NativeCapabilities,
  "permissions.request": Schema.Struct({ permission: NativePermission }),
  "permissions.revoke": done,
  "events.subscribe": done,
  "events.unsubscribe": done,
  "audio.start": NativeAudioStatus,
  "audio.pause": NativeAudioStatus,
  "audio.resume": NativeAudioStatus,
  "audio.stop": NativeAudioStatus,
  "audio.status": NativeAudioStatus,
  "audio.delete": done,
  "liveActivity.start": id,
  "liveActivity.update": done,
  "liveActivity.end": done,
  "notifications.schedule": id,
  "notifications.cancel": done,
  "notifications.registerPush": Schema.Struct({
    token: text,
    type: Schema.Literals(["apns", "fcm"]),
  }),
  "haptics.impact": done,
  "device.status": Schema.Struct({
    network: Schema.NullOr(Schema.String),
    appState: Schema.String,
    locked: Schema.NullOr(Schema.Boolean),
    battery: Schema.NullOr(Schema.Number),
  }),
  "share.open": done,
  "files.pick": Schema.Struct({ id: identifier, name: text }),
  "device.getNetwork": NativeNetwork,
  "storage.get": Schema.Struct({ value: Schema.NullOr(Schema.String) }),
  "storage.set": done,
  "storage.delete": done,
  "storage.list": Schema.Struct({
    keys: Schema.Array(Schema.String),
    truncated: Schema.Boolean,
  }),
  "backgroundSync.request": done,
} as const;
export type NativeResult<M extends NativeMethod> = (typeof nativeMethodResults)[M]["Type"];
export type NativeRequest = {
  [M in NativeMethod]: { readonly method: M; readonly params: NativeParams<M> };
}[NativeMethod];
export const NativeEnvelope = Schema.Struct({
  t: Schema.Literal(NATIVE_BRIDGE_TAG),
  version: Schema.Int,
  id: identifier,
  session: identifier,
  method: Schema.String,
  params: Schema.Unknown,
});
export type NativeResponse =
  | {
      readonly t: "an-native";
      readonly version: 1;
      readonly id: string;
      readonly ok: true;
      readonly value: unknown;
    }
  | {
      readonly t: "an-native";
      readonly version: 1;
      readonly id: string;
      readonly ok: false;
      readonly error: { readonly code: NativeErrorCode; readonly message: string };
    };
export type NativeEvent =
  | { readonly capability: "audio"; readonly name: "status"; readonly value: NativeAudioStatus }
  | {
      readonly capability: "lifecycle";
      readonly name: "state";
      readonly value: { readonly state: "foreground" | "background"; readonly appState: string };
    }
  | { readonly capability: "device"; readonly name: "network"; readonly value: NativeNetwork };
export interface NativeBridgeClient {
  readonly version: 1;
  readonly getCapabilities: () => Promise<NativeCapabilities>;
  readonly call: <M extends NativeMethod>(
    method: M,
    params: NativeParams<M>,
  ) => Promise<NativeResult<M>>;
  readonly subscribe: (
    capability: NativeEvent["capability"],
    listener: (event: NativeEvent) => void,
  ) => Promise<() => void>;
}

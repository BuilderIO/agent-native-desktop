import { MeetingIdentityRevokedError } from "./identity.ts";
import {
  isKnownNotificationApplicationId,
  listNotificationApplications,
  type NotificationApplication,
} from "./notification-applications.ts";
import type { MeetingPreferencesV2 } from "./preferences.ts";

export type NotificationPreferencesSnapshot = {
  version: 2;
  scheduledNotifications: boolean;
  detectedNotifications: boolean;
  autoStartDetectedMeetings: boolean;
  silencedAppIds: readonly string[];
  revision: string;
};
export type NotificationPreferencesFailure =
  | "unavailable"
  | "unauthenticated"
  | "revoked"
  | "stale_revision"
  | "invalid_input"
  | "authentication_cancelled"
  | "authentication_unavailable";
export type NotificationPreferencesResult =
  | { status: "ok"; snapshot: NotificationPreferencesSnapshot }
  | { status: NotificationPreferencesFailure };
export class NotificationPreferencesAccessError extends Error {
  readonly status: NotificationPreferencesFailure;
  constructor(status: NotificationPreferencesFailure) {
    super("Meeting notification preferences unavailable");
    this.name = "NotificationPreferencesAccessError";
    this.status = status;
  }
}
type Toggle = "scheduledNotifications" | "detectedNotifications";
type BooleanField = Toggle | "autoStartDetectedMeetings";
export type NotificationPreferencesUpdate = { expectedRevision: string } & (
  | { scheduledNotifications: boolean }
  | { detectedNotifications: boolean }
  | { autoStartDetectedMeetings: boolean }
  | { silencedAppIds: string[] }
);
export type NotificationSettings = {
  read(isCurrent?: () => boolean): Promise<NotificationPreferencesResult>;
  update(
    input: NotificationPreferencesUpdate,
    isCurrent: () => boolean,
  ): Promise<NotificationPreferencesResult>;
};
type Patch = { expectedRevision: string } & (
  | { field: BooleanField; value: boolean }
  | { field: "silencedAppIds"; value: string[] }
);
export type NotificationPreferencesBackend = {
  /** Capture the authenticated owner once; the returned guard revalidates that same owner. */
  authorize(): Promise<() => Promise<void>>;
  /** The controller's existing settings queue also serializes legacy settings writes. */
  transaction<T>(work: () => Promise<T>): Promise<T>;
  read(): { preferences: MeetingPreferencesV2; revision: string };
  /** Atomically saves with validate immediately before commit, then advances the revision. */
  persist(preferences: MeetingPreferencesV2, validate: () => Promise<void>): Promise<void>;
  /** Host policy only. Absence means no protected-toggle policy has been configured. */
  authentication?: {
    required(): boolean;
    authenticate(toggle: Toggle): Promise<"ok" | "cancelled" | "unavailable">;
  };
};
function parsePatch(input: unknown): Patch {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new NotificationPreferencesAccessError("invalid_input");
  const data = input as Record<string, unknown>;
  const keys = Object.keys(data);
  const fields = keys.filter((key) => key !== "expectedRevision");
  if (
    keys.length !== 2 ||
    fields.length !== 1 ||
    typeof data.expectedRevision !== "string" ||
    !data.expectedRevision ||
    data.expectedRevision.length > 256
  )
    throw new NotificationPreferencesAccessError("invalid_input");
  const field = fields[0];
  if (
    field === "scheduledNotifications" ||
    field === "detectedNotifications" ||
    field === "autoStartDetectedMeetings"
  ) {
    if (typeof data[field] === "boolean")
      return { expectedRevision: data.expectedRevision, field, value: data[field] };
  } else if (field === "silencedAppIds") {
    const value = data[field];
    if (
      Array.isArray(value) &&
      value.length <= 100 &&
      value.every(isKnownNotificationApplicationId) &&
      new Set(value).size === value.length
    )
      return { expectedRevision: data.expectedRevision, field, value: [...value] };
  }
  throw new NotificationPreferencesAccessError("invalid_input");
}
function failure(error: unknown): { status: NotificationPreferencesFailure } {
  if (error instanceof NotificationPreferencesAccessError) return { status: error.status };
  if (error instanceof MeetingIdentityRevokedError) return { status: "revoked" };
  return { status: "unavailable" };
}
function snapshot(
  state: ReturnType<NotificationPreferencesBackend["read"]>,
): NotificationPreferencesSnapshot {
  return {
    version: 2,
    scheduledNotifications: state.preferences.scheduledNotifications,
    detectedNotifications: state.preferences.detectedNotifications,
    autoStartDetectedMeetings: state.preferences.autoStartDetectedMeetings,
    silencedAppIds: [...state.preferences.silencedAppIds],
    revision: state.revision,
  };
}
export function createNotificationPreferencesAdapter(backend: NotificationPreferencesBackend) {
  const guard = async (isCurrent: () => boolean) => {
    if (!isCurrent()) throw new NotificationPreferencesAccessError("revoked");
    const owner = await backend.authorize();
    return async () => {
      if (!isCurrent()) throw new NotificationPreferencesAccessError("revoked");
      await owner();
      if (!isCurrent()) throw new NotificationPreferencesAccessError("revoked");
    };
  };
  return {
    async readNotificationPreferences(
      isCurrent: () => boolean = () => true,
    ): Promise<NotificationPreferencesResult> {
      try {
        const validate = await guard(isCurrent);
        return await backend.transaction(async () => {
          await validate();
          const value = snapshot(backend.read());
          await validate();
          return { status: "ok", snapshot: value };
        });
      } catch (error) {
        return failure(error);
      }
    },
    async updateNotificationPreferences(
      input: unknown,
      isCurrent: () => boolean,
    ): Promise<NotificationPreferencesResult> {
      try {
        const patch = parsePatch(input);
        const validate = await guard(isCurrent);
        return await backend.transaction(async () => {
          await validate();
          const before = backend.read();
          if (patch.expectedRevision !== before.revision) return { status: "stale_revision" };
          const previous = before.preferences[patch.field];
          const unchanged =
            patch.field === "silencedAppIds"
              ? JSON.stringify(previous) === JSON.stringify(patch.value)
              : previous === patch.value;
          if (unchanged) {
            await validate();
            return { status: "ok", snapshot: snapshot(before) };
          }
          if (
            (patch.field === "scheduledNotifications" || patch.field === "detectedNotifications") &&
            previous === true &&
            patch.value === false &&
            backend.authentication?.required()
          ) {
            let result: "ok" | "cancelled" | "unavailable";
            try {
              result = await backend.authentication.authenticate(patch.field);
            } catch {
              result = "unavailable";
            }
            await validate();
            if (result !== "ok")
              return {
                status:
                  result === "cancelled"
                    ? "authentication_cancelled"
                    : "authentication_unavailable",
              };
          }
          await validate();
          // Re-read inside the shared queue after authentication. A backend may advance its
          // revision during an external policy prompt; never overwrite that newer state.
          const current = backend.read();
          if (current.revision !== before.revision) return { status: "stale_revision" };
          const next = { ...current.preferences, [patch.field]: patch.value };
          await backend.persist(next, validate);
          await validate();
          return { status: "ok", snapshot: snapshot(backend.read()) };
        });
      } catch (error) {
        return failure(error);
      }
    },
    async listNotificationApplications(
      isCurrent: () => boolean = () => true,
    ): Promise<
      | { status: "ok"; applications: readonly NotificationApplication[] }
      | { status: NotificationPreferencesFailure }
    > {
      try {
        const validate = await guard(isCurrent);
        const applications = listNotificationApplications().map((application) => ({
          ...application,
        }));
        await validate();
        return { status: "ok", applications };
      } catch (error) {
        return failure(error);
      }
    },
  };
}

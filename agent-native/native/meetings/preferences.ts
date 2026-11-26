import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { isKnownNotificationApplicationId } from "./notification-applications.ts";

export const DEFAULT_REMINDER_LEAD_SECONDS = 58;
export const DEFAULT_TRANSCRIPTION_LANGUAGE = "en";
export type MeetingTranscriptionLanguage = "en" | "multi";

export function isMeetingTranscriptionLanguage(
  value: unknown,
): value is MeetingTranscriptionLanguage {
  return value === "en" || value === "multi";
}

export type MeetingPreferences = {
  version: 1;
  autoDetect: boolean;
  notificationLeadSeconds: number;
  systemAudio: boolean;
  transcriptionLanguage: MeetingTranscriptionLanguage;
  /** null uses every available calendar; [] opts out of calendar prompts. */
  calendarIds: string[] | null;
};
export function defaultMeetingPreferences(): MeetingPreferences {
  return {
    version: 1,
    autoDetect: true,
    notificationLeadSeconds: DEFAULT_REMINDER_LEAD_SECONDS,
    systemAudio: true,
    transcriptionLanguage: DEFAULT_TRANSCRIPTION_LANGUAGE,
    calendarIds: null,
  };
}
export function parseMeetingPreferences(
  input: unknown,
  fallbackLanguage: MeetingTranscriptionLanguage = DEFAULT_TRANSCRIPTION_LANGUAGE,
): MeetingPreferences {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid meeting settings");
  const value = input as Record<string, unknown>;
  const { transcriptionLanguage = fallbackLanguage } = value;
  if (
    Object.keys(value).some(
      (key) =>
        ![
          "version",
          "autoDetect",
          "notificationLeadSeconds",
          "systemAudio",
          "transcriptionLanguage",
          "calendarIds",
        ].includes(key),
    ) ||
    value.version !== 1 ||
    typeof value.autoDetect !== "boolean" ||
    typeof value.systemAudio !== "boolean" ||
    !isMeetingTranscriptionLanguage(transcriptionLanguage) ||
    typeof value.notificationLeadSeconds !== "number" ||
    ![0, DEFAULT_REMINDER_LEAD_SECONDS, 60, 300, 600].includes(value.notificationLeadSeconds) ||
    (value.calendarIds !== null &&
      (!Array.isArray(value.calendarIds) ||
        value.calendarIds.length > 100 ||
        !value.calendarIds.every(
          (id) => typeof id === "string" && id.trim().length > 0 && id.length <= 1000,
        ) ||
        new Set(value.calendarIds).size !== value.calendarIds.length))
  )
    throw new Error("Invalid meeting settings");
  return {
    version: 1,
    autoDetect: value.autoDetect,
    notificationLeadSeconds: value.notificationLeadSeconds,
    systemAudio: value.systemAudio,
    transcriptionLanguage,
    calendarIds: value.calendarIds === null ? null : [...(value.calendarIds as string[])],
  };
}
export type MeetingPreferencesV2 = Omit<MeetingPreferences, "version"> & {
  version: 2;
  scheduledNotifications: boolean;
  detectedNotifications: boolean;
  autoStartDetectedMeetings: boolean;
  silencedAppIds: string[];
  speakerTagsDismissedNotes?: string[];
};

function legacyPreferences(input: MeetingPreferencesV2): MeetingPreferences {
  return parseMeetingPreferences({
    version: 1,
    autoDetect: input.autoDetect,
    notificationLeadSeconds: input.notificationLeadSeconds,
    systemAudio: input.systemAudio,
    transcriptionLanguage: input.transcriptionLanguage,
    calendarIds: input.calendarIds,
  });
}

export function migrateMeetingPreferences(input: unknown): MeetingPreferencesV2 {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid meeting settings");
  const value = input as Record<string, unknown>;
  if (value.version === 1) {
    const prior = parseMeetingPreferences(value);
    return {
      ...prior,
      version: 2,
      scheduledNotifications: prior.autoDetect,
      detectedNotifications: prior.autoDetect,
      autoStartDetectedMeetings: false,
      silencedAppIds: [],
    };
  }
  const {
    scheduledNotifications,
    detectedNotifications,
    autoStartDetectedMeetings = false,
    silencedAppIds,
    speakerTagsDismissedNotes,
    ...legacy
  } = value;
  if (
    value.version !== 2 ||
    typeof scheduledNotifications !== "boolean" ||
    typeof detectedNotifications !== "boolean" ||
    typeof autoStartDetectedMeetings !== "boolean" ||
    !Array.isArray(silencedAppIds) ||
    silencedAppIds.length > 100 ||
    !silencedAppIds.every(isKnownNotificationApplicationId) ||
    new Set(silencedAppIds).size !== silencedAppIds.length ||
    (speakerTagsDismissedNotes !== undefined &&
      (!Array.isArray(speakerTagsDismissedNotes) ||
        speakerTagsDismissedNotes.length > 256 ||
        !speakerTagsDismissedNotes.every(
          (id) => typeof id === "string" && id.length > 0 && id.length <= 128,
        )))
  )
    throw new Error("Invalid meeting settings");
  const prior = parseMeetingPreferences({ ...legacy, version: 1 });
  return {
    ...prior,
    version: 2,
    scheduledNotifications,
    detectedNotifications,
    autoStartDetectedMeetings,
    silencedAppIds: [...silencedAppIds],
    ...(speakerTagsDismissedNotes?.length
      ? { speakerTagsDismissedNotes: [...speakerTagsDismissedNotes] }
      : {}),
  };
}

export function createMeetingPreferencesStore(stateDir: string, origin: string, identity: string) {
  if (!identity.trim() || identity.length > 5000)
    throw new Error("Meeting settings require an authenticated owner");
  const directory = NodePath.join(stateDir, "meeting-preferences");
  const key = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([new URL(origin).href, identity]))
    .digest("hex");
  const file = NodePath.join(directory, `${key}.json`);
  let queue: Promise<void> = Promise.resolve();
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const work = queue.then(operation);
    queue = work.then(
      () => {},
      () => {},
    );
    return work;
  };
  const read = async (): Promise<MeetingPreferences | MeetingPreferencesV2> => {
    let content: string;
    try {
      content = await NodeFSP.readFile(file, "utf8");
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
        return defaultMeetingPreferences();
      throw new Error("Meeting settings unavailable", { cause: error });
    }
    try {
      const value = JSON.parse(content);
      return value?.version === 1
        ? parseMeetingPreferences(value)
        : migrateMeetingPreferences(value);
    } catch {
      throw new Error("Meeting settings unavailable");
    }
  };
  const persist = async (value: MeetingPreferencesV2, revalidate: () => Promise<void>) => {
    await revalidate();
    await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = NodePath.join(directory, `.${key}.${NodeCrypto.randomUUID()}.tmp`);
    try {
      await NodeFSP.writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
      await revalidate();
      await NodeFSP.rename(temporary, file);
    } finally {
      await NodeFSP.rm(temporary, { force: true });
    }
  };
  const load = () =>
    serialize(async (): Promise<MeetingPreferences> => {
      const value = await read();
      return value.version === 1 ? value : legacyPreferences(value);
    });
  const loadV2 = (revalidate: () => Promise<void> = async () => {}) =>
    serialize(async (): Promise<MeetingPreferencesV2> => {
      await revalidate();
      const value = await read();
      const next = migrateMeetingPreferences(value);
      if (value.version === 1) await persist(next, revalidate);
      await revalidate();
      return next;
    });
  const save = (input: unknown, revalidate: () => Promise<void> = async () => {}) =>
    serialize(async () => {
      await revalidate();
      const prior = migrateMeetingPreferences(await read());
      const value = parseMeetingPreferences(input, prior.transcriptionLanguage);
      const changed = value.autoDetect !== prior.autoDetect;
      const next: MeetingPreferencesV2 = {
        ...prior,
        ...value,
        version: 2,
        scheduledNotifications: changed ? value.autoDetect : prior.scheduledNotifications,
        detectedNotifications: changed ? value.autoDetect : prior.detectedNotifications,
      };
      await persist(next, revalidate);
    });
  const saveV2 = (input: unknown, revalidate: () => Promise<void> = async () => {}) =>
    serialize(async () => {
      const value = migrateMeetingPreferences(input);
      await revalidate();
      await read();
      await persist(value, revalidate);
    });
  return { load, save, loadV2, saveV2 };
}

import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export type MeetingPreferences = {
  version: 1;
  autoDetect: boolean;
  notificationLeadSeconds: number;
  systemAudio: boolean;
  /** null uses every available calendar; [] opts out of calendar prompts. */
  calendarIds: string[] | null;
};
export function defaultMeetingPreferences(): MeetingPreferences {
  return {
    version: 1,
    autoDetect: true,
    notificationLeadSeconds: 60,
    systemAudio: true,
    calendarIds: null,
  };
}
export function parseMeetingPreferences(input: unknown): MeetingPreferences {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid meeting settings");
  const value = input as Record<string, unknown>;
  if (
    Object.keys(value).some(
      (key) =>
        ![
          "version",
          "autoDetect",
          "notificationLeadSeconds",
          "systemAudio",
          "calendarIds",
        ].includes(key),
    ) ||
    value.version !== 1 ||
    typeof value.autoDetect !== "boolean" ||
    typeof value.systemAudio !== "boolean" ||
    typeof value.notificationLeadSeconds !== "number" ||
    ![0, 60, 300, 600].includes(value.notificationLeadSeconds) ||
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
    calendarIds: value.calendarIds === null ? null : [...(value.calendarIds as string[])],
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
  const load = async (): Promise<MeetingPreferences> => {
    let content: string;
    try {
      content = await NodeFSP.readFile(file, "utf8");
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
        return defaultMeetingPreferences();
      throw new Error("Meeting settings unavailable", { cause: error });
    }
    try {
      return parseMeetingPreferences(JSON.parse(content));
    } catch {
      throw new Error("Meeting settings unavailable");
    }
  };
  const save = async (input: unknown, revalidate: () => Promise<void> = async () => {}) => {
    const value = parseMeetingPreferences(input);
    await revalidate();
    await load();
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
  return { load, save };
}

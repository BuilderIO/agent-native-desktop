import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const models = [
  "unified-en",
  "parakeet-v3",
  "nemotron-streaming",
  "moonshine-medium",
  "cohere",
  "granite",
  "whisper-turbo",
  "apple",
] as const;
type ModelId = (typeof models)[number];
type Entry = { spoken: string; replacement: string; appId?: string };
export type Preferences = {
  version: 1;
  mode: "local" | "cloud";
  modelId: ModelId;
  allowCloudFallback: boolean;
  cleanupEnabled: boolean;
  dictionary: Entry[];
  language: string;
  holdShortcut?: "fn" | "control+space" | "option+space";
  microphoneId?: string;
};
export class PreferencesError extends Error {}

export function defaultPreferences(): Preferences {
  return {
    version: 1,
    mode: "local",
    modelId: "cohere",
    allowCloudFallback: false,
    cleanupEnabled: false,
    dictionary: [],
    language: "en",
  };
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function keys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function model(value: unknown): value is ModelId {
  return typeof value === "string" && models.some((item) => item === value);
}
function entry(value: unknown): value is Entry {
  return (
    object(value) &&
    keys(value, ["spoken", "replacement", "appId"]) &&
    typeof value.spoken === "string" &&
    value.spoken.length > 0 &&
    value.spoken.length <= 200 &&
    typeof value.replacement === "string" &&
    value.replacement.length <= 2000 &&
    (value.appId === undefined ||
      (typeof value.appId === "string" && value.appId.length > 0 && value.appId.length <= 200))
  );
}
function validate(value: unknown): Preferences {
  if (
    !object(value) ||
    !keys(value, [
      "version",
      "mode",
      "modelId",
      "allowCloudFallback",
      "cleanupEnabled",
      "dictionary",
      "language",
      "holdShortcut",
      "microphoneId",
    ]) ||
    value.version !== 1 ||
    (value.mode !== "local" && value.mode !== "cloud") ||
    !model(value.modelId) ||
    typeof value.allowCloudFallback !== "boolean" ||
    typeof value.cleanupEnabled !== "boolean" ||
    !Array.isArray(value.dictionary) ||
    value.dictionary.length > 500 ||
    !value.dictionary.every(entry) ||
    typeof value.language !== "string" ||
    value.language.length === 0 ||
    value.language.length > 200 ||
    (value.holdShortcut !== undefined &&
      value.holdShortcut !== "fn" &&
      value.holdShortcut !== "control+space" &&
      value.holdShortcut !== "option+space") ||
    (value.microphoneId !== undefined &&
      (typeof value.microphoneId !== "string" ||
        value.microphoneId.length === 0 ||
        value.microphoneId.length > 512 ||
        /[\x00-\x1f]/.test(value.microphoneId)))
  )
    throw new PreferencesError("Invalid voice preferences");
  return {
    version: 1,
    mode: value.mode,
    modelId: value.modelId,
    allowCloudFallback: value.allowCloudFallback,
    cleanupEnabled: value.cleanupEnabled,
    dictionary: value.dictionary,
    language: value.language,
    ...(value.holdShortcut !== undefined ? { holdShortcut: value.holdShortcut } : {}),
    ...(typeof value.microphoneId === "string" ? { microphoneId: value.microphoneId } : {}),
  };
}

export function createPreferencesStore(
  stateDir: string,
  scope: { workspaceId: string; accountId: string },
) {
  if (
    !scope.workspaceId.trim() ||
    !scope.accountId.trim() ||
    scope.workspaceId.length > 2000 ||
    scope.accountId.length > 2000
  )
    throw new PreferencesError("A workspace and account are required for voice preferences");
  const name = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([scope.workspaceId, scope.accountId]))
    .digest("hex");
  const file = NodePath.join(stateDir, `${name}.json`);
  async function load(): Promise<Preferences> {
    let content: string;
    try {
      content = await NodeFSP.readFile(file, "utf8");
    } catch (error) {
      if (object(error) && error.code === "ENOENT") return defaultPreferences();
      throw error;
    }
    let value: unknown;
    try {
      value = JSON.parse(content);
    } catch {
      throw new PreferencesError("Invalid voice preferences");
    }
    return validate(value);
  }
  async function save(input: unknown): Promise<void> {
    const value = validate(input);
    await load();
    await NodeFSP.mkdir(stateDir, { recursive: true, mode: 0o700 });
    const temporary = NodePath.join(stateDir, `.${name}.${NodeCrypto.randomUUID()}.tmp`);
    try {
      await NodeFSP.writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
      await NodeFSP.rename(temporary, file);
    } finally {
      await NodeFSP.rm(temporary, { force: true });
    }
  }
  return { load, save };
}

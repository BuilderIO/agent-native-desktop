import { createPreferencesStore } from "./preferences.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

type Completion = { version: 1; shortcut: "fn" | "control+space" | "option+space" };
function validate(input: unknown): Completion {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid voice setup completion");
  const value = input as Record<string, unknown>;
  if (
    value.version !== 1 ||
    typeof value.shortcut !== "string" ||
    !["fn", "control+space", "option+space"].includes(value.shortcut) ||
    Object.keys(value).some((key) => !["version", "shortcut"].includes(key))
  )
    throw new Error("Invalid voice setup completion");
  return { version: 1, shortcut: value.shortcut as Completion["shortcut"] };
}
type Progress = {
  version: 1;
  step: "welcome" | "microphone" | "accessibility" | "shortcut" | "practice" | "complete";
  shortcut: Completion["shortcut"];
};
type RecordValue = { version: 2; progress: Progress; completion: Completion | null };
function validateProgress(input: unknown, complete: boolean): Progress {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid voice setup progress");
  const value = input as Record<string, unknown>;
  const steps = ["welcome", "microphone", "accessibility", "shortcut", "practice"];
  if (complete) steps.push("complete");
  if (
    value.version !== 1 ||
    typeof value.step !== "string" ||
    !steps.includes(value.step) ||
    Object.keys(value).some((key) => !["version", "step", "shortcut"].includes(key))
  )
    throw new Error("Invalid voice setup progress");
  const completion = validate({ version: value.version, shortcut: value.shortcut });
  return { version: 1, step: value.step as Progress["step"], shortcut: completion.shortcut };
}
function decodeRecord(input: unknown): RecordValue {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid voice setup record");
  const value = input as Record<string, unknown>;
  if (value.version === 1) {
    const completion = validate(value);
    return { version: 2, completion, progress: { ...completion, step: "complete" } };
  }
  if (
    value.version !== 2 ||
    Object.keys(value).some((key) => !["version", "progress", "completion"].includes(key))
  )
    throw new Error("Invalid voice setup record");
  const progress = validateProgress(value.progress, true);
  const completion = value.completion === null ? null : validate(value.completion);
  if (
    (progress.step === "complete") !== (completion !== null) ||
    (completion && completion.shortcut !== progress.shortcut)
  )
    throw new Error("Invalid voice setup record");
  return { version: 2, progress, completion };
}
export function createVoiceSetupStore(
  directory: string,
  scope: { workspaceId: string; accountId: string },
) {
  if (
    !scope.workspaceId.trim() ||
    !scope.accountId.trim() ||
    scope.workspaceId.length > 2000 ||
    scope.accountId.length > 2000
  )
    throw new Error("A workspace and account are required for voice setup");
  const name = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([scope.workspaceId, scope.accountId]))
    .digest("hex");
  const file = NodePath.join(directory, `${name}.json`);
  const read = async (): Promise<RecordValue | null> => {
    let content: string;
    try {
      content = await NodeFSP.readFile(file, "utf8");
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    }
    return decodeRecord(JSON.parse(content));
  };
  let writes: Promise<void> = Promise.resolve();
  const write = (create: (previous: RecordValue | null) => RecordValue, signal: AbortSignal) => {
    const pending = writes.then(async () => {
      signal.throwIfAborted();
      const value = create(await read());
      signal.throwIfAborted();
      await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = NodePath.join(directory, `.${name}.${NodeCrypto.randomUUID()}.tmp`);
      try {
        await NodeFSP.writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
        signal.throwIfAborted();
        // Rename commits the record; later cancellation cannot roll it back.
        await NodeFSP.rename(temporary, file);
      } finally {
        await NodeFSP.rm(temporary, { force: true });
      }
    });
    writes = pending.catch(() => {});
    return pending;
  };
  return {
    async flush(): Promise<void> {
      await writes;
    },
    async loadState(): Promise<{ completion: Completion | null; progress: Progress | null }> {
      await writes;
      const value = await read();
      return { completion: value?.completion ?? null, progress: value?.progress ?? null };
    },
    async load(): Promise<Completion | null> {
      await writes;
      return (await read())?.completion ?? null;
    },
    async loadProgress(): Promise<Progress | null> {
      await writes;
      return (await read())?.progress ?? null;
    },
    async save(input: unknown, signal: AbortSignal): Promise<void> {
      const completion = validate(input);
      return write(
        () => ({ version: 2, completion, progress: { ...completion, step: "complete" } }),
        signal,
      );
    },
    async saveProgress(input: unknown, signal: AbortSignal): Promise<void> {
      const progress = validateProgress(input, false);
      return write(
        (previous) =>
          previous?.completion ? previous : { version: 2, progress, completion: null },
        signal,
      );
    },
  };
}

export async function saveVoiceSetupShortcut(
  stateDir: string,
  scope: { workspaceId: string; accountId: string },
  shortcut: Completion["shortcut"],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const preferences = createPreferencesStore(NodePath.join(stateDir, "voice-preferences"), scope);
  const saved = await preferences.load();
  signal.throwIfAborted();
  await preferences.save({ ...saved, holdShortcut: shortcut });
  signal.throwIfAborted();
}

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
  return {
    async load(): Promise<Completion | null> {
      let content: string;
      try {
        content = await NodeFSP.readFile(file, "utf8");
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
          return null;
        throw error;
      }
      return validate(JSON.parse(content));
    },
    async save(input: unknown, signal: AbortSignal): Promise<void> {
      const value = validate(input);
      signal.throwIfAborted();
      await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = NodePath.join(directory, `.${name}.${NodeCrypto.randomUUID()}.tmp`);
      try {
        await NodeFSP.writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
        signal.throwIfAborted();
        await NodeFSP.rename(temporary, file);
      } finally {
        await NodeFSP.rm(temporary, { force: true });
      }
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

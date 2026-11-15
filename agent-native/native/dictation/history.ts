import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
export type VoiceHistoryEntry = { id: string; text: string; createdAt: string };
function entry(value: unknown): value is VoiceHistoryEntry {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    Object.keys(row).every((key) => ["id", "text", "createdAt"].includes(key)) &&
    typeof row.id === "string" &&
    /^[a-f0-9-]{36}$/.test(row.id) &&
    typeof row.text === "string" &&
    row.text.trim().length > 0 &&
    row.text.length <= 100_000 &&
    typeof row.createdAt === "string" &&
    Number.isFinite(Date.parse(row.createdAt))
  );
}
export function createVoiceHistoryStore(
  directory: string,
  scope: { workspaceId: string; accountId: string },
) {
  if (
    ![scope.workspaceId, scope.accountId].every(
      (value) => typeof value === "string" && value.trim() && value.length <= 2000,
    )
  )
    throw new Error("A workspace and account are required for dictation history");
  const key = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([scope.workspaceId, scope.accountId]))
    .digest("hex");
  const file = NodePath.join(directory, `${key}.json`);
  let queue: Promise<void> = Promise.resolve();
  async function read(): Promise<VoiceHistoryEntry[]> {
    let content: string;
    try {
      content = await NodeFSP.readFile(file, "utf8");
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
        return [];
      throw error;
    }
    if (content.length > 12_000_000) throw new Error("Dictation history is too large");
    const value: unknown = JSON.parse(content);
    if (
      !Array.isArray(value) ||
      value.length > 100 ||
      !value.every(entry) ||
      new Set(value.map((row) => row.id)).size !== value.length
    )
      throw new Error("Dictation history is unreadable");
    return value;
  }
  return {
    async list() {
      await queue;
      return read();
    },
    append(text: string, signal: AbortSignal) {
      const row = {
        id: NodeCrypto.randomUUID(),
        text: text.trim(),
        createdAt: new Date().toISOString(),
      };
      const work = queue.then(async () => {
        signal.throwIfAborted();
        if (!entry(row)) throw new Error("Invalid dictation history entry");
        const rows = [row, ...(await read())].slice(0, 100);
        signal.throwIfAborted();
        await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
        const temporary = `${file}.${NodeCrypto.randomUUID()}.tmp`;
        try {
          await NodeFSP.writeFile(temporary, JSON.stringify(rows), { mode: 0o600, flag: "wx" });
          signal.throwIfAborted();
          await NodeFSP.rename(temporary, file);
        } finally {
          await NodeFSP.rm(temporary, { force: true });
        }
      });
      queue = work.catch(() => {});
      return work;
    },
  };
}

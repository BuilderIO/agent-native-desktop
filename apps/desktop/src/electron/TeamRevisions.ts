// @effect-diagnostics nodeBuiltinImport:off -- A small record kept beside each managed checkout.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export interface TeamUpdate {
  /** Author and package id: one mod across all of its revisions. */
  readonly lineage: string;
  readonly supersedesKey?: string | undefined;
}

/**
 * Team revisions this person has received. A kept edition that is exactly one of them holds none
 * of their own changes, so a later revision of that mod may replace it even after skipped releases.
 */
export function createTeamRevisions(file: string) {
  // Hashed, so a teammate's address is never written into the recipient's profile.
  const record = (update: TeamUpdate, key: string) =>
    NodeCrypto.hash("sha256", JSON.stringify([update.lineage, key]));
  async function read(): Promise<string[]> {
    try {
      const stored: unknown = JSON.parse(await NodeFSP.readFile(file, "utf8"));
      return Array.isArray(stored) ? stored : [];
    } catch {
      // Without the record only the immediately previous revision is recognized.
      return [];
    }
  }
  return {
    async canReplace(update: TeamUpdate, kept: string, next: string) {
      if (kept === update.supersedesKey) return true;
      return kept !== next && (await read()).includes(record(update, kept));
    },
    async add(update: TeamUpdate, key: string) {
      const entry = record(update, key);
      const stored = await read();
      if (stored.includes(entry)) return;
      await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true, mode: 0o700 });
      const stage = `${file}.tmp`;
      await NodeFSP.writeFile(stage, JSON.stringify([...stored, entry]));
      await NodeFSP.rename(stage, file);
    },
  };
}

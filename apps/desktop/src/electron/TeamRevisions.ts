// oxlint-disable effecttsgo/node-builtin-import -- A small record kept beside each managed checkout.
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
  const pending = file + ".pending";
  async function matches(update: TeamUpdate, key: string, target: string, before?: string) {
    try {
      const saved: Record<string, unknown> | null = JSON.parse(
        await NodeFSP.readFile(pending, "utf8"),
      );
      return (
        saved?.tag === "Staging" &&
        saved.entry === record(update, key) &&
        saved.target === target &&
        (before === undefined || saved.before === before)
      );
    } catch {
      return false;
    }
  }
  return {
    async begin(update: TeamUpdate, key: string, before: string, target: string) {
      const staging = { tag: "Staging", entry: record(update, key), before, target };
      await NodeFSP.writeFile(pending, JSON.stringify(staging), { flush: true });
    },
    matches,
    async finish(update: TeamUpdate, key: string, patch: string) {
      try {
        await this.add(update, key);
      } catch {
        return { tag: "Staged", patch, recordPending: true } as const;
      }
      await NodeFSP.rm(pending, { force: true }).catch(() => undefined);
      return { tag: "Recorded", patch } as const;
    },
    async canReplace(update: TeamUpdate, kept: string, next: string, keptTree?: string) {
      if (kept === update.supersedesKey) return true;
      if (kept === next) return false;
      if ((await read()).includes(record(update, kept))) return true;
      // A person can keep the staged patch before retrying its failed record.
      return keptTree !== undefined && matches(update, kept, keptTree);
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

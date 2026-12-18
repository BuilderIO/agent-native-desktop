import * as Schema from "effect/Schema";

/**
 * A version history for a managed source checkout, kept on one private ref beside HEAD. Each
 * entry is a commit of the full saved tree whose last parent wraps the tree it was built on, so
 * the history moves with the ref to a new checkout and an entry can be replayed onto a newer base.
 * HEAD, the index and the working tree are never touched here.
 */
const checkpointRef = "refs/agent-native/checkpoints";
const zero = "0".repeat(40);
const oid = /^[a-f0-9]{40}$/;
const limit = 50;

export type Git = (args: string[], input?: string) => Promise<string>;

export interface Checkpoint {
  readonly id: string;
  readonly title: string;
  readonly restoredFrom?: string | undefined;
  /** Seconds since the epoch. */
  readonly at: number;
  readonly tree: string;
  readonly baseTree: string;
  readonly baseRevision: string;
}

export interface CheckpointEntry {
  readonly id: string;
  readonly title: string;
  readonly restoredFrom?: string | undefined;
  readonly at?: number;
  readonly current: boolean;
}

/** The version the app started from. It always sits last in the list. */
export const originalCheckpoint = "original";

export class CheckpointConflictError extends Schema.TaggedError<CheckpointConflictError>()(
  "CheckpointConflictError",
  { message: Schema.String, cause: Schema.optional(Schema.Unknown) },
) {}
const conflict = (cause?: unknown) =>
  new CheckpointConflictError({
    message: "This version no longer fits the current app. Ask the agent to bring it back.",
    cause,
  });

const identity = ["-c", "user.name=Agent-Native", "-c", "user.email=checkpoints@localhost"];

function trailer(body: string, key: string) {
  return new RegExp(`^${key}: (.+)$`, "m").exec(body)?.[1]?.trim();
}

/** A short human title for the files a saved change touched. */
export function checkpointTitleForPatch(patch: string): string {
  const files = new Set<string>();
  for (const match of patch.matchAll(/^diff --git a\/(\S+) b\//gm))
    if (match[1]) files.add(match[1]);
  const [first] = files;
  if (!first) return "Saved changes";
  const name = first.split("/").at(-1) ?? first;
  return files.size === 1 ? `Edited ${name}` : `Edited ${name} and ${files.size - 1} more`;
}

/** The title for a mod install, update or removal. */
export function reviewedTitle(change: {
  readonly operation: "install" | "remove" | "update" | "undo";
  readonly patches: readonly { readonly name: string }[];
}) {
  if (change.operation === "undo") return "Undid last change";
  const names = change.patches.map((item) => item.name).join(", ") || "a mod";
  const verb = { install: "Installed", remove: "Removed", update: "Updated" }[change.operation];
  return `${verb} ${names}`;
}

export function createCheckpoints(git: Git) {
  async function tip() {
    // An absent ref prints nothing. A failed read must not look like a new history.
    const value = (await git(["for-each-ref", "--format=%(objectname)", checkpointRef])).trim();
    if (!value) return undefined;
    if (!oid.test(value)) throw new Error("Invalid checkpoint history.");
    return value;
  }

  async function list(): Promise<Checkpoint[]> {
    const head = await tip();
    if (!head) return [];
    const out = await git([
      "log",
      "--first-parent",
      `--max-count=${limit * 2}`,
      "--format=%H%x1f%P%x1f%T%x1f%ct%x1f%B%x1e",
      head,
    ]);
    const entries: Checkpoint[] = [];
    for (const record of out.split("\u001e")) {
      const [id = "", parents = "", tree = "", at = "", body = ""] = record.trim().split("\u001f");
      const baseRevision = trailer(body, "Base-Revision");
      const anchor = parents.trim().split(" ").at(-1);
      if (!oid.test(id) || !baseRevision || !anchor) continue;
      entries.push({
        id,
        title: body.split("\n")[0]?.trim() || "Saved changes",
        restoredFrom: trailer(body, "Restored-From"),
        at: Number(at),
        tree,
        baseTree: (await git(["rev-parse", `${anchor}^{tree}`])).trim(),
        baseRevision,
      });
      if (entries.length >= limit) break;
    }
    return entries;
  }

  async function find(id: string) {
    if (!oid.test(id)) throw new Error("That version is no longer available.");
    const found = (await list()).find((entry) => entry.id === id);
    if (!found) throw new Error("That version is no longer available.");
    return found;
  }

  /** Appends a version unless it repeats the newest one. Returns whether one was added. */
  async function record(input: {
    readonly tree: string;
    readonly baseTree: string;
    readonly baseRevision: string;
    readonly title: string;
    readonly restoredFrom?: string | undefined;
    readonly basePatchDigest?: string | undefined;
  }) {
    const previous = await tip();
    let anchor: string | undefined;
    if (previous) {
      const [parents = "", tree = ""] = (await git(["log", "-1", "--format=%P%x1f%T", previous]))
        .trim()
        .split("\u001f");
      const last = parents.split(" ").at(-1);
      const lastTree = last ? (await git(["rev-parse", `${last}^{tree}`])).trim() : undefined;
      if (tree === input.tree && lastTree === input.baseTree) return false;
      if (lastTree === input.baseTree) anchor = last;
    }
    anchor ??= (
      await git([...identity, "commit-tree", input.baseTree, "-m", `Base ${input.baseRevision}`])
    ).trim();
    const message = [
      input.title.replace(/\s+/g, " ").trim().slice(0, 120) || "Saved changes",
      "",
      `Base-Revision: ${input.baseRevision}`,
      ...(input.restoredFrom ? [`Restored-From: ${input.restoredFrom}`] : []),
      ...(input.basePatchDigest ? [`Base-Patch-Digest: ${input.basePatchDigest}`] : []),
    ].join("\n");
    const parents = previous ? ["-p", previous, "-p", anchor] : ["-p", anchor];
    const next = (
      await git([...identity, "commit-tree", input.tree, ...parents, "-m", message])
    ).trim();
    // Compare and swap: a concurrent writer makes this fail instead of dropping its entry.
    await git(["update-ref", checkpointRef, next, previous ?? zero]);
    return true;
  }

  /** Copies the history from a checkout being retired into this one. */
  async function carry(from: string) {
    await git([
      "fetch",
      "--quiet",
      "--no-auto-maintenance",
      "--no-tags",
      // Use the selected Git's built-in. The standalone macOS git-upload-pack is an Xcode shim.
      "--upload-pack=git upload-pack",
      from,
      `+${checkpointRef}:${checkpointRef}`,
    ]).catch(() => undefined);
  }

  /** The target's own changes laid onto a newer base. Conflicts fail closed. */
  async function replay(target: Checkpoint, baseTree: string) {
    if (target.baseTree === baseTree) return target.tree;
    const side = async (tree: string, parent: string) =>
      (await git([...identity, "commit-tree", tree, "-p", parent, "-m", "Replay"])).trim();
    const anchor = (await git([...identity, "commit-tree", target.baseTree, "-m", "Base"])).trim();
    const merged = await git([
      "merge-tree",
      "--write-tree",
      await side(baseTree, anchor),
      await side(target.tree, anchor),
    ]).catch((cause) => {
      throw conflict(cause);
    });
    const result = merged.trim().split("\n")[0]?.trim() ?? "";
    if (!oid.test(result)) throw conflict();
    return result;
  }

  /** Newest first, then Original. The newest entry matching the saved tree is current. */
  async function entries(savedTree: string, baseTree: string): Promise<CheckpointEntry[]> {
    const all = await list();
    const currentId = all.find((entry) => entry.tree === savedTree)?.id;
    return [
      ...all.map((entry) => ({
        id: entry.id,
        title: entry.title,
        at: entry.at,
        ...(entry.restoredFrom && { restoredFrom: entry.restoredFrom }),
        current: entry.id === currentId,
      })),
      {
        id: originalCheckpoint,
        title: "Original",
        current: currentId === undefined && savedTree === baseTree,
      },
    ];
  }

  return { list, find, record, carry, replay, entries };
}

export type Checkpoints = ReturnType<typeof createCheckpoints>;

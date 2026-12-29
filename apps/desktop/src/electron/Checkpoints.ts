import * as Schema from "effect/Schema";
import type { ModHistoryEntry } from "./ModProposals.ts";
import { patchSha, type CommunityModOrigin, type CommunityVersions } from "./CommunitySafety.ts";

type Origins = readonly CommunityModOrigin[];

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

type SavedVersion = {
  id: string;
  sourceDigest?: string | undefined;
  origins?: Origins | undefined;
};

// A pre-tracking uninstall may have left a stale installed row. Verify both
// saved versions and the entire removed change, without touching the checkout.
export async function recoverUninstall<E extends SavedVersion>(
  repo: { git: Git; patch(from: string, to: string): Promise<string> },
  community: CommunityVersions,
  app: string,
  saved: E,
  previous: E,
  undo: readonly string[],
) {
  const rows = saved.origins ?? (await community.origins(app, undefined));
  const candidates = rows.filter(
    (row) => row.edition === previous.id || undo.includes(app + ":" + row.sha),
  );
  if (!candidates.length || !saved.sourceDigest || !previous.sourceDigest) return;
  const [removed, added] = await createCheckpoints(repo.git).list(2);
  if (
    !removed?.title.startsWith("Removed ") ||
    !added ||
    removed.baseTree !== added.baseTree ||
    removed.tree === added.tree ||
    patchSha(await repo.patch(removed.baseTree, removed.tree)) !== saved.sourceDigest ||
    patchSha(await repo.patch(added.baseTree, added.tree)) !== previous.sourceDigest
  )
    return;
  const digest = patchSha(await repo.patch(removed.tree, added.tree));
  const matches = rows.filter((row) => (row.finalSha ?? row.sha) === digest);
  const match = matches[0];
  if (matches.length !== 1 || !match || !candidates.includes(match)) return;
  return {
    saved: { ...saved, origins: rows.filter((row) => row !== match) },
    previous: { ...previous, origins: previous.origins ?? rows },
  };
}

export async function removedDigest<E>(
  repo: {
    savedTree(edition: E): Promise<string>;
    patch(from: string, to: string): Promise<string>;
  },
  before: E,
  after: E,
) {
  const from = await repo.savedTree(after);
  const to = await repo.savedTree(before);
  return patchSha(await repo.patch(from, to));
}

export interface Checkpoint {
  readonly origins?: Origins | undefined;
  readonly id: string;
  readonly title: string;
  readonly restoredFrom?: string | undefined;
  /** Seconds since the epoch. */
  readonly at: number;
  readonly personal?: boolean | undefined;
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
const originalCheckpoint = "original";

export class CheckpointConflictError extends Schema.TaggedError<CheckpointConflictError>()(
  "CheckpointConflictError",
  { message: Schema.String, cause: Schema.optional(Schema.Unknown) },
) {}
export class CheckpointUnverifiedError extends Schema.TaggedError<CheckpointUnverifiedError>()(
  "CheckpointUnverifiedError",
  {},
) {
  override get message() {
    return "This version’s source could not be verified.";
  }
}
const conflict = (cause?: unknown) =>
  new CheckpointConflictError({
    message: "This version no longer fits the current app. Ask the agent to bring it back.",
    cause,
  });

const identity = ["-c", "user.name=Agent-Native", "-c", "user.email=checkpoints@localhost"];

function trailer(body: string, key: string) {
  return new RegExp(`^${key}: ([^\\r\\n]+)`, "m").exec(body)?.[1]?.trim();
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

// A restore can give identical code a new edition id. Match the source commits,
// not the transient ids of the builds that happened to contain them.
function sameOrigins(a: Origins = [], b: Origins = []) {
  return (
    a.length === b.length &&
    a.every((row, index) => {
      const other = b[index]!;
      return (
        row.sha === other.sha && row.revision === other.revision && row.finalSha === other.finalSha
      );
    })
  );
}

export function createCheckpoints(git: Git) {
  async function tip() {
    // An absent ref prints nothing. A failed read must not look like a new history.
    const value = (await git(["for-each-ref", "--format=%(objectname)", checkpointRef])).trim();
    if (!value) return undefined;
    if (!oid.test(value)) throw new Error("Invalid checkpoint history.");
    return value;
  }

  function origins(body: string): Origins | undefined {
    const text = trailer(body, "Community-Mods");
    if (!text) return undefined;
    const rows = JSON.parse(text) as CommunityModOrigin[];
    if (!Array.isArray(rows) || rows.some((row) => !row || !/^[a-f0-9]{64}$/.test(row.sha)))
      throw new Error("Invalid checkpoint mod history.");
    return rows;
  }

  async function list(count = limit): Promise<Checkpoint[]> {
    const head = await tip();
    if (!head) return [];
    const out = await git([
      "log",
      "--first-parent",
      `--max-count=${count * 2}`,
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
        origins: origins(body),
        personal: trailer(body, "Personal") === "yes",
        at: Number(at),
        tree,
        baseTree: (await git(["rev-parse", `${anchor}^{tree}`])).trim(),
        baseRevision,
      });
      if (entries.length >= count) break;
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
    readonly origins?: Origins | undefined;
    readonly tree: string;
    readonly baseTree: string;
    readonly baseRevision: string;
    readonly title: string;
    readonly restoredFrom?: string | undefined;
    readonly basePatchDigest?: string | undefined;
    readonly personal?: boolean | undefined;
  }) {
    const previous = await tip();
    let anchor: string | undefined;
    if (previous) {
      const [parents = "", tree = ""] = (await git(["log", "-1", "--format=%P%x1f%T", previous]))
        .trim()
        .split("\u001f");
      const last = parents.split(" ").at(-1);
      const lastTree = last ? (await git(["rev-parse", `${last}^{tree}`])).trim() : undefined;
      if (tree === input.tree && lastTree === input.baseTree) {
        const body = await git(["log", "-1", "--format=%B", previous]);
        if (sameOrigins(origins(body), input.origins)) return false;
      }
      if (lastTree === input.baseTree) anchor = last;
    }
    anchor ??= (
      await git([...identity, "commit-tree", input.baseTree, "-m", `Base ${input.baseRevision}`])
    ).trim();
    const message = [
      input.title.replace(/\s+/g, " ").trim().slice(0, 120) || "Saved changes",
      "",
      `Base-Revision: ${input.baseRevision}`,
      ...(input.origins ? ["Community-Mods: " + JSON.stringify(input.origins)] : []),
      ...(input.personal ? ["Personal: yes"] : []),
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
  async function entries(
    savedTree: string,
    baseTree: string,
    savedOrigins?: Origins,
  ): Promise<CheckpointEntry[]> {
    const all = await list();
    const currentId = all.find(
      (entry) =>
        entry.tree === savedTree && (!savedOrigins || sameOrigins(entry.origins, savedOrigins)),
    )?.id;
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

export interface PersonalEdition {
  readonly origins?: Origins | undefined;
  readonly base: string;
  readonly patch: string;
}

export function validatePersonalPatch(patch: string, valid: (text: string) => boolean) {
  if (
    typeof patch !== "string" ||
    Buffer.byteLength(patch) > 2 * 1024 * 1024 ||
    (patch && !valid(patch))
  )
    throw new Error("The saved source patch is invalid.");
}

export type RestoreTarget = string | { edition: PersonalEdition; expectedPatch: string };

// A local checkpoint can displace a draft into history. A personal edition may only
// replace the exact saved source the user saw, on an unchanged, clean checkout.
export async function restoreSource<
  S extends {
    active: { revision: string; basePatchDigest?: string };
    saved?: { personal?: boolean; origins?: Origins | undefined } | undefined;
  },
  T,
>(
  target: RestoreTarget,
  state: S,
  repo: {
    git: Git;
    indexed: Git;
    prepared(): Promise<boolean>;
    tree(): Promise<string>;
    snapshot(): Promise<string>;
    assertClean(saved?: S["saved"], restoring?: boolean): Promise<string>;
    savedTree(saved?: S["saved"]): Promise<string>;
    patch(from: string, to: string): Promise<string>;
    replace(before: string, after: string, state: NoInfer<S>): Promise<void>;
  },
  options: {
    personalEdition(): Promise<PersonalEdition>;
    valid(patch: string): boolean;
    legacyOrigins?(
      digest: string,
    ): Promise<{ exact: Origins | undefined; known: Origins; hadCommunityMods: boolean }>;
    history: {
      list(): Promise<ModHistoryEntry[]>;
      staging(land: () => Promise<void>): Promise<void>;
      unstage(): Promise<void>;
    };
    draftOrigins?(): Promise<Origins>;
    sameSource?(rows: Origins | undefined): Promise<void>;
    checkRestore?(
      patch: string,
      origins: Origins | undefined,
      personal: boolean,
      fresh?: boolean,
    ): Promise<void>;
    build(
      patch: string,
      personal: boolean,
      title: string,
      origins: Origins,
      from?: string,
      recheck?: () => Promise<void>,
    ): Promise<T>;
  },
) {
  const { history } = options;
  const book = createCheckpoints(repo.git);
  // Older checkpoints contain a complete tree, but the local mod history records
  // one normalized diff per save. Peel those layers off a private index, newest
  // first. No checkout files or commits are changed by this lookup.
  async function recoverOrigins(entry: Checkpoint, patch: string) {
    const { exact, known, hadCommunityMods } = await options.legacyOrigins!(patchSha(patch));
    if (exact) return exact;
    const found: CommunityModOrigin[] = [];
    const layers = await history.list();
    const checkpoints = await book.list();
    // A restore inherits the outgoing version's privacy marker. Follow only
    // older links with identical content and base to find the actual source.
    let index = checkpoints.findIndex((item) => item.id === entry.id);
    while (entry.restoredFrom && index >= 0) {
      const prior = checkpoints.findIndex(
        (item, i) =>
          i > index &&
          item.id === entry.restoredFrom &&
          item.tree === entry.tree &&
          item.baseTree === entry.baseTree,
      );
      if (prior < 0) break;
      index = prior;
      entry = checkpoints[prior]!;
      if (entry.origins) return entry.origins;
    }
    const newer = checkpoints[index - 1];
    // Older linked installs used an edit title, even when their eventual
    // removal went through the Store and cleared the installed record.
    const removedLink =
      newer?.title.startsWith("Removed ") &&
      entry.title.startsWith("Edited ") &&
      newer.baseTree === entry.baseTree &&
      (checkpoints[index + 1]?.tree ?? entry.baseTree) === newer.tree;
    // An upgrade, an unsaved change or the bounded edit log can leave a gap
    // in purely local history. A gap alone is not evidence of a community mod.
    const hasCommunityHistory =
      hadCommunityMods ||
      entry.personal ||
      removedLink ||
      checkpoints.some((item) => item.origins?.length);
    // The per-edit log is bounded. A retained exact stack can also prove
    // the version just below its top layer, including a purely local prefix.
    if (known.length && newer && newer.baseTree === entry.baseTree && newer.tree !== entry.tree) {
      const next = await options.legacyOrigins!(
        patchSha(await repo.patch(entry.baseTree, newer.tree)),
      );
      const top = next.exact?.at(-1);
      if (top && (top.finalSha ?? top.sha) === patchSha(await repo.patch(entry.tree, newer.tree)))
        return next.exact!.slice(0, -1);
    }
    const refuse = async () => {
      await options.checkRestore?.(patch, undefined, false);
      throw new CheckpointUnverifiedError();
    };
    // Old account downloads have no component list. A matching local tree
    // lets us check each earlier change, not just the combined download.
    async function accountOrigins(account: Checkpoint): Promise<Origins> {
      if (account.origins) return account.origins;
      const start = checkpoints.findIndex(
        (item, i) =>
          i > checkpoints.indexOf(account) &&
          !item.personal &&
          item.tree === account.tree &&
          item.baseTree === account.baseTree &&
          item.baseRevision === account.baseRevision,
      );
      if (start < 0) return refuse();
      const changes: CommunityModOrigin[] = [];
      for (let i = start; i < checkpoints.length; i++) {
        const item = checkpoints[i]!;
        if (item.baseTree !== account.baseTree || item.baseRevision !== account.baseRevision)
          return refuse();
        if (item.tree === account.baseTree) break;
        if (item.origins) return [...item.origins, ...changes];
        if (item.personal || item.restoredFrom) return refuse();
        const prior = checkpoints[i + 1];
        if (!prior && checkpoints.length >= limit) return refuse();
        const parent = prior?.tree ?? account.baseTree;
        if (parent === item.tree) continue;
        const sha = patchSha(await repo.patch(parent, item.tree));
        const matches = known.filter((row) => (row.finalSha ?? row.sha) === sha);
        if (matches.length > 1) return refuse();
        changes.unshift(matches[0] ?? { sha, title: item.title });
        if (parent === account.baseTree) break;
      }
      return changes;
    }
    if (entry.personal && entry.title === "Restored: My account") return accountOrigins(entry);
    // "reviewed" was shared by bundled installs, imports and account restores.
    // Only trust a Store operation for the exact transition recorded by Desktop.
    const localTransitions = checkpoints.filter(
      (item) =>
        item.baseTree === entry.baseTree &&
        item.baseRevision === entry.baseRevision &&
        /^(Installed|Removed|Updated) /.test(item.title) &&
        !item.restoredFrom,
    );
    let tree = entry.tree;
    await repo.indexed(["read-tree", entry.tree]);
    for (const layer of layers.reverse()) {
      if (layer.base !== entry.baseRevision || Date.parse(layer.savedAt) >= (entry.at + 1) * 1000)
        continue;
      const matches = known.filter((row) => (row.finalSha ?? row.sha) === layer.sha256);
      const applied = await repo
        .indexed(["apply", "--reverse", "--cached", "--whitespace=nowarn", "-"], layer.patch)
        .then(
          () => true,
          () => false,
        );
      if (!applied) continue;
      const before = await repo.tree();
      if (matches.length) found.unshift(...matches);
      else if (layer.kind === "reviewed") {
        const account = checkpoints.find(
          (item) =>
            item.tree === tree &&
            item.personal &&
            item.title === "Restored: My account" &&
            item.baseTree === entry.baseTree,
        );
        if (account) {
          return [...(await accountOrigins(account)), ...found];
        }
        const bundled = localTransitions.some((item) => {
          const prior = checkpoints[checkpoints.indexOf(item) + 1];
          return (
            item.tree === tree &&
            (!hasCommunityHistory || (prior ? prior.tree === before : before === entry.baseTree))
          );
        });
        if (!bundled) return refuse();
      }
      tree = before;
      if (tree === entry.baseTree) break;
    }
    const digest = patchSha(patch);
    for (const row of known)
      if ((row.finalSha === digest || row.sha === digest) && !found.includes(row)) found.push(row);
    if (tree !== entry.baseTree && (hasCommunityHistory || found.length)) {
      await options.checkRestore?.(patch, found.length ? found : undefined, false);
      throw new CheckpointUnverifiedError();
    }
    return found.length ? found : undefined;
  }
  async function apply(
    draft: string,
    saved: string,
    tree: string,
    personal: boolean,
    title: string,
    sourcePatch: () => Promise<string>,
    rows: Origins | undefined,
    from?: string,
  ) {
    // Missing metadata is a legacy checkpoint, distinct from a known local-only edit.
    const patch = await sourcePatch();
    const download = typeof target !== "string";
    if (entry && !rows && patch && options.legacyOrigins) rows = await recoverOrigins(entry, patch);
    const check = options.checkRestore;
    // A legacy entry matching the saved tree must still honor its known origins.
    const savedOrigins = tree === saved ? state.saved?.origins : undefined;
    if (!rows && savedOrigins?.length) rows = savedOrigins;
    await check?.(patch, rows, download);
    if (download && patch && !rows) rows = [{ sha: patchSha(patch), title }];
    // Preserve unsaved work only after the requested version passes the check.
    if (draft !== saved)
      await book.record({
        tree: draft,
        origins: await options.draftOrigins?.(),
        baseTree: await repo.savedTree(),
        baseRevision: state.active.revision,
        basePatchDigest: state.active.basePatchDigest,
        personal: state.saved?.personal,
        title: `Before restoring ${title}`,
      });
    // A legacy checkpoint or another machine's download has no commit list.
    // Recheck its full patch after compilation, not the delta from the current tree.
    const recheck =
      check && ((entry && !entry.origins) || download)
        ? () => check(patch, rows, download, true)
        : undefined;
    if (tree === saved) {
      await repo.replace(draft, saved, state);
      await options.sameSource?.(rows);
      return;
    }
    const replace = () => repo.replace(draft, tree, state);
    const imported = personal || !!rows?.length;
    if (imported) await history.staging(replace);
    else await replace();
    try {
      return await options.build(
        await repo.patch(saved, tree),
        personal,
        `Restored: ${title}`,
        rows ?? [],
        from,
        recheck,
      );
    } catch (error) {
      // A concurrent edit must survive even when the build failed.
      await repo
        .replace(tree, draft, state)
        .then(() => (imported && draft === saved ? history.unstage() : undefined))
        .catch(() => undefined);
      throw error;
    }
  }

  const entry =
    typeof target === "string" && target !== originalCheckpoint
      ? await book.find(target)
      : undefined;
  if (typeof target !== "string") {
    if (!(await repo.prepared())) throw new Error("Prepare the app before restoring a version.");
    const current = await options.personalEdition();
    const { base, patch } = target.edition;
    if (current.base !== base) throw new Error("This version needs a different app update.");
    if (current.patch !== target.expectedPatch)
      throw new Error("The saved edition changed. Check both versions again.");
    validatePersonalPatch(patch, options.valid);
    const saved = await repo.assertClean(state.saved, true);
    const baseTree = await repo.savedTree();
    await repo.indexed(["read-tree", baseTree]);
    if (patch) await repo.indexed(["apply", "--cached", "--whitespace=nowarn", "-"], patch);
    const tree = await repo.tree();
    if ((await repo.patch(baseTree, tree)) !== patch)
      throw new Error("The source changes do not match the saved version.");
    return apply(saved, saved, tree, true, "My account", async () => patch, target.edition.origins);
  }

  const baseTree = await repo.savedTree();

  const title = entry?.title ?? "Original";
  const draft = await repo.snapshot();
  const saved = await repo.savedTree(state.saved);
  const tree = entry ? await book.replay(entry, baseTree) : baseTree;
  return apply(
    draft,
    saved,
    tree,
    !!entry?.personal || !!state.saved?.personal,
    title,
    async () => (entry ? repo.patch(entry.baseTree, entry.tree) : ""),
    entry ? entry.origins : [],
    target,
  );
}

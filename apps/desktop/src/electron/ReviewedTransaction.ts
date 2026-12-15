import * as Schema from "effect/Schema";
export class ReviewedConflict extends Schema.TaggedError<ReviewedConflict>()("ReviewedConflict", {
  message: Schema.String,
  cause: Schema.Unknown,
}) {}

export interface ReviewedState {
  pendingTree?: string | undefined;
  reviewedUndo?: readonly string[] | undefined;
}
export interface ReviewedChange {
  operation: "install" | "remove" | "undo";
  patches: readonly { id: string; name: string; patch: string }[];
  signal: AbortSignal;
}

interface Repo<E> {
  indexed(args: string[], input?: string): Promise<string>;
  tree(): Promise<string>;
  snapshot(): Promise<string>;
  savedTree(saved?: E): Promise<string>;
}

export async function matchesReviewed<E>(repo: Repo<E>, saved: E, patches: readonly string[]) {
  const found = new Set<string>();
  await repo.savedTree(saved);
  for (const patch of patches) {
    try {
      await repo.indexed(["apply", "--cached", "--reverse", "--check", "-"], patch);
      found.add(patch);
    } catch {
      // Not present, or modified since install. Never remove a partial match.
    }
  }
  return found;
}

// The live pointer stays on the last verified build until the whole change commits.
// Only an exact interrupted tree can be cleaned automatically. Other drafts are user work.
export async function commitReviewed<
  E,
  S extends ReviewedState & {
    saved?: E | undefined;
    previous?: E | undefined;
    preview?: E | undefined;
  },
>(
  state: S,
  repo: Repo<E> & {
    assertClean(saved?: E): Promise<string>;
    replace(before: string, after: string, state: S): Promise<void>;
    patch(from: string, to: string): Promise<string>;
  },
  change: ReviewedChange,
  ops: {
    build(tree: string, delta: string): Promise<E>;
    verify(edition: E | undefined): Promise<void>;
    publish(old: S, next: S): Promise<void>;
    retire(edition: E): Promise<void>;
    /** The unmodified source has no packaged stock build, so it needs an edition of its own. */
    stockless?: boolean;
  },
) {
  const { operation, patches, signal } = change;
  signal.throwIfAborted();
  if (state.preview) throw new Error("Keep or discard your preview before changing mods.");
  await ops.verify(state.saved);
  const base = await repo.savedTree();
  let current = state;
  if (current.pendingTree) {
    const snap = await repo.snapshot();
    const saved = await repo.savedTree(current.saved);
    if (snap === current.pendingTree) {
      await repo.replace(current.pendingTree, saved, current);
      const cleaned = { ...current, pendingTree: undefined };
      await ops.publish(current, cleaned);
      current = cleaned;
    } else if (snap === saved) {
      const cleaned = { ...current, pendingTree: undefined };
      await ops.publish(current, cleaned);
      current = cleaned;
    }
  }
  const before = await repo.assertClean(current.saved);
  let after: string;
  const undo = operation === "undo";
  if (undo) {
    if (!current.reviewedUndo) throw new Error("This change can no longer be undone.");
    await ops.verify(current.previous);
    after = await repo.savedTree(current.previous);
  } else {
    const apply = (text: string, reverse: boolean) =>
      repo.indexed(
        ["apply", "--cached", "--whitespace=nowarn", ...(reverse ? ["--reverse"] : []), "-"],
        text,
      );
    const removing = operation === "remove";
    await repo.indexed(["read-tree", before]);
    for (const { name, patch } of patches) {
      try {
        await apply(patch, removing);
      } catch (cause) {
        throw new ReviewedConflict({
          message: `${name} conflicts with the other changes. Review the selection and try again.`,
          cause,
        });
      }
    }
    after = await repo.tree();
    // Reject ambiguous or order-dependent removals even if forward application succeeded.
    for (const { patch } of [...patches].reverse()) await apply(patch, !removing);
    if ((await repo.tree()) !== before) throw new Error("These mods cannot be safely reversed.");
  }
  if (before === after) throw new Error("No source changes found.");
  const delta = await repo.patch(before, after);
  await repo.patch(base, after);
  const pending = { ...current, pendingTree: after };
  signal.throwIfAborted();
  await ops.publish(current, pending);
  let candidate: E | undefined;
  try {
    await repo.replace(before, after, pending);
    signal.throwIfAborted();
    if (!undo && (after !== base || ops.stockless)) {
      candidate = await ops.build(after, delta);
      await ops.verify(candidate);
    }
    if ((await repo.snapshot()) !== after)
      throw new Error("The draft changed during installation.");
    signal.throwIfAborted();
    await ops.publish(pending, {
      ...current,
      saved: undo ? current.previous : candidate,
      previous: undo ? undefined : current.saved,
      prior: undefined,
      reviewedUndo: undo ? undefined : patches.map((p) => p.id),
      pendingTree: undefined,
    });
  } catch (error) {
    if (candidate) await ops.retire(candidate).catch(() => undefined);
    const observed = await repo.snapshot();
    if (observed === after) await repo.replace(after, before, pending);
    await ops.publish(pending, { ...current, pendingTree: undefined });
    if (observed !== after && observed !== before)
      throw new Error("Your draft changed during installation. It was left intact for review.", {
        cause: error,
      });
    throw error;
  }
}

/** Service-owned target obligations. No URL, credential or account data is retained. */
export type BuilderAuthCleanupStatus = "none" | "closed" | "cleanup-failed";
const BUILDER_AUTH_TARGET_CLEANUP_FAILED = "QA_BACKGROUND_AUTH_CLEANUP_FAILED";
export function createBuilderAuthTargetOwner(input: {
  readonly release: (targetId: string) => Promise<{ readonly status: "closed" | "cleanup-failed" }>;
}) {
  type Adoption = { readonly id: string; readonly owner: object };
  const owned = new Map<string, Adoption>();
  const closing = new Map<
    string,
    { readonly adoption: Adoption; readonly promise: Promise<"closed" | "cleanup-failed"> }
  >();
  const close = (adoption: Adoption) => {
    const { id } = adoption;
    const pending = closing.get(id);
    if (pending)
      return pending.adoption === adoption
        ? pending.promise
        : pending.promise.then(() => "cleanup-failed" as const);
    const attempt = Promise.resolve().then(async () => {
      try {
        const result = await input.release(id);
        if (result.status !== "closed") return "cleanup-failed" as const;
        if (owned.get(id) !== adoption) return "cleanup-failed" as const;
        owned.delete(id);
        return "closed" as const;
      } catch {
        return "cleanup-failed" as const;
      } finally {
        closing.delete(id);
      }
    });
    closing.set(id, { adoption, promise: attempt });
    return attempt;
  };
  const release = async (owner?: object): Promise<BuilderAuthCleanupStatus> => {
    const adoptions = [...owned.values()].filter(
      (value) => owner === undefined || value.owner === owner,
    );
    if (adoptions.length === 0) return "none";
    const results = await Promise.all(adoptions.map(close));
    return results.includes("cleanup-failed") || (owner === undefined && owned.size > 0)
      ? "cleanup-failed"
      : "closed";
  };
  return {
    adopt(targetId: string, owner: object) {
      owned.set(targetId, { id: targetId, owner });
    },
    release,
    async requireClean() {
      if ((await release()) === "cleanup-failed" || owned.size > 0)
        throw new Error(BUILDER_AUTH_TARGET_CLEANUP_FAILED);
    },
    targets() {
      return [...owned.keys()];
    },
  };
}

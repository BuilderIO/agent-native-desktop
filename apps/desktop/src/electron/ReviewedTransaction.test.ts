import { expect, it, vi } from "vite-plus/test";
import { commitReviewed, ReviewedConflict, type ReviewedState } from "./ReviewedTransaction.ts";

interface FakeState extends ReviewedState {
  saved?: string;
  previous?: string;
  preview?: string;
}

it("clears persisted pendingTree before conflict failure so post-crash recovery does not stay wedged", async () => {
  let workspaceTree = "pending-aborted-tree";
  let diskState: FakeState = { saved: "saved-edition", pendingTree: "pending-aborted-tree" };
  const published: FakeState[] = [];

  const repo = {
    async indexed(args: string[]) {
      if (args[0] === "apply") throw new Error("patch does not apply");
      return "";
    },
    async tree() {
      return workspaceTree;
    },
    async snapshot() {
      return workspaceTree;
    },
    async savedTree(saved?: string) {
      return saved ? "saved-tree" : "base-tree";
    },
    async assertClean(saved?: string) {
      const expected = saved ? "saved-tree" : "base-tree";
      if (workspaceTree !== expected) throw new Error("dirty draft");
      return workspaceTree;
    },
    async replace(before: string, after: string) {
      if (workspaceTree !== before) throw new Error("unexpected tree");
      workspaceTree = after;
    },
    async patch() {
      return "";
    },
  };

  await expect(
    commitReviewed<string, FakeState>(
      diskState,
      repo,
      {
        operation: "install",
        patches: [{ id: "t3:bad", name: "Conflicting mod", patch: "diff" }],
        signal: new AbortController().signal,
      },
      {
        build: async () => "new-edition",
        verify: async () => {},
        publish: async (old, next) => {
          expect(old).toEqual(diskState);
          diskState = next;
          published.push(next);
        },
        retire: async () => {},
      },
    ),
  ).rejects.toMatchObject({ _tag: "ReviewedConflict", modId: "t3:bad" });

  expect(workspaceTree).toBe("saved-tree");
  expect(diskState.pendingTree).toBeUndefined();
  expect(published).toHaveLength(1);
});

it.each([
  ["install", "patch does not apply"],
  ["install", "permission denied"],
  ["update", "patch does not apply"],
  ["update", "permission denied"],
] as const)("clears pendingTree and classifies %s failure on %s", async (operation, msg) => {
  const workspaceTree = "saved-tree";
  let diskState: FakeState = { saved: "saved-edition", pendingTree: "older-pending-tree" };

  const repo = {
    async indexed(args: string[], input?: string) {
      if (args[0] === "apply" && input === "diff") throw new Error(msg);
      return "";
    },
    async tree() {
      return workspaceTree;
    },
    async snapshot() {
      return workspaceTree;
    },
    async savedTree(saved?: string) {
      return saved ? "saved-tree" : "base-tree";
    },
    async assertClean() {
      return workspaceTree;
    },
    async replace() {
      throw new Error("should not replace an already-clean workspace");
    },
    async patch() {
      return "diff";
    },
  };

  await expect(
    commitReviewed<string, FakeState>(
      diskState,
      repo,
      {
        operation,
        patches: [
          {
            id: "t3:bad",
            name: "Conflicting mod",
            patch: operation === "install" ? "diff" : "previous",
            ...(operation === "update" && { replacement: { id: "t3:new", patch: "next" } }),
          },
        ],
        signal: new AbortController().signal,
      },
      {
        build: async () => "new-edition",
        verify: async () => {},
        publish: async (_old, next) => {
          diskState = next;
        },
        retire: async () => {},
      },
    ),
  ).rejects.toThrow(msg === "permission denied" ? msg : ReviewedConflict);

  expect(diskState.saved).toBe("saved-edition");
  expect(diskState.pendingTree).toBeUndefined();
});

it("commits a reviewed install when an agent edit lands mid-build and keeps that edit as the draft", async () => {
  for (const agentDraft of ["saved+mod+toolbar", "saved+toolbar"]) {
    let workspace = "saved";
    let index = "";
    let state: FakeState = { saved: "saved-edition" };
    const repo = {
      async indexed(args: string[]) {
        if (args[0] === "read-tree") index = args[1]!;
        if (args[0] !== "apply") return "";
        if (!args.includes("--reverse")) index += "+mod";
        else if (!index.includes("+mod")) throw new Error("patch does not apply");
        else if (!args.includes("--check")) index = index.replace("+mod", "");
        return "";
      },
      tree: async () => index,
      snapshot: async () => workspace,
      savedTree: async (saved?: string) => (saved ? "saved" : "base"),
      assertClean: async () => workspace,
      async replace(before: string, after: string) {
        if (workspace !== before) throw new Error("The draft changed. Review it again.");
        workspace = after;
      },
      patch: async () => "delta",
    };
    const commit = commitReviewed<string, FakeState>(
      state,
      repo,
      {
        operation: "install",
        patches: [{ id: "editor:dark", name: "Fixed Dark Mode", patch: "diff" }],
        signal: new AbortController().signal,
      },
      {
        build: async () => {
          workspace = agentDraft;
          return "dark-edition";
        },
        verify: async () => {},
        publish: async (_, next) => {
          state = next;
        },
        retire: async () => {},
      },
    );
    if (agentDraft.includes("+mod")) {
      await commit;
      expect(state.saved).toBe("dark-edition");
    } else {
      await expect(commit).rejects.toThrow("draft changed during installation");
      expect(state.saved).toBe("saved-edition");
    }
    expect(workspace).toBe(agentDraft);
    expect(state.pendingTree).toBeUndefined();
  }
});

it.each([
  ["blocked-preview", "install"],
  ["operation-unavailable", "undo"],
  ["stale-revision", "update"],
  ["deletion-prevented", "update"],
  ["no-change", "install"],
] as const)("reports %s without publishing or starting a build", async (kind, operation) => {
  const publish = vi.fn(async () => {});
  const build = vi.fn(async () => "built");
  const patch = {
    id: "test:original",
    name: "Test",
    patch: "original",
    ...(kind === "deletion-prevented" && { replacement: { id: "test:new", patch: "next" } }),
  };
  await expect(
    commitReviewed<string, FakeState>(
      kind === "blocked-preview" ? { preview: "open" } : {},
      {
        indexed: async () => "",
        tree: async () => "saved",
        savedTree: async () => "saved",
        snapshot: async () => "saved",
        assertClean: async () => "saved",
        replace: async () => {},
        patch: async () => "deleted file mode 100644",
      },
      { operation, patches: [patch], signal: new AbortController().signal },
      { build, publish, verify: async () => {}, retire: async () => {} },
    ),
  ).rejects.toMatchObject({ failure: { kind } });
  expect(build).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

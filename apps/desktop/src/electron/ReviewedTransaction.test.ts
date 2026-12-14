import { expect, it } from "vite-plus/test";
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
  ).rejects.toBeInstanceOf(ReviewedConflict);

  expect(workspaceTree).toBe("saved-tree");
  expect(diskState.pendingTree).toBeUndefined();
  expect(published).toHaveLength(1);
});

it("clears stale pendingTree when workspace already matches saved before a conflict", async () => {
  const workspaceTree = "saved-tree";
  let diskState: FakeState = { saved: "saved-edition", pendingTree: "older-pending-tree" };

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
    async assertClean() {
      return workspaceTree;
    },
    async replace() {
      throw new Error("should not replace an already-clean workspace");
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
        publish: async (_old, next) => {
          diskState = next;
        },
        retire: async () => {},
      },
    ),
  ).rejects.toBeInstanceOf(ReviewedConflict);

  expect(diskState.pendingTree).toBeUndefined();
});

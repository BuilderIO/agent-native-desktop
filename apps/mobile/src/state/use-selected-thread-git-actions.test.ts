import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentId,
  ThreadId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import type { VcsListRefsResult } from "@t3tools/contracts";
import type { EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import { resolveAutoFeatureBranchName } from "@t3tools/shared/git";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { mSource } from "gt-react-native";
import { AsyncResult, Atom } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  scopes: new Set<string>(),
  primaryScopes: new Set<string>(),
  branch: "main",
  worktrees: [] as string[],
  thread: {
    id: "thread",
    environmentId: "environment",
    branch: "main",
    worktreePath: null as string | null,
    modelSelection: { instanceId: "opencode", model: "opencode/big-pickle" },
  },
  serverConfig: {
    environment: { capabilities: { chatTextModelPick: true } as Record<string, boolean> },
  },
  commits: 0,
  pushes: 0,
  actionCwds: [] as (string | null)[],
  runAction: vi.fn(),
  savePick: vi.fn(),
  repositoryActions: [] as { cwd: string }[],
  metadataRequests: [] as { environmentId: string; branch: string }[],
  results: [] as { type: string; description?: string }[],
  afterGitAction: undefined as (() => void) | undefined,
  statusRefreshes: 0,
  readRefs: vi.fn(),
  cachedRefs: [] as VcsListRefsResult["refs"],
}));

vi.mock("react", () => ({
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
}));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  return { ...gt, useMessages: () => gt.mSource };
});
vi.mock("@effect/atom-react", () => ({ useAtomMount: () => {} }));
vi.mock("./session", () => ({
  useEnvironmentScope: (environmentId: unknown, scope: string) =>
    (environmentId === state.thread.environmentId ? state.scopes : state.primaryScopes).has(scope),
  readEnvironmentScope: (environmentId: unknown, scope: string) =>
    (environmentId === state.thread.environmentId ? state.scopes : state.primaryScopes).has(scope),
}));
vi.mock("./use-thread-selection", () => ({
  useThreadSelection: () => ({
    selectedThread: state.thread,
    selectedThreadProject: { workspaceRoot: "/repo" },
  }),
}));
vi.mock("./use-selected-thread-worktree", () => ({
  useSelectedThreadWorktree: () => ({
    selectedThreadCwd: "/repo",
    selectedThreadWorktreePath: null,
  }),
}));
vi.mock("./queries", () => ({
  useBranches: () => ({ data: { refs: state.cachedRefs }, refresh: () => {} }),
}));
vi.mock("./use-atom-command", () => ({ useAtomCommand: (command: unknown) => command }));
vi.mock("./atom-registry", async () => ({
  appAtomRegistry: (await import("effect/reactivity")).AtomRegistry.make(),
}));
vi.mock("./server", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentServerConfigsAtom: Atom.make(new Map([["environment", state.serverConfig]])),
  };
});
vi.mock("./shell", async () => {
  const { Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  const { appAtomRegistry } = await import("./atom-registry");
  const shellStateAtom = Atom.make({
    snapshot: Option.some({
      threads: [
        {
          id: "thread",
          modelSelection: { instanceId: "opencode", model: "opencode/big-pickle" },
        },
      ],
    }),
    status: "live" as const,
    error: Option.none(),
    generation: 1,
    removedAt: new Map(),
  });
  return {
    environmentShell: { stateValueAtom: () => shellStateAtom },
    confirmedThreadModelSelection: (_environmentId: string, threadId: string) =>
      Option.getOrNull(appAtomRegistry.get(shellStateAtom).snapshot)?.threads.find(
        (thread) => thread.id === threadId,
      )?.modelSelection,
  };
});
vi.mock("./use-remote-environment-registry", () => ({
  environmentConnectedAtom: () => null,
  setPendingConnectionError: () => {},
}));
vi.mock("./use-vcs-action-state", () => ({
  showGitActionResult: (result: { type: string; description?: string }) =>
    state.results.push(result),
  noteRepositoryGitAction: (action: { cwd: string }) => state.repositoryActions.push(action),
}));
vi.mock("../lib/uuid", () => ({ uuidv4: () => "action" }));
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: state.savePick,
}));
vi.mock("../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("./queued-run-edit", () => ({
  activeComposerDraftKey: (key: string) => key,
  getQueuedRunEdit: () => null,
}));
vi.mock("./threads", () => ({
  environmentThreadShells: {
    threadShellAtom: () =>
      Atom.make({
        ...state.thread,
        hasPendingUserInput: true,
      }),
  },
  threadEnvironment: {
    updateMetadata: async ({
      environmentId,
      input,
    }: {
      environmentId: string;
      input: { branch: string; worktreePath: string | null };
    }) => {
      state.metadataRequests.push({ environmentId, branch: input.branch });
      if (!state.scopes.has(AuthOrchestrationOperateScope)) {
        return AsyncResult.failure(Cause.fail(new Error("Task operation denied")));
      }
      Object.assign(state.thread, input);
      return AsyncResult.success(undefined);
    },
  },
}));
vi.mock("./vcs", () => ({
  vcsEnvironment: {
    readRefs: state.readRefs,
    refreshStatus: async () => {
      state.statusRefreshes += 1;
      return AsyncResult.success({ refName: state.branch });
    },
    switchRef: async ({ input }: { input: { refName: string } }) => {
      state.branch = input.refName;
      state.afterGitAction?.();
      return AsyncResult.success({ refName: state.branch });
    },
    createRef: async ({ input }: { input: { refName: string } }) => {
      state.branch = input.refName;
      state.afterGitAction?.();
      return AsyncResult.success({ refName: state.branch });
    },
    createWorktree: async ({ input }: { input: { newRefName: string } }) => {
      state.worktrees.push("/repo-worktree");
      state.afterGitAction?.();
      return AsyncResult.success({
        worktree: { path: "/repo-worktree", refName: input.newRefName },
      });
    },
    pull: async () => AsyncResult.success({ status: "pulled", refName: state.branch }),
  },
  vcsActionManager: {
    track: (_registry: unknown, _target: unknown, _operation: unknown, run: () => unknown) => run(),
    runStackedAction:
      (target: { cwd: string | null }) =>
      async (input: { action: string; featureBranch?: boolean }) => {
        state.actionCwds.push(target.cwd);
        state.runAction(input);
        if (input.featureBranch) state.branch = "feature";
        if (input.action === "commit") state.commits += 1;
        if (input.action === "push") state.pushes += 1;
        state.afterGitAction?.();
        return AsyncResult.success({
          branch: input.featureBranch
            ? { status: "created", name: "feature" }
            : { status: "skipped_not_requested" },
          toast: { title: "Done", description: "Done", cta: { kind: "none" } },
        });
      },
  },
}));

import * as Dialog from "../components/ui/Dialog";
import { selectThreadModel } from "./thread-model-selection";
import { appAtomRegistry } from "./atom-registry";
import { composerDraftsAtom, getComposerDraftSnapshot } from "./use-composer-drafts";
import { environmentShell } from "./shell";

function confirmedShellState(
  modelSelection: {
    readonly instanceId: string;
    readonly model: string;
  },
  status: EnvironmentShellState["status"] = "live",
): EnvironmentShellState {
  return {
    snapshot: Option.some({
      threads: [{ id: state.thread.id, modelSelection }],
    }),
    status,
    error: Option.none(),
    generation: 1,
    removedAt: new Map(),
  } as unknown as EnvironmentShellState;
}
import { useSelectedThreadGitActions } from "./use-selected-thread-git-actions";

describe("thread Git mutation permissions", () => {
  beforeEach(() => {
    state.scopes = new Set([AuthSourceControlWriteScope]);
    state.primaryScopes = new Set([AuthSourceControlWriteScope, AuthOrchestrationOperateScope]);
    state.branch = "main";
    state.worktrees = [];
    state.thread.branch = "main";
    state.thread.worktreePath = null;
    state.thread.modelSelection = { instanceId: "opencode", model: "opencode/big-pickle" };
    state.serverConfig.environment.capabilities = { chatTextModelPick: true };
    appAtomRegistry.set(
      environmentShell.stateValueAtom(
        EnvironmentId.make("environment"),
      ) as Atom.Writable<EnvironmentShellState>,
      confirmedShellState({ instanceId: "opencode", model: "opencode/big-pickle" }),
    );
    vi.mocked(Dialog.alert).mockClear();
    state.commits = 0;
    state.pushes = 0;
    state.actionCwds = [];
    state.runAction.mockClear();
    state.savePick.mockClear();
    state.repositoryActions = [];
    state.metadataRequests = [];
    state.results = [];
    state.afterGitAction = undefined;
    state.statusRefreshes = 0;
  });

  it.each([false, true])(
    "requires task permission before creating and attaching a worktree: %s",
    async (canOperate) => {
      if (canOperate) state.scopes.add(AuthOrchestrationOperateScope);
      const actions = useSelectedThreadGitActions();
      const result = await actions.onCreateSelectedThreadWorktree({
        baseBranch: "main",
        newBranch: "feature/task",
      });
      expect(result).toEqual(
        canOperate ? { worktree: { path: "/repo-worktree", refName: "feature/task" } } : null,
      );
      expect(state.worktrees).toEqual(canOperate ? ["/repo-worktree"] : []);
      expect(state.thread.worktreePath).toBe(canOperate ? "/repo-worktree" : null);
      expect(state.thread.branch).toBe(canOperate ? "feature/task" : "main");
    },
  );

  it.each(["acknowledged", "failed"] as const)(
    "holds a local pick while a question is open and the save is pending; %s decides whether it stays",
    async (outcome) => {
      state.scopes.add(AuthOrchestrationOperateScope);
      const actions = useSelectedThreadGitActions();
      const reply = Promise.withResolvers<AsyncResult.AsyncResult<void, Error>>();
      state.savePick.mockReturnValueOnce(reply.promise);
      const local = { instanceId: ProviderInstanceId.make("opencode"), model: "lab/local" };
      const ref = {
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread"),
      };
      vi.useFakeTimers();
      try {
        selectThreadModel(ref, local, mSource);
        expect(state.savePick).toHaveBeenCalledOnce();
        expect(getComposerDraftSnapshot("environment:thread").modelSelectionBase).toEqual({
          instanceId: "opencode",
          model: "opencode/big-pickle",
        });
        await actions.onRunSelectedThreadGitAction({ action: "commit" });
        reply.resolve(
          outcome === "acknowledged"
            ? AsyncResult.success(undefined)
            : AsyncResult.failure(Cause.fail(new Error("offline"))),
        );
        await reply.promise;
        const settled = getComposerDraftSnapshot("environment:thread");
        if (outcome === "acknowledged") {
          expect(settled.modelSelection).toEqual(local);
          expect(settled.modelSelectionBase).toEqual({
            instanceId: "opencode",
            model: "opencode/big-pickle",
          });
        } else {
          expect(settled.modelSelection).toBeUndefined();
          expect(settled.modelSelectionBase).toBeUndefined();
        }
        expect(vi.mocked(Dialog.alert)).toHaveBeenCalledTimes(outcome === "acknowledged" ? 0 : 1);
        await actions.onRunSelectedThreadGitAction({ action: "create_pr" });
        expect(state.runAction.mock.calls.map(([input]) => input.pickedModelSelection)).toEqual(
          outcome === "acknowledged" ? [local, local] : [local, undefined],
        );
      } finally {
        vi.useRealTimers();
        appAtomRegistry.set(composerDraftsAtom, {});
      }
    },
  );

  it("ends a local pick without an error when its save is interrupted by a lost connection", async () => {
    state.scopes.add(AuthOrchestrationOperateScope);
    const actions = useSelectedThreadGitActions();
    const reply = Promise.withResolvers<AsyncResult.AsyncResult<void, Error>>();
    state.savePick.mockReturnValueOnce(reply.promise);
    const local = { instanceId: ProviderInstanceId.make("opencode"), model: "lab/local" };
    const ref = {
      environmentId: EnvironmentId.make("environment"),
      threadId: ThreadId.make("thread"),
    };
    vi.useFakeTimers();
    try {
      selectThreadModel(ref, local, mSource);
      expect(getComposerDraftSnapshot("environment:thread").modelSelection).toEqual(local);
      await actions.onRunSelectedThreadGitAction({ action: "commit" });
      reply.resolve(AsyncResult.failure(Cause.interrupt()));
      await reply.promise;
      const settled = getComposerDraftSnapshot("environment:thread");
      expect(settled.modelSelection).toBeUndefined();
      expect(settled.modelSelectionBase).toBeUndefined();
      expect(Dialog.alert).not.toHaveBeenCalled();
      await actions.onRunSelectedThreadGitAction({ action: "push" });
      expect(state.runAction.mock.calls.map(([input]) => input.pickedModelSelection)).toEqual([
        local,
        undefined,
      ]);
    } finally {
      vi.useRealTimers();
      appAtomRegistry.set(composerDraftsAtom, {});
    }
  });

  it("does not run a Git action with an unsaved pick on a server without picked-model support", async () => {
    state.serverConfig.environment.capabilities = {};
    const local = { instanceId: ProviderInstanceId.make("opencode"), model: "lab/local" };
    appAtomRegistry.set(composerDraftsAtom, {
      "environment:thread": { text: "", attachments: [], modelSelection: local },
    });
    try {
      const actions = useSelectedThreadGitActions();
      expect(await actions.onRunSelectedThreadGitAction({ action: "commit" })).toBeNull();
      expect(state.runAction).not.toHaveBeenCalled();
      expect(state.results).toEqual([
        expect.objectContaining({
          type: "error",
          description: expect.stringContaining("Update the server"),
        }),
      ]);
    } finally {
      appAtomRegistry.set(composerDraftsAtom, {});
    }
  });

  it("runs Git actions without a pick field when the pick is already saved, even without picked-model support", async () => {
    state.serverConfig.environment.capabilities = {};
    const saved = { instanceId: ProviderInstanceId.make("opencode"), model: "opencode/big-pickle" };
    appAtomRegistry.set(composerDraftsAtom, {
      "environment:thread": { text: "", attachments: [], modelSelection: saved },
    });
    try {
      const actions = useSelectedThreadGitActions();
      await actions.onRunSelectedThreadGitAction({ action: "commit" });
      expect(state.runAction).toHaveBeenCalledOnce();
      expect(state.runAction.mock.lastCall?.[0]).not.toHaveProperty("pickedModelSelection");
      appAtomRegistry.set(composerDraftsAtom, {});
      await actions.onRunSelectedThreadGitAction({ action: "push" });
      expect(state.runAction).toHaveBeenCalledTimes(2);
      expect(state.runAction.mock.lastCall?.[0]).not.toHaveProperty("pickedModelSelection");
    } finally {
      appAtomRegistry.set(composerDraftsAtom, {});
    }
  });

  it("sends a pending pick for Git actions when the displayed model is the pick but the server still has the old model", async () => {
    const local = { instanceId: ProviderInstanceId.make("opencode"), model: "lab/local" };
    // The optimistic save already shows the pick; the confirmed snapshot still has the old model.
    state.thread.modelSelection = { instanceId: "opencode", model: "lab/local" };
    appAtomRegistry.set(composerDraftsAtom, {
      "environment:thread": { text: "", attachments: [], modelSelection: local },
    });
    try {
      const actions = useSelectedThreadGitActions();
      await actions.onRunSelectedThreadGitAction({ action: "commit" });
      expect(state.runAction).toHaveBeenCalledWith(
        expect.objectContaining({ pickedModelSelection: local }),
      );
    } finally {
      appAtomRegistry.set(composerDraftsAtom, {});
    }
  });

  it("records the confirmed model as the base when the displayed model is a pending pick", async () => {
    const next = { instanceId: ProviderInstanceId.make("opencode"), model: "lab/local" };
    state.thread.modelSelection = { instanceId: "opencode", model: "lab/pending" };
    state.savePick.mockReturnValueOnce(Promise.resolve(AsyncResult.success(undefined)));
    try {
      selectThreadModel(
        { environmentId: EnvironmentId.make("environment"), threadId: ThreadId.make("thread") },
        next,
        mSource,
      );
      expect(getComposerDraftSnapshot("environment:thread").modelSelectionBase).toEqual({
        instanceId: "opencode",
        model: "opencode/big-pickle",
      });
    } finally {
      appAtomRegistry.set(composerDraftsAtom, {});
    }
  });

  it("A-B-A: sends the re-picked model on a capable server and blocks on an older one while saves are unfinished", async () => {
    state.scopes.add(AuthOrchestrationOperateScope);
    const modelA = {
      instanceId: ProviderInstanceId.make("opencode"),
      model: "opencode/big-pickle",
    };
    const modelB = { instanceId: ProviderInstanceId.make("opencode"), model: "lab/local" };
    const ref = {
      environmentId: EnvironmentId.make("environment"),
      threadId: ThreadId.make("thread"),
    };
    const bReply = Promise.withResolvers<AsyncResult.AsyncResult<void, Error>>();
    const aReply = Promise.withResolvers<AsyncResult.AsyncResult<void, Error>>();
    state.savePick.mockReturnValueOnce(bReply.promise).mockReturnValueOnce(aReply.promise);
    vi.useFakeTimers();
    try {
      selectThreadModel(ref, modelB, mSource);
      state.thread.modelSelection = { instanceId: "opencode", model: "lab/local" };
      selectThreadModel(ref, modelA, mSource);
      const actions = useSelectedThreadGitActions();
      await actions.onRunSelectedThreadGitAction({ action: "commit" });
      expect(state.runAction).toHaveBeenCalledWith(
        expect.objectContaining({ pickedModelSelection: modelA }),
      );
      state.serverConfig.environment.capabilities = {};
      expect(await actions.onRunSelectedThreadGitAction({ action: "push" })).toBeNull();
      expect(state.runAction).toHaveBeenCalledOnce();
      expect(state.results.at(-1)).toEqual(
        expect.objectContaining({
          type: "error",
          description: expect.stringContaining("Update the server"),
        }),
      );
    } finally {
      vi.useRealTimers();
      bReply.resolve(AsyncResult.success(undefined));
      aReply.resolve(AsyncResult.success(undefined));
      appAtomRegistry.set(composerDraftsAtom, {});
    }
  });

  it("A-B-A on an older server during synchronizing: blocks even after both saves settle", async () => {
    state.scopes.add(AuthOrchestrationOperateScope);
    const modelA = {
      instanceId: ProviderInstanceId.make("opencode"),
      model: "opencode/big-pickle",
    };
    const modelB = { instanceId: ProviderInstanceId.make("opencode"), model: "lab/local" };
    const ref = {
      environmentId: EnvironmentId.make("environment"),
      threadId: ThreadId.make("thread"),
    };
    const bReply = Promise.withResolvers<AsyncResult.AsyncResult<void, Error>>();
    const aReply = Promise.withResolvers<AsyncResult.AsyncResult<void, Error>>();
    state.savePick.mockReturnValueOnce(bReply.promise).mockReturnValueOnce(aReply.promise);
    vi.useFakeTimers();
    try {
      selectThreadModel(ref, modelB, mSource);
      state.thread.modelSelection = { instanceId: "opencode", model: "lab/local" };
      selectThreadModel(ref, modelA, mSource);
      const actions = useSelectedThreadGitActions();
      await actions.onRunSelectedThreadGitAction({ action: "commit" });
      expect(state.runAction).toHaveBeenCalledWith(
        expect.objectContaining({ pickedModelSelection: modelA }),
      );
      bReply.resolve(AsyncResult.success(undefined));
      aReply.resolve(AsyncResult.success(undefined));
      await bReply.promise;
      await aReply.promise;
      appAtomRegistry.set(
        environmentShell.stateValueAtom(
          EnvironmentId.make("environment"),
        ) as Atom.Writable<EnvironmentShellState>,
        confirmedShellState(
          { instanceId: "opencode", model: "opencode/big-pickle" },
          "synchronizing",
        ),
      );
      state.serverConfig.environment.capabilities = {};
      expect(await actions.onRunSelectedThreadGitAction({ action: "push" })).toBeNull();
      expect(state.runAction).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      appAtomRegistry.set(composerDraftsAtom, {});
    }
  });

  it("A-B-C: sends C for Git actions before and after B is confirmed", async () => {
    state.scopes.add(AuthOrchestrationOperateScope);
    const modelB = { instanceId: ProviderInstanceId.make("opencode"), model: "lab/local" };
    const modelC = { instanceId: ProviderInstanceId.make("claude"), model: "sonnet" };
    const ref = {
      environmentId: EnvironmentId.make("environment"),
      threadId: ThreadId.make("thread"),
    };
    const bReply = Promise.withResolvers<AsyncResult.AsyncResult<void, Error>>();
    state.savePick.mockReturnValueOnce(bReply.promise);
    vi.useFakeTimers();
    try {
      selectThreadModel(ref, modelB, mSource);
      state.thread.modelSelection = { instanceId: "opencode", model: "lab/local" };
      selectThreadModel(ref, modelC, mSource);
      expect(state.savePick).toHaveBeenCalledOnce();
      const actions = useSelectedThreadGitActions();
      await actions.onRunSelectedThreadGitAction({ action: "commit" });
      expect(state.runAction).toHaveBeenCalledWith(
        expect.objectContaining({ pickedModelSelection: modelC }),
      );
      appAtomRegistry.set(
        environmentShell.stateValueAtom(
          EnvironmentId.make("environment"),
        ) as Atom.Writable<EnvironmentShellState>,
        confirmedShellState({ instanceId: "opencode", model: "lab/local" }),
      );
      await actions.onRunSelectedThreadGitAction({ action: "push" });
      expect(state.runAction).toHaveBeenCalledTimes(2);
      expect(state.runAction.mock.lastCall?.[0]).toEqual(
        expect.objectContaining({ pickedModelSelection: modelC }),
      );
    } finally {
      vi.useRealTimers();
      bReply.resolve(AsyncResult.success(undefined));
      appAtomRegistry.set(composerDraftsAtom, {});
    }
  });

  it.each(["commit", "push", "create_pr", "commit_push", "commit_push_pr"] as const)(
    "reads the thread pick at dispatch for %s",
    async (action) => {
      const actions = useSelectedThreadGitActions();
      const pickedModelSelection = {
        instanceId: ProviderInstanceId.make("opencode"),
        model: "lab/local",
      };
      const draft = { text: "", attachments: [], modelSelection: pickedModelSelection };
      appAtomRegistry.set(composerDraftsAtom, { "environment:thread": draft });
      try {
        await actions.onRunSelectedThreadGitAction({ action });
        expect(state.runAction).toHaveBeenCalledWith(
          expect.objectContaining({ action, threadId: "thread", pickedModelSelection }),
        );
      } finally {
        appAtomRegistry.set(composerDraftsAtom, {});
      }
      await actions.onRunSelectedThreadGitAction({ action });
      expect(state.runAction.mock.lastCall?.[0]).not.toHaveProperty("pickedModelSelection");
    },
  );

  it("keeps ordinary commits and pushes available without task permission", async () => {
    const actions = useSelectedThreadGitActions();
    await actions.onRunSelectedThreadGitAction({ action: "commit" });
    await actions.onRunSelectedThreadGitAction({ action: "push" });
    expect(state.commits).toBe(1);
    expect(state.pushes).toBe(1);
    expect(state.thread.branch).toBe("main");
    expect(state.metadataRequests).toEqual([]);
  });

  it("runs a tracked repository's actions in its folder without touching the thread", async () => {
    const actions = useSelectedThreadGitActions({
      key: "/repo/api",
      cwd: "/repo/api",
      name: "api",
    });
    expect(actions.canChangeThreadBranch).toBe(false);
    expect(actions.canCreateFeatureBranch).toBe(true);
    expect(
      await actions.onRunSelectedThreadGitAction({ action: "commit", featureBranch: true }),
    ).not.toBeNull();
    expect(await actions.onCreateSelectedThreadBranch("feature/api")).toEqual({
      refName: "feature/api",
    });
    expect(
      await actions.onCreateSelectedThreadWorktree({ baseBranch: "main", newBranch: "feature" }),
    ).toBeNull();
    expect(state.actionCwds).toEqual(["/repo/api"]);
    expect(state.repositoryActions.map((action) => action.cwd)).toEqual(["/repo/api", "/repo/api"]);
    expect(state.worktrees).toEqual([]);
    expect(state.thread.branch).toBe("main");
    expect(state.metadataRequests).toEqual([]);
    expect(state.results.map((result) => result.type)).toEqual(["success"]);
  });

  it.each(["create", "checkout", "worktree"] as const)(
    "returns the accepted %s result when only source-control permission is revoked after Git",
    async (operation) => {
      state.scopes.add(AuthOrchestrationOperateScope);
      state.afterGitAction = () => state.scopes.delete(AuthSourceControlWriteScope);
      const actions = useSelectedThreadGitActions();
      const result =
        operation === "create"
          ? await actions.onCreateSelectedThreadBranch("feature/task")
          : operation === "checkout"
            ? await actions.onCheckoutSelectedThreadBranch("feature/task")
            : await actions.onCreateSelectedThreadWorktree({
                baseBranch: "main",
                newBranch: "feature/task",
              });
      expect(result).toEqual(
        operation === "worktree"
          ? { worktree: { path: "/repo-worktree", refName: "feature/task" } }
          : { refName: "feature/task" },
      );
      expect(state.thread.branch).toBe("feature/task");
      expect(state.metadataRequests).toHaveLength(1);
      expect(state.results).toEqual([]);
    },
  );
});

describe("automatic feature branch refs", () => {
  const empty: VcsListRefsResult = {
    refs: [],
    isRepo: true,
    hasPrimaryRemote: true,
    nextCursor: null,
    totalCount: 0,
  };

  it.each([true])("awaits fresh refs before naming, cached: %s", async (cached) => {
    const request = Promise.withResolvers<VcsListRefsResult>();
    state.cachedRefs = cached
      ? [
          {
            name: "old-branch",
            isRemote: false,
            current: false,
            isDefault: false,
            worktreePath: null,
          },
        ]
      : [];
    state.readRefs.mockReturnValue(request.promise.then(AsyncResult.success));
    let settled = false;
    const refresh = useSelectedThreadGitActions()
      .refreshSelectedThreadBranches()
      .then((refs) => {
        settled = true;
        return refs;
      });
    await Promise.resolve();
    expect(settled).toBe(false);
    const local = {
      name: "feature/update",
      isRemote: false,
      current: false,
      isDefault: false,
      worktreePath: null,
    };
    request.resolve({
      ...empty,
      refs: [local],
      totalCount: 1,
    });
    const refs = await refresh;
    expect(refs).toEqual([local]);
    expect(resolveAutoFeatureBranchName(refs!.map((ref) => ref.name))).toBe("feature/update-2");
    expect(state.readRefs).toHaveBeenCalledWith({
      environmentId: "environment",
      input: { cwd: "/repo", refKind: "local", limit: 100, cursor: 0, refresh: true },
    });
  });

  it("reads every local ref page before naming", async () => {
    const ref = (name: string) => ({
      name,
      isRemote: false,
      current: name === "main",
      isDefault: name === "main",
      worktreePath: null,
    });
    const firstPage = [
      ref("main"),
      ...Array.from({ length: 99 }, (_, index) => ref(`bugfix/${String(index).padStart(3, "0")}`)),
    ];
    state.readRefs
      .mockReset()
      .mockResolvedValueOnce(
        AsyncResult.success({ ...empty, refs: firstPage, nextCursor: 100, totalCount: 101 }),
      )
      .mockResolvedValueOnce(
        AsyncResult.success({ ...empty, refs: [ref("feature/update")], totalCount: 101 }),
      );
    const refs = await useSelectedThreadGitActions().refreshSelectedThreadBranches();
    expect(resolveAutoFeatureBranchName(refs!.map((branch) => branch.name))).toBe(
      "feature/update-2",
    );
    expect(state.readRefs).toHaveBeenCalledTimes(2);
    expect(state.readRefs).toHaveBeenNthCalledWith(2, {
      environmentId: "environment",
      input: { cwd: "/repo", refKind: "local", limit: 100, cursor: 100, refresh: false },
    });
  });
});

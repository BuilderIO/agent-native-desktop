import "~/index.css";
import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthSourceControlWriteScope, type AuthSessionState } from "@t3tools/contracts/auth";
import { TextGenerationError, type VcsRef } from "@t3tools/contracts/git";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { ThreadIssueLink } from "@t3tools/contracts/issue";
import { type ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const decodeIssueLink = Schema.decodeUnknownSync(ThreadIssueLink);
const SCRATCH_ROOT = "/home/user/.t3/scratch";

const state = vi.hoisted(() => ({
  workspaceRoot: "",
  folder: "",
  pullRequests: [] as unknown[],
  issues: [] as unknown[],
  configLoaded: true,
  serverPicksWorktreeBase: false,
  configAtom: null as unknown,
  hasServerThread: true,
  modelSelection: undefined as ModelSelection | undefined,
  useCommitHook: false,
  stacked: vi.fn(),
  trackedFolders: [] as string[],
  statusAtom: null as unknown,
  refsAtom: null as unknown,
  commitHook: Promise.withResolvers<{ createdBranch?: string }>(),
}));

// The read of t3.json is a cache: a re-read is the only way to see what is on disk now.
const t3File = vi.hoisted(() => ({
  disk: "",
  cached: "",
  listeners: new Set<() => void>(),
}));

vi.mock(import("~/branding"), async (original) => ({
  ...(await original()),
  IS_AGENT_NATIVE: false,
}));

vi.mock(import("~/components/files/projectFilesQueryState"), async (importOriginal) => {
  const actual = await importOriginal();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    useProjectFileQuery: ((_environmentId: unknown, _cwd: string, relativePath: string | null) => {
      const contents = useSyncExternalStore(
        (listener) => {
          t3File.listeners.add(listener);
          return () => t3File.listeners.delete(listener);
        },
        () => t3File.cached,
      );
      const refresh = () => {
        t3File.cached = t3File.disk;
        for (const listener of t3File.listeners) listener();
      };
      const data =
        relativePath === "t3.json" && contents !== ""
          ? { relativePath, contents, byteLength: contents.length, truncated: false }
          : null;
      return {
        data,
        error: null,
        isPending: false,
        readError: null,
        isNotFile: false,
        isFile: data !== null,
        refresh,
      };
    }) as never,
  };
});

vi.mock(import("~/state/entities"), async (importOriginal) => {
  const threadShell = (ref: unknown) =>
    ref === null || !state.hasServerThread
      ? null
      : {
          id: "thread",
          environmentId: "environment",
          projectId: "project",
          modelSelection: state.modelSelection,
          worktreePath: state.folder,
          branch: null,
          runtime: null,
          pullRequests: state.pullRequests,
          issues: state.issues,
        };
  return {
    ...(await importOriginal()),
    useProject: ((ref: unknown) =>
      ref === null
        ? null
        : {
            id: "project",
            environmentId: "environment",
            title: state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain",
            workspaceRoot: state.workspaceRoot,
            scripts: [],
            trackedFolders: state.trackedFolders,
          }) as never,
    useProjects: (() => []) as never,
    useQuietThreadShell: threadShell as never,
    readThreadShell: threadShell as never,
    useThreadIssueLinks: (() => state.issues) as never,
    useServerConfigs: (() =>
      new Map(
        state.configLoaded
          ? [
              [
                EnvironmentId.make("environment"),
                {
                  scratchWorkspaceRoot: SCRATCH_ROOT,
                  environment: {
                    capabilities: {
                      pullRequests: true,
                      worktreeLaunchDefaultBaseRef: state.serverPicksWorktreeBase,
                    },
                  },
                },
              ],
            ]
          : [],
      )) as never,
    useServerConfigEnvironmentIds: () =>
      new Set(state.configLoaded ? [EnvironmentId.make("environment")] : []),
  };
});
vi.mock(import("~/state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => state.configAtom) as never,
    },
  };
});
vi.mock(import("~/state/session"), async (importOriginal) => {
  const actual = await importOriginal();
  const session = Atom.make(
    AsyncResult.success({
      authenticated: true,
      scopes: [AuthSourceControlWriteScope],
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["bearer-access-token"],
        sessionCookieName: "t3_session",
      },
    } as const satisfies AuthSessionState),
  );
  return {
    ...actual,
    useEnvironmentScope: (_environmentId, scope) => scope === AuthSourceControlWriteScope,
    readEnvironmentScope: (_environmentId, scope) => scope === AuthSourceControlWriteScope,
    environmentSession: {
      ...actual.environmentSession,
      sessionStateAtom: (() => session) as never,
    },
  };
});
// Neither folder is a repository by default, which is what the server reports for both.
vi.mock(import("~/state/vcs"), async (importOriginal) => {
  const actual = await importOriginal();
  const notARepo = Atom.make(
    AsyncResult.success({
      isRepo: false,
      hasPrimaryRemote: false,
      isDefaultRef: false,
      refName: null,
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
      hasUpstream: false,
      aheadCount: 0,
      behindCount: 0,
      aheadOfDefaultCount: 0,
      pr: null,
    }),
  );
  return {
    ...actual,
    vcsEnvironment: {
      ...actual.vcsEnvironment,
      status: vi.fn(() => state.statusAtom ?? notARepo) as never,
      listRefs: (() => state.refsAtom) as never,
      refreshLocalStatusForPicker: {
        ...actual.vcsEnvironment.refreshLocalStatusForPicker,
        run: () => Effect.void,
      } as never,
      switchRef: {
        ...actual.vcsEnvironment.switchRef,
        run: (_registry: unknown, target: { input: { refName: string } }) =>
          Effect.succeed({ refName: target.input.refName }),
      } as never,
    },
    // Every commit waits for the hook, which rejects it.
    vcsActionManager: {
      ...actual.vcsActionManager,
      runStackedAction: () => ({
        label: "commit",
        run: (_registry, input) =>
          Effect.promise(() => state.commitHook.promise).pipe(
            Effect.tap((created) =>
              Effect.sync(() =>
                input.onProgress?.({
                  actionId: input.actionId,
                  cwd: state.folder,
                  action: input.action,
                  kind: "action_failed",
                  phase: "commit",
                  message: "Rejected by hook",
                  ...created,
                }),
              ),
            ),
            Effect.andThen(Effect.fail("Rejected by hook")),
          ),
      }),
    },
  };
});

vi.mock(import("~/state/sourceControlActions"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useGitStackedAction: (scope) => {
      const action = actual.useGitStackedAction(scope);
      return state.useCommitHook
        ? action
        : {
            ...action,
            run: state.stacked,
            isAllowed: true,
            isPending: false,
            error: null,
            resetError: () => {},
          };
    },
  };
});

import ThreadGitActionsControl from "../GitActionsControl";
import { render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { vcsEnvironment } from "../../state/vcs";
import { useThreadRepositoryPinsStore } from "../../threadRepositoryPinsStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { GitActionsControl } from "../GitActionsControl";
import { PopoverCreateHandle } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { ThreadDetailsPanel } from "./ThreadDetailsPanel";
import { ThreadDetailsContext } from "./ThreadDetailsUsage";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const container = { width: 1200, height: 800 };
const placement = { x: 908, y: 0, right: 12, width: 280, height: 400 } as const;

function setup(input: {
  useCommitHook?: boolean;
  workspaceRoot: string;
  folder: string;
  pullRequests?: ThreadPullRequestLink[];
  issues?: ThreadIssueLink[];
  configLoaded?: boolean;
  serverPicksWorktreeBase?: boolean;
  hasServerThread?: boolean;
  modelSelection?: ModelSelection;
  repo?: {
    currentBranch: string;
    aheadOfDefaultCount?: number;
    openPr?: boolean;
    refs: readonly VcsRef[];
    branchChanges?: { baseRef: string; insertions: number; deletions: number };
  };
  workingTree?: { files?: readonly string[]; insertions: number; deletions: number };
  draftId?: DraftId;
}) {
  state.configLoaded = input.configLoaded ?? true;
  state.serverPicksWorktreeBase = input.serverPicksWorktreeBase ?? false;
  if (state.configAtom === null) {
    state.configAtom = Atom.make<unknown>(undefined);
  }
  appAtomRegistry.set(
    state.configAtom as Atom.Writable<unknown>,
    state.configLoaded
      ? {
          scratchWorkspaceRoot: SCRATCH_ROOT,
          environment: { capabilities: { pullRequests: true } },
          settings: {},
        }
      : undefined,
  );
  state.workspaceRoot = input.workspaceRoot;
  state.folder = input.folder;
  state.trackedFolders = [];
  state.pullRequests = input.pullRequests ?? [];
  state.issues = input.issues ?? [];
  state.hasServerThread = input.hasServerThread ?? true;
  state.modelSelection = input.modelSelection;
  state.useCommitHook = input.useCommitHook ?? false;
  state.statusAtom = input.repo
    ? Atom.make(
        AsyncResult.success({
          isRepo: true,
          hasPrimaryRemote: true,
          isDefaultRef: false,
          refName: input.repo.currentBranch,
          branchChanges: input.repo.branchChanges,
          hasWorkingTreeChanges: input.workingTree !== undefined,
          workingTree: {
            rootPath: input.workspaceRoot,
            files: (input.workingTree?.files ?? (input.workingTree ? ["note.txt"] : [])).map(
              (path) => ({
                path,
                insertions: 1,
                deletions: 0,
              }),
            ),
            insertions: input.workingTree?.insertions ?? 0,
            deletions: input.workingTree?.deletions ?? 0,
          },
          hasUpstream: false,
          aheadCount: 0,
          behindCount: 0,
          aheadOfDefaultCount: input.repo.aheadOfDefaultCount ?? 0,
          pr: input.repo.openPr
            ? { state: "open", number: 1, title: "Example", url: "https://example.com/pull/1" }
            : null,
        }),
      )
    : null;
  state.refsAtom = input.repo
    ? Atom.make(
        AsyncResult.success({
          refs: input.repo.refs,
          isRepo: true,
          hasPrimaryRemote: true,
          nextCursor: null,
          totalCount: input.repo.refs.length,
        }),
      )
    : null;
  state.commitHook = Promise.withResolvers();
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    openChanges: vi.fn(),
    [Symbol.dispose]: () => {
      if (input.draftId) useComposerDraftStore.getState().clearDraftThread(input.draftId);
      anchor.remove();
    },
  };
}

const machines = (["This Mac", "Server"] as const).map((label, index) => ({
  environmentId: EnvironmentId.make(index === 0 ? "environment" : "other"),
  projectId: ProjectId.make("project"),
  label,
  isPrimary: index === 0,
  machine: "server" as const,
}));

function Panel({
  fixture,
  draftId,
  draftEnvMode,
  worktreePath,
  isGitRepo = false,
  offersWorkspaceModes = false,
  forceNewWorktree = false,
  onMachines = false,
  withScripts = false,
}: {
  fixture: ReturnType<typeof setup>;
  draftId?: DraftId;
  /** Renders an unsent draft in this mode instead of a started thread. */
  draftEnvMode?: "local" | "worktree";
  worktreePath?: string | null;
  isGitRepo?: boolean;
  offersWorkspaceModes?: boolean;
  forceNewWorktree?: boolean;
  onMachines?: boolean;
  withScripts?: boolean;
}) {
  const noop = () => {};
  const scriptResult = async () => ({ ok: true }) as never;
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <ChatCanvasContext
        value={{
          container,
          lane: { padding: 48, minChatWidth: 640 },
          layout: resolveChatCanvasLayout({ container, preview: null }),
          previewKey: null,
          measureDetailsCard: noop,
          detailsCardTopInset: 0,
          preferredDetailsCard: placement,
          detailsCardPlacement: placement,
        }}
      >
        <ThreadDetailsPanel
          anchor={fixture.anchor}
          handle={fixture.handle}
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          projectId={ProjectId.make("project")}
          {...(draftId ? { draftId } : {})}
          composerDraftTarget={draftId ?? threadRef}
          worktreePath={
            worktreePath !== undefined
              ? worktreePath
              : draftEnvMode === undefined
                ? state.folder
                : null
          }
          isServerThread={draftEnvMode === undefined}
          activeProjectName={state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain"}
          activeProjectScripts={withScripts ? [] : undefined}
          preferredScriptId={null}
          keybindings={[]}
          availableEditors={[]}
          showOpenInPicker={false}
          openInShortcutEnabled={false}
          gitCwd={state.folder}
          workspaceMutationId={null}
          isGitRepo={isGitRepo}
          offersWorkspaceModes={offersWorkspaceModes}
          forceNewWorktree={forceNewWorktree}
          envLocked={draftEnvMode === undefined}
          availableEnvironments={onMachines ? machines : []}
          {...(onMachines ? { onEnvironmentChange: noop } : {})}
          onEnvModeChange={noop}
          envMode={draftEnvMode ?? "local"}
          startFromOrigin={false}
          onStartFromOriginChange={noop}
          onComposerFocusRequest={noop}
          onOpenChanges={fixture.openChanges}
          onRunProjectScript={noop}
          onAddProjectScript={scriptResult}
          onUpdateProjectScript={scriptResult}
          onDeleteProjectScript={scriptResult}
          usage={{} as never}
          taskList={null}
        />
      </ChatCanvasContext>
    </RegistryContext.Provider>
  );
}

it("opens the branch totals shown on a draft's Changes row", async () => {
  const draftId = DraftId.make("branch-changes");
  const worktreePath = "/work/repo/.t3/worktrees/feature";
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: worktreePath,
    hasServerThread: false,
    repo: {
      currentBranch: "feature",
      refs: [{ name: "feature", current: true, isDefault: false, worktreePath }],
      branchChanges: { baseRef: "main", insertions: 150, deletions: 97 },
    },
    draftId,
  });
  await using _screen = await render(
    <Panel
      fixture={fixture}
      draftId={draftId}
      draftEnvMode="worktree"
      worktreePath={worktreePath}
      isGitRepo
    />,
  );
  const changesRow = page.getByRole("button", {
    name: /^Changes\s*vs main\s*150 additions, 97 deletions/,
  });
  await expect.element(changesRow).toBeEnabled();
  await changesRow.click();
  expect(fixture.openChanges).toHaveBeenCalledExactlyOnceWith(null, "branch");
});

it("updates the draft base branch instead of checking out a previous worktree when forceNewWorktree is set", async () => {
  const worktreePath = "/work/repo/.t3/worktrees/prev";
  const draftId = DraftId.make("multi-model-draft");
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: worktreePath,
    hasServerThread: false,
    repo: {
      currentBranch: "t3/previous",
      refs: [
        { name: "t3/previous", current: true, isDefault: false, worktreePath },
        { name: "feature", current: false, isDefault: false, worktreePath: null },
        { name: "main", current: false, isDefault: true, worktreePath: "/work/repo" },
      ],
    },
    draftId,
  });
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(
    scopeProjectRef(threadRef.environmentId, ProjectId.make("project")),
    draftId,
  );
  store.setDraftThreadContext(draftId, {
    branch: "t3/previous",
    worktreePath,
    envMode: "worktree",
  });

  await using _screen = await render(
    <Panel
      fixture={fixture}
      draftId={draftId}
      draftEnvMode="worktree"
      worktreePath={worktreePath}
      isGitRepo
      offersWorkspaceModes
      forceNewWorktree
    />,
  );

  const branchTrigger = page.getByRole("combobox", { name: /^Branch:/ });
  await expect.element(branchTrigger).toHaveAccessibleName("Branch: From t3/previous");
  await branchTrigger.click();
  await page.getByRole("option", { name: "feature", exact: true }).click();

  await expect.element(branchTrigger).toHaveAccessibleName("Branch: From feature");
  expect(useComposerDraftStore.getState().getDraftSession(draftId)).toMatchObject({
    branch: "feature",
    worktreePath: null,
    envMode: "worktree",
  });
});

it.each([true, false])(
  "suggests the default base branch and stores only a picked one, unless the server needs it (server picks: %s)",
  async (serverPicksWorktreeBase) => {
    const draftId = DraftId.make(`suggested-base-${serverPicksWorktreeBase}`);
    using fixture = setup({
      workspaceRoot: "/work/repo",
      folder: "/work/repo",
      hasServerThread: false,
      serverPicksWorktreeBase,
      repo: {
        currentBranch: "feature",
        refs: [
          { name: "feature", current: true, isDefault: false, worktreePath: null },
          { name: "main", current: false, isDefault: true, worktreePath: null },
        ],
      },
      draftId,
    });
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(
      scopeProjectRef(threadRef.environmentId, ProjectId.make("project")),
      draftId,
    );
    store.setDraftThreadContext(draftId, { envMode: "worktree" });
    await using _screen = await render(
      <Panel
        fixture={fixture}
        draftId={draftId}
        draftEnvMode="worktree"
        worktreePath={null}
        isGitRepo
        offersWorkspaceModes
      />,
    );

    const branchTrigger = page.getByRole("combobox", { name: /^Branch:/ });
    await expect.element(branchTrigger).toHaveAccessibleName("Branch: From main");
    expect(store.getDraftSession(draftId)?.branch).toBe(serverPicksWorktreeBase ? null : "main");

    // Picking the suggested branch makes it the person's choice.
    await branchTrigger.click();
    await page.getByRole("option", { name: /^main/ }).click();
    await expect.element(branchTrigger).toHaveAccessibleName("Branch: From main");
    expect(store.getDraftSession(draftId)?.branch).toBe("main");
  },
);

it("opens uncommitted changes from a pinned checkout under a plain folder", async () => {
  using fixture = setup({
    workspaceRoot: "/work",
    folder: "/work",
    repo: { currentBranch: "five-circuits", refs: [] },
    workingTree: { insertions: 84, deletions: 2, files: ["viewer.c"] },
  });
  const repositoryPath = "/work/tracks";
  const status = vi.mocked(vcsEnvironment.status).mockClear();
  state.trackedFolders = ["/work/main", repositoryPath];
  const pins = useThreadRepositoryPinsStore.getState();
  pins.pin(threadRef, { repositoryPath, name: "tracks" });
  try {
    await using _screen = await render(<Panel fixture={fixture} worktreePath={null} />);
    const row = page.getByRole("group", { name: "Repository tracks" });
    await row.getByRole("button", { name: "tracks five-circuits", exact: true }).click();
    const changes = row.getByRole("button", { name: /^Changes/ });
    await expect.element(changes).toHaveAccessibleName(/84 additions, 2 deletions/);
    expect(
      status.mock.calls.some(
        ([{ input }]) => input.cwd === repositoryPath && input.includeRemote !== false,
      ),
    ).toBe(false);
    await changes.click();
    expect(fixture.openChanges).toHaveBeenCalledWith(repositoryPath, "unstaged");
  } finally {
    pins.unpin(threadRef, repositoryPath);
  }
});

it("names the Changes row's line counts in words for screen readers", async () => {
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: "/work/repo",
    repo: {
      currentBranch: "feature",
      refs: [{ name: "feature", current: true, isDefault: false, worktreePath: "/work/repo" }],
    },
    workingTree: { insertions: 9_999, deletions: 10_000 },
  });

  await using _screen = await render(<Panel fixture={fixture} isGitRepo />);

  const changes = page.getByRole("button", { name: /^Changes/ });
  await expect.element(changes.getByText("+9,999")).toBeVisible();
  await expect.element(changes.getByText("-10k")).toBeVisible();
  await expect.element(changes).toHaveAccessibleName(/9,?999 additions, 10,?000 deletions/);
});

it("keeps the message and left-out files of a commit that fails after you left the folder", async () => {
  const folder = "/work/failed-commit";
  const open = (currentBranch: string) =>
    setup({
      workspaceRoot: folder,
      useCommitHook: true,
      folder,
      repo: { currentBranch, refs: [] },
      workingTree: { insertions: 2, deletions: 0, files: ["now.txt", "later.txt"] },
    });
  const openCommitDialog = async () => {
    await page.getByRole("button", { name: "Git action options" }).click();
    await page.getByRole("menuitem", { name: "Commit", exact: true }).click();
  };
  const gitActions = (
    <RegistryContext.Provider value={appAtomRegistry}>
      <GitActionsControl
        target={{ key: folder, cwd: folder, name: "repo" }}
        threadRef={threadRef}
      />
    </RegistryContext.Provider>
  );
  const message = page.getByPlaceholder("Leave empty to auto-generate");

  using _before = open("feature");
  await using screen = await render(gitActions);
  await openCommitDialog();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("checkbox", { name: "Include later.txt" }).click();
  await message.fill("Explain the change");
  await page.getByRole("button", { name: "Commit on new branch", exact: true }).click();
  await expect.element(message).not.toBeInTheDocument();

  using toast = vi.spyOn(toastManager, "add");
  const { commitHook } = state;
  await screen.unmount();
  commitHook.resolve({ createdBranch: "new" });
  await vi.waitFor(() => expect(toast).toHaveBeenCalled());

  using _after = open("new");
  await using _returned = await render(gitActions);
  await openCommitDialog();
  await expect.element(message).toHaveValue("Explain the change");
  await expect.element(page.getByText("Excluded", { exact: true })).toBeInTheDocument();

  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(message).not.toBeInTheDocument();
  await openCommitDialog();
  await expect.element(message).toHaveValue("");
});

it("lists a linked issue when the project root is not a repository", async () => {
  using fixture = setup({
    workspaceRoot: "/work/plain",
    folder: "/work/plain",
    issues: [
      decodeIssueLink({
        tracker: "jira",
        host: "example.atlassian.net",
        scope: "PROJ",
        key: "PROJ-7",
        projectId: "project",
        url: "https://example.atlassian.net/browse/PROJ-7",
        source: "agent",
        linkedAt: "2026-12-10T00:00:00.000Z",
        displayKey: "PROJ-7",
        title: "Linked from a plain folder",
      }),
    ],
  });

  await using _screen = await render(<Panel fixture={fixture} />);

  await expect
    .element(page.getByRole("link", { name: "Issue PROJ-7: Linked from a plain folder" }))
    .toBeInTheDocument();
});

it.each(["claudeAgent", "codex", "opencode"])(
  "dispatches the current %s model from a saved chat and allows a manual commit if blocked",
  async (id) => {
    await page.viewport(1280, 900);
    using _fixture = setup({
      workspaceRoot: "/work/repo",
      folder: "/work/repo",
      repo: { currentBranch: "feature", refs: [] },
      workingTree: { insertions: 1, deletions: 0 },
    });
    const current: ModelSelection = {
      instanceId: ProviderInstanceId.make(id),
      model:
        id === "opencode" ? "lab/local" : id === "codex" ? "gpt-5.1-codex" : "claude-sonnet-4-6",
    };
    const hint = "Choose the same model or write the text by hand.";
    state.stacked.mockReset();
    if (id === "opencode")
      state.stacked.mockResolvedValueOnce(
        AsyncResult.failure(
          Cause.fail(
            new TextGenerationError({
              operation: "generateCommitMessage",
              detail: hint,
            }),
          ),
        ),
      );
    state.stacked.mockResolvedValueOnce(
      AsyncResult.success({
        branch: { status: "skipped_not_requested" },
        commit: { status: "created" },
        pr: { status: "skipped_not_requested" },
        push: { status: "skipped_not_requested" },
        toast: { title: "Committed" },
      }),
    );
    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ThreadGitActionsControl gitCwd="/work/repo" name="repo" activeThreadRef={threadRef} />
      </RegistryContext.Provider>,
    );
    await page.getByRole("button", { name: "Git action options" }).click();
    await page
      .getByRole("menuitem", { name: /^Commit/ })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: "Commit changes" });
    // The model can change after opening the dialog.
    useComposerDraftStore.getState().setModelSelection(threadRef, current, { explicit: true });
    using _clear = {
      [Symbol.dispose]: () => useComposerDraftStore.getState().setModelSelection(threadRef, null),
    };
    const selected = { threadId: threadRef.threadId, pickedModelSelection: current };
    await expect.element(dialog).toBeVisible();
    const commit = dialog.getByRole("button", { name: "Commit", exact: true });
    await commit.click();
    expect(state.stacked.mock.calls[0]?.[0]).toMatchObject({ action: "commit", ...selected });
    if (id !== "opencode") {
      await expect.element(dialog).not.toBeInTheDocument();
      return;
    }
    await expect.element(dialog.getByText(hint)).toBeVisible();
    await dialog.getByRole("textbox").fill("Manual change");
    await commit.click();
    expect(state.stacked.mock.calls[1]?.[0]).toMatchObject({
      ...selected,
      commitMessage: "Manual change",
    });
    await expect.element(dialog).not.toBeInTheDocument();
  },
);

it.each(["claudeAgent", "codex", "opencode"])(
  "leaves a saved %s selection to the server when opening a PR",
  async (id) => {
    await page.viewport(1280, 900);
    const modelSelection = {
      instanceId: ProviderInstanceId.make(id),
      model:
        id === "opencode" ? "lab/local" : id === "codex" ? "gpt-5.1-codex" : "claude-sonnet-4-6",
    };
    using _fixture = setup({
      workspaceRoot: "/work/repo",
      folder: "/work/repo",
      repo: { currentBranch: "feature", refs: [], aheadOfDefaultCount: 1 },
      modelSelection,
    });
    const notice = "Used commit subjects because the selected writer was unavailable.";
    state.stacked.mockReset().mockResolvedValueOnce(
      AsyncResult.success({
        branch: { status: "skipped_not_requested" },
        commit: { status: "skipped_not_requested" },
        pr: { status: "created", ...(id === "opencode" ? { notice } : {}) },
        push: { status: "skipped_not_requested" },
        toast: { title: "Created PR" },
      }),
    );
    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ThreadGitActionsControl gitCwd="/work/repo" name="repo" activeThreadRef={threadRef} />
      </RegistryContext.Provider>,
    );
    await page.getByRole("button", { name: "Git action options" }).click();
    await page.getByRole("menuitem", { name: /^Create PR/ }).click();
    expect(state.stacked.mock.calls[0]?.[0]).toMatchObject({
      action: "create_pr",
      threadId: threadRef.threadId,
    });
    expect(state.stacked.mock.calls[0]?.[0]).not.toHaveProperty("pickedModelSelection");
    if (id === "opencode") await expect.element(page.getByText(notice)).toBeVisible();
  },
);

it.each([true, false])(
  "keeps the quick action after a manual retry (open PR: %s)",
  async (openPr) => {
    await page.viewport(1280, 900);
    using _fixture = setup({
      workspaceRoot: "/work/repo",
      folder: "/work/repo",
      repo: { currentBranch: "feature", refs: [], openPr },
      workingTree: { insertions: 1, deletions: 0 },
    });
    const hint = "Write the commit message by hand.";
    const failure = AsyncResult.failure(
      Cause.fail(new TextGenerationError({ operation: "generateCommitMessage", detail: hint })),
    );
    state.stacked
      .mockReset()
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce(
        AsyncResult.success({
          branch: { status: "skipped_not_requested" },
          commit: { status: "created" },
          pr: { status: "skipped_not_requested" },
          push: { status: "pushed" },
          toast: { title: "Pushed" },
        }),
      );
    await using _screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ThreadGitActionsControl gitCwd="/work/repo" name="repo" activeThreadRef={threadRef} />
      </RegistryContext.Provider>,
    );
    const label = openPr ? "Commit & push" : "Commit, push & PR";
    const quick = page.getByRole("button", { name: label, exact: true });
    const dialog = page.getByRole("dialog", { name: "Commit changes" });
    await quick.click();
    await expect.element(dialog.getByText(hint)).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Git action options" }).click();
    await page
      .getByRole("menuitem", { name: /^Commit/ })
      .first()
      .click();
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText(hint)).not.toBeInTheDocument();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await quick.click();
    await dialog.getByRole("textbox").fill("By hand");
    await dialog.getByRole("button", { name: label, exact: true }).click();
    expect(state.stacked.mock.calls[2]?.[0]).toMatchObject({
      action: openPr ? "commit_push" : "commit_push_pr",
      commitMessage: "By hand",
      expectedBranch: "feature",
    });
  },
);

it("closes an open commit dialog when switching chats in the same checkout", async () => {
  using _fixture = setup({
    workspaceRoot: "/work/repo",
    folder: "/work/repo",
    repo: {
      currentBranch: "feature",
      refs: [{ name: "feature", current: true, isDefault: false, worktreePath: "/work/repo" }],
    },
    workingTree: { insertions: 1, deletions: 0 },
  });
  const actions = (id: string) => (
    <RegistryContext.Provider value={appAtomRegistry}>
      <ThreadGitActionsControl
        gitCwd="/work/repo"
        name="repo"
        activeThreadRef={{ ...threadRef, threadId: ThreadId.make(id) }}
      />
    </RegistryContext.Provider>
  );
  await using screen = await render(actions("thread"));
  await page.getByRole("button", { name: "Git action options" }).click();
  await page
    .getByRole("menuitem", { name: /^Commit/ })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "Commit changes" });
  await expect.element(dialog).toBeVisible();
  await screen.rerender(actions("other"));
  await expect.element(dialog).not.toBeInTheDocument();
});

it("gives screen readers the context row's details in its name, on an element with a role", async () => {
  await using _screen = await render(
    <ThreadDetailsContext
      usage={{
        usedTokens: 91_325,
        maxTokens: 1_000_000,
        usedPercentage: 9.1325,
        remainingTokens: 908_675,
        remainingPercentage: 90.8675,
        inputTokens: 91_273,
        cachedInputTokens: 90_810,
        outputTokens: 52,
        autoCompactThreshold: 967_000,
        updatedAt: "2026-12-24T00:00:00.000Z",
      }}
    />,
  );

  const row = page.getByLabelText(/^Context: 9% used/);
  // NVDA browse mode ignores the name of an element without a role.
  await expect.element(row).toHaveAttribute("role");
  await expect.element(row).toHaveAccessibleName(/cached.*output.*compact/i);
});

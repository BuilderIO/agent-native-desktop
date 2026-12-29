import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it, vi } from "vite-plus/test";
import { useComposerDraftStore } from "~/composerDraftStore";
import { applyReviewedGet, captureChat, connected } from "./reviewedGet";
import type { useAdaptationHost } from "./useAdaptationHost";
import type { ReviewedMod } from "./useReviewedMods";

const { shell, wait } = vi.hoisted(() => ({ shell: vi.fn(), wait: vi.fn() }));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  readThreadShell: shell,
}));
vi.mock("~/state/waitForAtomValue", () => ({ waitForAtomValue: wait }));

const item: ReviewedMod = {
  id: "figcraft:current",
  appId: "figcraft",
  name: "Classic UI",
  description: "Tools",
  installed: false,
  canUndo: false,
  phase: "idle",
};
const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("fixture");
const ref = { environmentId, threadId: ThreadId.make("existing") };
const instanceId = ProviderInstanceId.make("selected");
const selection = { instanceId, model: "current" };
const workspace = "/tmp/mod-fixture";

function fixture(defaultRuntimeMode?: string, projectMode?: string) {
  const driver = ProviderDriverKind.make("codex");
  const config = {
    providers: [
      {
        instanceId,
        driver,
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        models: ["current", "gpt-6.2-sol", "gpt-6.3-sol"].map((slug) => ({
          slug,
          name: slug,
          isCustom: false,
          capabilities: null,
        })),
      },
    ],
    settings: {
      defaultRuntimeMode,
      defaultModelSelection: { instanceId, model: "gpt-6.3-sol" },
      projectSettingsOverrides: projectMode
        ? { [projectId]: { defaultRuntimeMode: projectMode } }
        : {},
      providerInstances: { selected: { driver, enabled: true, config: {} } },
    },
  };
  shell.mockReturnValue({
    projectId,
    interactionMode: "default",
    modelSelection: selection,
    runtimeMode: "approval-required",
  });
  const start = vi.fn(async (_request: unknown) => ({ _tag: "Success" }));
  const source = vi.fn(async ({ action }: { action: string }) => {
    if (action === "reviewedAdapt") return { workspace, prompt: "Restore classic tools" };
    if (action === "reviewedInspect") return { patch: "exact patch" };
    if (action === "reviewedApply") return { applied: true };
    return {};
  });
  const confirm = vi.fn(async () => true);
  const host = {
    requestConfirmDialog: confirm,
    config,
    localId: environmentId,
    openScratch: vi.fn(async () => ({ _tag: "Success", value: { id: projectId, environmentId } })),
    currentConfig: () => config,
    platform: "darwin",
    start,
    source,
    local: {
      ready: true,
      open: vi.fn(async (_request: unknown, send: (ids: object) => Promise<unknown>) => {
        await send({ environmentId, projectId });
        return { ok: true };
      }),
    },
  } as unknown as ReturnType<typeof useAdaptationHost>;
  const controller = new AbortController();
  const running = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  wait.mockImplementation(async ({ predicate }: { predicate: (value: unknown) => boolean }) => {
    const turn = start.mock.calls.at(-1)?.[0] as
      | { input: { message: { messageId: string } } }
      | undefined;
    if (!turn) return true;
    running.resolve();
    await finish.promise;
    return predicate({
      projection: {
        runs: [{ id: "turn", status: "completed", userMessageId: turn.input.message.messageId }],
      },
    });
  });
  return {
    host,
    confirm,
    config,
    start,
    source,
    running,
    finish,
    controller,
    run: (bound: boolean) =>
      applyReviewedGet(
        host,
        item,
        bound ? captureChat(ref) : null,
        controller.signal,
        vi.fn(),
        vi.fn(),
      ),
  };
}

it.each([
  { user: undefined, project: undefined, expected: "auto" },
  { user: "full-access", project: undefined, expected: "full-access" },
  { user: "auto", project: "approval-required", expected: "approval-required" },
])(
  "uses Store mode $expected and the latest eligible model on the preferred provider",
  async ({ user, project, expected }) => {
    const f = fixture(user, project);
    expect(connected(f.host, null)).toBe(true);
    f.finish.resolve();
    await f.run(false);
    expect(f.confirm).toHaveBeenCalledTimes(expected === "approval-required" ? 1 : 0);
    expect(f.start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        input: expect.objectContaining({
          runtimeMode: expected,
          modelSelection: { instanceId, model: "gpt-6.3-sol" },
          bootstrap: {
            createThread: expect.objectContaining({ projectId, runtimeMode: expected }),
          },
        }),
      }),
    );
    expect(f.source).toHaveBeenLastCalledWith({
      action: "reviewedApply",
      id: item.id,
      workspace,
      reviewedPatch: "exact patch",
    });
  },
);

it.each(["available", "missing", "lost capability"] as const)(
  "checks the saved model at actual Store dispatch (%s)",
  async (catalog) => {
    const f = fixture();
    const saved = { instanceId, model: catalog === "lost capability" ? "current" : "gpt-6.2-sol" };
    const { stickyActiveProvider, stickyModelSelectionByProvider } =
      useComposerDraftStore.getState();
    useComposerDraftStore.setState({
      stickyActiveProvider: instanceId,
      stickyModelSelectionByProvider: { [instanceId]: saved },
    });
    try {
      expect(connected(f.host, null)).toBe(true);
      if (catalog !== "available") {
        const now = structuredClone(f.config);
        const account = now.providers[0]!;
        account.models = account.models.filter(({ slug }) =>
          catalog === "missing" ? slug !== saved.model : slug === saved.model,
        );
        f.host.currentConfig = () => now as unknown as typeof f.host.config;
      }
      f.finish.resolve();
      if (catalog === "available") {
        await f.run(false);
        expect(f.start).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            input: expect.objectContaining({
              modelSelection: saved,
              bootstrap: { createThread: expect.objectContaining({ modelSelection: saved }) },
            }),
          }),
        );
      } else {
        await expect(f.run(false)).rejects.toThrow();
        expect(f.start).not.toHaveBeenCalled();
        expect(f.source).toHaveBeenLastCalledWith({
          action: "reviewedDiscard",
          id: item.id,
          workspace,
        });
      }
    } finally {
      useComposerDraftStore.setState({ stickyActiveProvider, stickyModelSelectionByProvider });
    }
  },
);

it("keeps a cancelled turn's copy until the original chat stops writing", async () => {
  const f = fixture("auto");
  expect(connected(f.host, captureChat(ref))).toBe(true);
  const done = f.run(true);
  await Promise.race([f.running.promise, done]);
  f.controller.abort();
  expect(f.start).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      input: expect.objectContaining({
        threadId: ref.threadId,
        runtimeMode: "approval-required",
        modelSelection: selection,
        message: expect.objectContaining({
          context: {
            version: 1,
            records: [
              expect.objectContaining({
                label: item.name,
                payload: { mod: true, instructions: expect.stringContaining(workspace) },
              }),
            ],
          },
        }),
      }),
    }),
  );
  expect(f.source).toHaveBeenCalledTimes(1);
  f.finish.resolve();
  await expect(done).rejects.toMatchObject({ name: "AbortError" });
  expect(f.source).toHaveBeenCalledTimes(2);
  expect(f.source).toHaveBeenLastCalledWith({ action: "reviewedDiscard", id: item.id, workspace });
});

it("does not substitute an eligible account for the connected account without a source model", () => {
  const { config, host } = fixture();
  const selected = config.providers[0]!;
  const other = ProviderInstanceId.make("other");
  config.providers.push({ ...selected, instanceId: other });
  Object.assign(config.settings.providerInstances, {
    other: config.settings.providerInstances.selected,
  });
  selected.models = selected.models.filter((model) => model.slug === "current");
  expect(connected(host, null)).toBe(false);
  expect(connected(host, null, other)).toBe(true);
});

it("sends a verification correction to the exact source thread without another bootstrap", async () => {
  const f = fixture("approval-required");
  const modelSelection = { instanceId, model: "gpt-6.3-sol" };
  shell.mockReturnValue({
    projectId,
    modelSelection,
    interactionMode: "default",
    runtimeMode: "approval-required",
  });
  const repair = { applied: false, repair: "Fix the missing import." };
  f.source
    .mockResolvedValueOnce({ workspace, prompt: "Restore classic tools" })
    .mockResolvedValueOnce({ patch: "wrong" })
    .mockResolvedValueOnce(repair);
  f.finish.resolve();
  await f.run(false);
  expect(f.start).toHaveBeenCalledTimes(2);
  const first = f.start.mock.calls[0]![0] as {
    input: { threadId: string; message: { messageId: string } };
  };
  expect(f.start.mock.calls[1]![0]).toMatchObject({
    environmentId,
    input: {
      threadId: first.input.threadId,
      runtimeMode: "approval-required",
      modelSelection,
      message: {
        messageId: expect.not.stringMatching(first.input.message.messageId),
        context: {
          records: [
            expect.objectContaining({
              payload: {
                mod: true,
                instructions: expect.stringContaining("Fix the missing import."),
              },
            }),
          ],
        },
      },
    },
  });
  expect(f.start.mock.calls[1]![0]).not.toHaveProperty("input.bootstrap");
  for (const [request] of f.start.mock.calls) {
    expect(request).toHaveProperty(
      "input.message.context.records.0.payload.instructions",
      expect.stringMatching(
        /this edit turn only.*Do not use live app or preview tools.*after installation.*running app/i,
      ),
    );
  }
  expect(f.source).toHaveBeenLastCalledWith({
    action: "reviewedApply",
    id: item.id,
    workspace,
    reviewedPatch: "exact patch",
  });
});

it("requires an account when the provider disconnects before turn creation", async () => {
  const f = fixture();
  expect(connected(f.host, null)).toBe(true);
  f.host.currentConfig = () => undefined;
  await expect(f.run(false)).rejects.toMatchObject({ kind: "needs-account" });
  expect(f.start).not.toHaveBeenCalled();
  expect(f.source).toHaveBeenLastCalledWith({ action: "reviewedDiscard", id: item.id, workspace });
});

it("leaves the working edition unchanged when supervised installation is declined", async () => {
  const f = fixture("approval-required");
  f.confirm.mockResolvedValueOnce(false);
  f.finish.resolve();
  await expect(f.run(false)).rejects.toThrow();
  expect(f.confirm.mock.calls[0]?.join(" ")).toContain("Classic UI");
  expect(f.source.mock.calls.map(([request]) => request.action)).toEqual([
    "reviewedAdapt",
    "reviewedInspect",
    "reviewedDiscard",
  ]);
});

it.each([true, false])(
  "sends an update repair only after claiming its exact failure (%s)",
  async (claimed) => {
    const f = fixture("auto");
    const claim = vi.fn(async () => claimed);
    f.finish.resolve();
    const run = applyReviewedGet(
      f.host,
      {
        ...item,
        installed: true,
        updateAvailable: true,
        operation: "update",
        attempt: { id: "attempt", requestedId: item.id, operation: "update", phase: "failed" },
      },
      null,
      f.controller.signal,
      vi.fn(),
      vi.fn(),
      undefined,
      undefined,
      claim,
    );
    if (claimed) {
      await run;
      expect(f.start).toHaveBeenCalledOnce();
      expect(f.source).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: "reviewedApply" }),
      );
    } else {
      await expect(run).rejects.toThrow();
      expect(f.start).not.toHaveBeenCalled();
      expect(f.source).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: "reviewedApply" }),
      );
    }
    expect(claim).toHaveBeenCalledOnce();
    expect(f.source).toHaveBeenCalledWith(
      expect.objectContaining({ action: "reviewedAdapt", attemptId: "attempt" }),
    );
  },
);

it("keeps the FigCraft chat usable when Desktop removes the temporary edit copy", async () => {
  const f = fixture();
  f.finish.resolve();
  await f.run(false);
  expect(f.host.local.open).not.toHaveBeenCalled();
  expect(f.host.openScratch).toHaveBeenCalledExactlyOnceWith({ environmentId, input: {} });
  expect(f.start).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      input: expect.objectContaining({
        bootstrap: { createThread: expect.objectContaining({ projectId, worktreePath: null }) },
        message: expect.objectContaining({
          text: expect.not.stringContaining(workspace),
          context: {
            version: 1,
            records: [
              expect.objectContaining({
                payload: { mod: true, instructions: expect.stringContaining(workspace) },
              }),
            ],
          },
        }),
      }),
    }),
  );
});

it("never falls back to the disposable copy when opening a scratch project fails", async () => {
  const f = fixture();
  vi.mocked(f.host.openScratch).mockRejectedValueOnce(new Error("Disconnected"));
  f.finish.resolve();
  await expect(f.run(false)).rejects.toThrow();
  expect(f.host.local.open).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
  expect(f.source).toHaveBeenLastCalledWith({ action: "reviewedDiscard", id: item.id, workspace });
});

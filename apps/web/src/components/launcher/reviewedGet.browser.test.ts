import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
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
  name: "Classic tools",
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
      defaultModelSelection: selection,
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
  const host = {
    config,
    localId: environmentId,
    currentConfig: () => config,
    platform: "darwin",
    start,
    source,
    local: {
      ready: true,
      open: async (_request: unknown, send: (ids: object) => Promise<unknown>) => {
        await send({ environmentId, projectId });
        return { ok: true };
      },
    },
  } as unknown as ReturnType<typeof useAdaptationHost>;
  const controller = new AbortController();
  const running = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  wait.mockImplementation(async ({ predicate }: { predicate: (value: unknown) => boolean }) => {
    const turn = start.mock.calls[0]?.[0] as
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

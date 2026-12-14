import "~/index.css";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render, stubGlobal } from "../../../test/render";
import { ReviewedAction } from "./ReviewedAction";
import { useState } from "react";
import { useAdaptationHost } from "./useAdaptationHost";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

vi.mock("./useAdaptationHost", () => ({ useAdaptationHost: vi.fn() }));

function fixture(driver: string, model: string) {
  const id = "t3:" + model;
  const item: ReviewedMod = {
    id,
    appId: "t3",
    name: "Inbox",
    description: "Show questions",
    installed: false,
    phase: "failed",
    canUndo: false,
    canAdapt: true,
  };
  const controller: ReviewedMods = {
    items: [item],
    busy: false,
    canRetry: true,
    install: vi.fn(),
    remove: vi.fn(),
    undo: vi.fn(),
    cancel: vi.fn(),
    retry: vi.fn(),
    refresh: vi.fn(),
  };
  const localId = EnvironmentId.make("local");
  const account: ServerProvider = {
    instanceId: ProviderInstanceId.make("chosen"),
    driver: ProviderDriverKind.make(driver),
    displayName: "My account",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", profileId: "first" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  };
  const config = {
    providers: [account],
    settings: {
      providerInstances: { chosen: { driver, enabled: true, config: {} } },
      projectSettingsOverrides: {},
    },
  };
  const workspace = "/tmp/isolated-copy";
  const patch =
    "diff --git a/apps/web/src/title.ts b/apps/web/src/title.ts\n--- a/apps/web/src/title.ts\n+++ b/apps/web/src/title.ts\n@@ -1 +1 @@\n-stock\n+changed\n";
  const source = vi.fn(async ({ action }: { action: string }) => {
    switch (action) {
      case "reviewedAdapt":
        return { workspace, prompt: "Combine both goals and keep the local title." };
      case "reviewedInspect":
        return { patch };
      case "reviewedStage":
        return { staged: true };
      case "reviewedDiscard":
        return {};
      default:
        throw new Error(action);
    }
  });
  const start = vi.fn(async () => ({ _tag: "Success" }));
  const confirm = vi.fn(async () => true);
  const currentConfig = vi.fn(() => config);
  vi.mocked(useAdaptationHost).mockImplementation(
    (ref) =>
      ({
        localId,
        config,
        currentConfig,
        requestConfirmDialog: confirm,
        source,
        start,
        local: {
          ready: true,
          open: async (
            request: { workspaceRoot: string },
            fn: (project: {
              environmentId: EnvironmentId;
              projectId: ProjectId;
            }) => Promise<unknown>,
          ) => {
            expect(request.workspaceRoot).toBe(workspace);
            await fn({ environmentId: localId, projectId: ProjectId.make("scratch") });
            return { ok: true };
          },
        },
        thread: ref
          ? {
              latestRun: { status: "completed" },
              modelSelection: { instanceId: account.instanceId, model },
            }
          : null,
      }) as unknown as ReturnType<typeof useAdaptationHost>,
  );
  function Add() {
    const [overlap, setOverlap] = useState(false);
    return (
      <div style={{ width: "min(440px, 100%)", padding: 16 }}>
        <ReviewedAction
          item={overlap ? item : { ...item, phase: "idle", canAdapt: false }}
          controller={{
            ...controller,
            install: async (ids) => {
              await controller.install(ids);
              setOverlap(true);
            },
          }}
        />
      </div>
    );
  }
  return {
    id,
    workspace,
    patch,
    start,
    source,
    confirm,
    currentConfig,
    config,
    account,
    controller,
    element: (
      <GTProvider translations={{ en: {} }} locale="en">
        <Add />
      </GTProvider>
    ),
  };
}

it.each([
  ["codex", "gpt-6.1-sol"],
  ["codex", "gpt-6.2-sol"],
  ["claudeAgent", "claude-sonnet-5-5"],
])(
  "routes a conflict to the approved %s account and stages only the displayed suggestion (%s)",
  async (driver, model) => {
    using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
    const f = fixture(driver, model);
    await using screen = await render(f.element);
    await screen.getByRole("button", { name: "Add Inbox" }).click();

    const adapt = screen.getByRole("button", { name: /Adapt with/ });
    f.confirm.mockResolvedValueOnce(false);
    await adapt.click();
    expect(f.source).not.toHaveBeenCalled();
    await adapt.click();
    expect(f.confirm).toHaveBeenCalledWith(expect.stringContaining(model));
    expect(f.start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        environmentId: "local",
        input: expect.objectContaining({
          modelSelection: { instanceId: "chosen", model },
          runtimeMode: "approval-required",
          message: expect.objectContaining({
            text: "Combine both goals and keep the local title.",
          }),
          bootstrap: {
            createThread: expect.objectContaining({
              projectId: "scratch",
              modelSelection: { instanceId: "chosen", model },
            }),
          },
        }),
      }),
    );
    await screen.getByRole("button", { name: "Review changes" }).click();
    expect(f.source).toHaveBeenCalledTimes(2);
    await screen.getByRole("button", { name: "Use as draft" }).click();
    expect(f.source).toHaveBeenLastCalledWith({
      action: "reviewedStage",
      id: f.id,
      workspace: f.workspace,
      reviewedPatch: f.patch,
    });
    expect(f.controller.refresh).toHaveBeenCalledOnce();
    expect(f.controller.install).toHaveBeenCalledExactlyOnceWith([f.id]);
  },
);
it("does not send when the provider profile changes after consent", async () => {
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  const f = fixture("codex", "gpt-6.2-sol");
  f.currentConfig.mockReturnValue({
    ...f.config,
    providers: [{ ...f.account, auth: { status: "authenticated", profileId: "second" } }],
  });
  await using screen = await render(f.element);
  await screen.getByRole("button", { name: "Add Inbox" }).click();
  await screen.getByRole("button", { name: /Adapt with/ }).click();
  expect(screen.getByRole("alert").element().textContent).toContain("connected model changed");
  expect(f.start).not.toHaveBeenCalled();
  expect(f.source).toHaveBeenLastCalledWith({
    action: "reviewedDiscard",
    id: f.id,
    workspace: f.workspace,
  });
});

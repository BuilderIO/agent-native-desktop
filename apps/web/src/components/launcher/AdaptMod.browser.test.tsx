import "~/index.css";
import { page } from "vite-plus/test/browser";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ReviewedAction } from "./ReviewedAction";
import { useState } from "react";
import { useAdaptationHost } from "./useAdaptationHost";
import { useReviewedMods, type ReviewedMod, type ReviewedMods } from "./useReviewedMods";

import { StoreMods } from "./StoreMods";
import { modJobStore } from "./modJobs";

const catalog = vi.hoisted(() => vi.fn());
vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source: catalog }));
vi.mock("./useAdaptationHost", () => ({ useAdaptationHost: vi.fn() }));

function fixture(driver: string, model: string, email?: string) {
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
    update: vi.fn(),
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
    auth: { status: "authenticated", profileId: "first", ...(email ? { email } : {}) },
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
        return { staged: true, workspace: "/managed/t3" };
      case "applyDraft":
        return { applied: true };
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
        platform: "darwin",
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
          runtimeMode: "auto",
          message: expect.objectContaining({
            text: expect.stringMatching(/^\[Inbox\]\(/),
            context: {
              version: 1,
              records: [
                expect.objectContaining({
                  payload: {
                    mod: true,
                    instructions: "Combine both goals and keep the local title.",
                  },
                }),
              ],
            },
          }),
          bootstrap: {
            createThread: expect.objectContaining({
              projectId: "scratch",
              runtimeMode: "auto",
              modelSelection: { instanceId: "chosen", model },
            }),
          },
        }),
      }),
    );
    await screen.getByRole("button", { name: "Review changes" }).click();
    expect(f.source).toHaveBeenCalledTimes(2);
    await screen.getByRole("button", { name: "Apply" }).click();
    expect(f.source).toHaveBeenNthCalledWith(3, {
      action: "reviewedStage",
      id: f.id,
      workspace: f.workspace,
      reviewedPatch: f.patch,
    });
    expect(f.source).toHaveBeenLastCalledWith({
      action: "applyDraft",
      id: "t3",
      workspace: "/managed/t3",
      reviewedPatch: f.patch,
    });
    expect(f.controller.refresh).toHaveBeenCalledOnce();
    expect(f.controller.install).toHaveBeenCalledExactlyOnceWith([f.id]);
  },
);
it("does not send when the provider profile changes after consent", async () => {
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

it("keeps the mod title and recovery message readable after confirming Adapt", async () => {
  const f = fixture("claudeAgent", "claude-sonnet-5-5", "long.account.name@example.test");
  const message =
    "Discard or keep your Excalidraw draft and clear staged changes before continuing.";
  const item = {
    ...f.controller.items[0]!,
    id: "excalidraw:code",
    appId: "excalidraw",
    name: "Code window",
    description: "Add editable code blocks for Redwood.",
    error: "This change needs adaptation to the current source.",
  };
  catalog.mockImplementation(async ({ action }) =>
    action === "catalog"
      ? { base: "0".repeat(40), mods: [] }
      : {
          reviewedStatus: {
            busy: false,
            canRetry: false,
            items: [
              item,
              {
                ...item,
                id: "squoosh:resize",
                appId: "squoosh",
                name: "Resize images",
                description: "Resize Redwood images.",
                canAdapt: false,
                phase: "idle",
                error: undefined,
              },
            ],
          },
        },
  );
  f.source.mockRejectedValueOnce(
    new Error(
      "Error invoking remote method 'desktop:launcher-source': LauncherPackageError: " + message,
    ),
  );

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="@container bg-background text-foreground p-4">
        <StoreMods query="redwood" onManage={vi.fn()} />
      </div>
    </GTProvider>,
  );
  const adapt = screen.getByRole("button", { name: /Adapt with/ });
  await adapt.click();
  const alert = screen.getByRole("alert");
  await expect.element(alert).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Add Resize images" })).toBeVisible();
  for (const width of [1090, 730, 375]) {
    await page.viewport(width, 650);
    const title = screen.getByRole("heading", { name: item.name }).element();
    const card = title.closest("article")!;
    const bounds = title.getBoundingClientRect();
    const error = alert.element().getBoundingClientRect();

    expect(adapt.element().scrollHeight).toBeLessThanOrEqual(adapt.element().clientHeight);
    expect(bounds.width).toBeGreaterThan(0);
    expect(error.top).toBeGreaterThanOrEqual(bounds.bottom);
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
  }
  expect(alert.element().textContent).toBe(message);
});

it("sends only the clicked installed revision to Update and retries a failed update", async () => {
  const item: ReviewedMod = {
    id: "t3:previous",
    name: "Inbox",
    appId: "t3",
    description: "",
    installed: true,
    phase: "installed",
    canUndo: false,
    updateAvailable: true,
  };
  let current = item;
  using resume = vi.spyOn(modJobStore, "resume");
  catalog.mockReset().mockImplementation(async ({ action }) => {
    if (action === "reviewedUpdate")
      current = { ...item, phase: "failed", operation: "update", error: "Build failed" };
    if (action === "reviewedRetry") current = { ...item, id: "t3:current", updateAvailable: false };
    return {
      reviewedStatus: { items: [current], busy: false, canRetry: current.phase === "failed" },
    };
  });
  function Card() {
    const controller = useReviewedMods();
    const row = controller.items.find((i) => i.name === item.name);
    return row ? <ReviewedAction item={row} controller={controller} /> : null;
  }
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <Card />
    </GTProvider>,
  );
  const update = screen.getByRole("button", { name: "Update Inbox" });
  await expect.element(update).toBeVisible();
  await page.screenshot({ path: "test-results/reviewed-update.png" });
  const commands = () =>
    catalog.mock.calls.map(([req]) => req).filter((req) => req.action !== "reviewedList");
  expect(commands()).toEqual([]);
  await update.click();
  await expect.element(screen.getByText("Build failed")).toBeVisible();
  await page.screenshot({ path: "test-results/reviewed-update-failure.png" });
  await screen.getByRole("button", { name: "Retry Inbox" }).click();
  await expect.element(screen.getByText("Ready")).toBeVisible();
  await page.screenshot({ path: "test-results/reviewed-updated.png" });
  expect(resume).not.toHaveBeenCalled();
  expect(commands()).toEqual([
    { action: "reviewedUpdate", ids: [item.id] },
    { action: "reviewedRetry", ids: [item.id] },
  ]);
});

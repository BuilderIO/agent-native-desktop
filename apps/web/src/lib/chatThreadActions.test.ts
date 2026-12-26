import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  startNewThreadFromContext,
  startNewChatFromContext,
  resolveConfiguredDefaultModelSelection,
  resolveNewThreadModelSelectionOverride,
  availableModelSelection,
  threadOriginForApp,
} from "./chatThreadActions";

const PROJECT_DEFAULT_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "project-default",
};
const CARRIED_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "carried-model",
};
const ENVIRONMENT_DEFAULT_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "environment-default",
};

describe("chatThreadActions", () => {
  it.each(["claudeAgent", "codex"])(
    "only carries a model still offered on the chosen %s account",
    (driver) => {
      const instanceId = ProviderInstanceId.make(driver);
      const picked = { instanceId, model: "picked", options: [{ id: "effort", value: "medium" }] };
      const model = { slug: "picked", name: "Picked", isCustom: false, capabilities: null };
      const provider = { instanceId, models: [model] };
      expect(availableModelSelection(picked, provider)).toBe(picked);
      expect(availableModelSelection(null, provider)).toBeNull();
      expect(
        availableModelSelection(picked, {
          ...provider,
          instanceId: ProviderInstanceId.make("other"),
        }),
      ).toBeNull();
      expect(availableModelSelection(picked, { instanceId, models: [] })).toBeNull();
      expect(
        availableModelSelection(picked, { instanceId, models: [{ ...model, isLegacy: true }] }),
      ).toBeNull();
    },
  );

  it("does not carry a non-explicit model from the destination draft back into itself", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: null,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-a",
      }),
    ).toBeNull();
  });

  it("keeps the project default above any carried selection", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: PROJECT_DEFAULT_SELECTION,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-b",
      }),
    ).toEqual(PROJECT_DEFAULT_SELECTION);
  });

  it("falls back to the environment default when a project override masks it with null", () => {
    expect(resolveConfiguredDefaultModelSelection(null, ENVIRONMENT_DEFAULT_SELECTION)).toEqual(
      ENVIRONMENT_DEFAULT_SELECTION,
    );
    expect(
      resolveConfiguredDefaultModelSelection(
        PROJECT_DEFAULT_SELECTION,
        ENVIRONMENT_DEFAULT_SELECTION,
      ),
    ).toEqual(PROJECT_DEFAULT_SELECTION);
    expect(resolveConfiguredDefaultModelSelection(null, null)).toBeNull();
  });
});

describe("threadOriginForApp", () => {
  it("stamps the open app and nothing when no app is open", () => {
    expect(threadOriginForApp("mail")).toBe("mail");
    expect(threadOriginForApp(null)).toBeNull();
    expect(threadOriginForApp(undefined)).toBeNull();
    expect(threadOriginForApp("   ")).toBeNull();
  });
});

describe("startNewThreadFromContext origin", () => {
  const projectRef = { environmentId: "env", projectId: "project" } as never;

  it("hands the open app to the new-thread handler", async () => {
    const handleNewThread = vi.fn(async () => ({}));
    const started = await startNewThreadFromContext({
      activeDraftThread: null,
      activeThread: undefined,
      defaultProjectRef: projectRef,
      originApp: "mail-2",
      handleNewThread,
    });
    expect(started).toBe(true);
    expect(handleNewThread).toHaveBeenCalledWith(projectRef, { originApp: "mail-2" });
  });

  it("passes no origin in plain chat", async () => {
    const handleNewThread = vi.fn(async () => ({}));
    await startNewThreadFromContext({
      activeDraftThread: null,
      activeThread: undefined,
      defaultProjectRef: projectRef,
      originApp: null,
      handleNewThread,
    });
    expect(handleNewThread).toHaveBeenCalledWith(projectRef, undefined);
  });
});

describe("plain new chat project selection", () => {
  it.each([
    [
      "current thread",
      { environmentId: "remote", projectId: "current" },
      { environmentId: "local", projectId: "draft" },
      { environmentId: "local", projectId: "default" },
      { environmentId: "remote", projectId: "current" },
    ],
    [
      "current draft",
      undefined,
      { environmentId: "remote", projectId: "draft" },
      { environmentId: "local", projectId: "default" },
      { environmentId: "remote", projectId: "draft" },
    ],
    [
      "default project",
      undefined,
      null,
      { environmentId: "local", projectId: "default" },
      { environmentId: "local", projectId: "default" },
    ],
    ["scratch", undefined, null, null, null],
  ] as const)(
    "uses %s without a picker",
    async (_, activeThread, activeDraftThread, defaultProjectRef, expected) => {
      const handleNewThread = vi.fn(async () => ({}));
      const startScratch = vi.fn(async () => undefined);
      await startNewChatFromContext(
        {
          activeThread,
          activeDraftThread,
          defaultProjectRef,
          originApp: "mail",
          handleNewThread,
        } as unknown as Parameters<typeof startNewChatFromContext>[0],
        startScratch,
      );
      if (expected) {
        expect(handleNewThread).toHaveBeenCalledExactlyOnceWith(expected, {
          fresh: true,
          originApp: "mail",
        });
        expect(startScratch).not.toHaveBeenCalled();
      } else {
        expect(handleNewThread).not.toHaveBeenCalled();
        expect(startScratch).toHaveBeenCalledOnce();
      }
    },
  );
});

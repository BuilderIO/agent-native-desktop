import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  resolveAppChatTarget,
  resolveConfiguredDefaultModelSelection,
  resolveNewThreadModelSelectionOverride,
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

describe("resolveAppChatTarget", () => {
  const threads = [
    { id: "hello", originApp: null },
    { id: "mail-1", originApp: "mail" },
    { id: "calendar-1", originApp: "calendar" },
  ];

  it("reopens the app's most recent thread", () => {
    expect(resolveAppChatTarget({ appId: "mail", threads })).toEqual({
      kind: "reuse",
      threadId: "mail-1",
    });
  });

  it("creates an app thread instead of reusing a plain chat or another app's thread", () => {
    expect(resolveAppChatTarget({ appId: "voice", threads })).toEqual({
      kind: "create",
      originApp: "voice",
    });
    const onlyPlain = [{ id: "hello", originApp: null }, { id: "legacy" }];
    expect(resolveAppChatTarget({ appId: "mail", threads: onlyPlain })).toEqual({
      kind: "create",
      originApp: "mail",
    });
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

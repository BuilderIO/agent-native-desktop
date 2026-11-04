import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  resolveConfiguredDefaultModelSelection,
  resolveNewThreadModelSelectionOverride,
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

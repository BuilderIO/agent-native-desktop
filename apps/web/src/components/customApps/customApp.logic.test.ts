import { describe, expect, it } from "vite-plus/test";
import { LABS_WORKSPACE_ID } from "@agent-native/shell";
import type { CustomAppRecord } from "@t3tools/contracts";
import {
  customAppMenuState,
  customAppRecordId,
  customAppUrl,
  editWithAgentAvailable,
  editWithAgentDraft,
  localPreviewAvailable,
} from "./customApp.logic";

const prod = "https://labs.agent-native.com/mail-2";
const localUrl = "http://127.0.0.1:4321/mail-2";
const baseRecord: CustomAppRecord = {
  branch: "custom/mail-2",
  url: "",
  mode: "custom",
  build: { sha: "abc", state: "success", updatedAt: "2026-11-16T00:00:00Z" },
};
const record: CustomAppRecord = {
  ...baseRecord,
  localPreview: { url: localUrl },
};

describe("custom app selection (local-only)", () => {
  it("uses local preview when custom mode is active on a local desktop connection", () => {
    expect(customAppUrl(prod, record)).toBe(localUrl);
    expect(customAppUrl(prod, record, false)).toBe(prod);
    expect(customAppUrl(prod, { ...record, mode: "prod" })).toBe(prod);
    expect(customAppUrl(prod, baseRecord)).toBe(prod);
    expect(
      customAppUrl(prod, {
        ...baseRecord,
        deployedUrl: "https://c-012345abcdef--agent-native-labs-workspace.netlify.app/mail-2",
      }),
    ).toBe(prod);
  });

  it("reports local running, saved, and unsaved menu states without remote builds", () => {
    expect(customAppMenuState(record)).toMatchObject({
      status: "My version · running locally",
      customDisabledReason: null,
      changesDisabledReason: null,
      showSwitchToProduction: true,
    });

    expect(customAppMenuState({ ...record, previewMode: "local-server" }).status).toBe(
      "My version · running a local server",
    );

    const saved: CustomAppRecord = { ...baseRecord, mode: "prod" };
    expect(customAppMenuState(saved)).toMatchObject({
      status: "My version · saved locally",
      customDisabledReason: null,
      changesDisabledReason: null,
      showSwitchToProduction: false,
    });

    const unsaved: CustomAppRecord = {
      ...saved,
      build: { sha: "", state: "none", updatedAt: "2026-11-16T00:00:00Z" },
    };
    expect(customAppMenuState(unsaved).status).toBe("My version · unsaved");
    expect(customAppMenuState(unsaved).customDisabledReason).not.toBeNull();
  });

  it("keeps conflicts visible while switching versions", () => {
    const current = {
      ...record,
      conflicts: ["templates/mail-2/app.tsx", "templates/mail-2/styles.css"],
    };
    for (const mode of ["prod", "custom"] as const) {
      const state = customAppMenuState({ ...current, mode });
      expect(state.conflicts).toEqual(current.conflicts);
    }
  });

  it("uses qualified connected identities and preserves Labs catalog mappings", () => {
    expect(
      customAppRecordId({ workspaceId: LABS_WORKSPACE_ID, appId: "mail", catalogId: "mail-2" }),
    ).toBe("mail-2");
    expect(
      customAppRecordId({ workspaceId: "ws-0123456789abcdef", appId: "mail", catalogId: "mail-2" }),
    ).toBeUndefined();
    expect(
      customAppRecordId({ workspaceId: "ws-1111111111111111", appId: "notebook" }),
    ).toBeUndefined();
    expect(customAppRecordId({ workspaceId: LABS_WORKSPACE_ID, appId: "other" })).toBeUndefined();
  });

  it.each([
    ["http://127.0.0.1:1234", true],
    ["http://localhost:1234", true],
    ["https://relay.example", false],
    [null, false],
  ] as const)("limits live preview to a local connection %s", (url, expected) => {
    expect(localPreviewAvailable(url)).toBe(expected);
  });

  it("uses prod and explains unavailable actions before a fork exists", () => {
    expect(customAppUrl(prod, undefined)).toBe(prod);
    const state = customAppMenuState(undefined);
    expect(state.customDisabledReason).toBe("Ask the AI to change this app");
    expect(state.changesDisabledReason).toBe(state.customDisabledReason);
    expect(state.showSwitchToProduction).toBe(false);
    expect(state.conflicts).toEqual([]);
  });
});

describe("Edit with agent", () => {
  const appPath = "/synthetic/workspaces/tasks-2-fork/templates/tasks-2";

  it("is offered only for a prepared app in the Labs workspace with Labs access", () => {
    const tasks = { workspaceId: LABS_WORKSPACE_ID, appId: "tasks-2", catalogId: "tasks-2" };
    expect(editWithAgentAvailable(customAppRecordId(tasks), record, true)).toBe(true);
    expect(editWithAgentAvailable(customAppRecordId(tasks), record, false)).toBe(false);
    expect(editWithAgentAvailable(customAppRecordId(tasks), undefined, true)).toBe(false);
    expect(editWithAgentAvailable(customAppRecordId(tasks), baseRecord, true)).toBe(false);
    const other = {
      workspaceId: "someone-elses-workspace",
      appId: "tasks-2",
      catalogId: "tasks-2",
    };
    expect(editWithAgentAvailable(customAppRecordId(other), record, true)).toBe(false);
  });

  it("opens a supervised source draft bound to the prepared app without an app-data scope", () => {
    const draft = editWithAgentDraft("Tasks", appPath);
    expect(draft).toMatchObject({
      fresh: true,
      localSource: true,
      envMode: "local",
      startFromOrigin: false,
    });
    expect(draft).not.toHaveProperty("originApp");
    expect(draft.prompt).toContain("Tasks");
    expect(draft.prompt).toContain(appPath);
    expect(draft.prompt).toMatch(/source code/i);
    expect(draft.prompt).not.toContain("—");
  });
});

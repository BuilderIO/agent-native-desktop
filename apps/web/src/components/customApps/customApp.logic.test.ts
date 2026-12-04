import { describe, expect, it } from "vite-plus/test";
import { LABS_WORKSPACE_ID } from "@agent-native/shell";
import type { CustomAppRecord } from "@t3tools/contracts";
import {
  customAppMenuState,
  customAppRecordId,
  customAppUrl,
  localPreviewAvailable,
  isCustomAppActive,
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
      rowStatus: null,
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
      rowStatus: null,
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
      expect(state.rowStatus).toBe("Conflicts");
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
    expect(state.rowStatus).toBeNull();
    expect(state.conflicts).toEqual([]);
  });

  it("marks custom mode as active only when a local preview is running", () => {
    expect(isCustomAppActive(record)).toBe(true);
    expect(isCustomAppActive(baseRecord)).toBe(false);
    expect(isCustomAppActive({ ...record, mode: "prod" })).toBe(false);
    expect(isCustomAppActive(undefined)).toBe(false);
  });
});

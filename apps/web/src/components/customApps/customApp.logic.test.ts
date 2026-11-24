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
const custom = "https://c-012345abcdef--agent-native-labs-workspace.netlify.app/mail-2";
const record: CustomAppRecord = {
  branch: "custom/mail-2",
  url: custom,
  mode: "custom",
  build: { sha: "abc", state: "success", updatedAt: "2026-11-16T00:00:00Z" },
};

describe("custom app selection", () => {
  it.each(["pending", "success", "failure", "none"] as const)(
    "selects URLs and actions for %s builds",
    (state) => {
      const current = { ...record, build: { ...record.build, state } };
      expect(customAppUrl(prod, current)).toBe(state === "success" ? custom : prod);
      expect(customAppUrl(prod, { ...current, mode: "prod" })).toBe(prod);
      expect(customAppMenuState(current).customDisabledReason === null).toBe(state === "success");
      expect(customAppMenuState(current).changesDisabledReason === null).toBe(state !== "pending");
      expect(customAppMenuState(current).showSwitchToProduction).toBe(true);
      expect(customAppMenuState({ ...current, mode: "prod" }).showSwitchToProduction).toBe(false);
      expect(customAppMenuState(current).rowStatus).toBe(state === "pending" ? "Updating…" : null);
    },
  );
  it.each(["pending", "success", "failure", "none"] as const)(
    "prefers a running local preview during %s",
    (state) => {
      const current = {
        ...record,
        build: { ...record.build, state },
        localPreview: { url: "http://127.0.0.1:4321/mail-2" },
      };
      expect(customAppUrl(prod, current)).toBe(current.localPreview.url);
      expect(customAppUrl(prod, current, false)).toBe(state === "success" ? custom : prod);
      expect(customAppMenuState(current).customDisabledReason).toBeNull();
      expect(customAppUrl(prod, { ...current, mode: "prod" })).toBe(prod);
    },
  );
  it("falls back to the last deployed version during a later publish", () => {
    expect(
      customAppUrl(prod, {
        ...record,
        deployedUrl: custom,
        build: { ...record.build, state: "pending" },
      }),
    ).toBe(custom);
  });
  it("keeps conflicts visible while switching versions and updating", () => {
    const current = {
      ...record,
      conflicts: ["templates/mail-2/app.tsx", "templates/mail-2/styles.css"],
    };
    for (const mode of ["prod", "custom"] as const) {
      const state = customAppMenuState({ ...current, mode });
      expect(state.conflicts).toEqual(current.conflicts);
      expect(state.rowStatus).toBe("Conflicts");
    }
    expect(
      customAppMenuState({ ...current, build: { ...record.build, state: "pending" } }).rowStatus,
    ).toBe("Updating…");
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
  it("marks only custom mode as active", () => {
    expect(isCustomAppActive(record)).toBe(true);
    expect(isCustomAppActive({ ...record, mode: "prod" })).toBe(false);
    expect(isCustomAppActive(undefined)).toBe(false);
  });
});

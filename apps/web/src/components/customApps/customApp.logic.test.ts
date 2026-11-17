import { describe, expect, it } from "vite-plus/test";
import type { CustomAppRecord } from "@t3tools/contracts";
import { customAppMenuState, customAppUrl } from "./customApp.logic";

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
    },
  );
  it("uses prod and explains unavailable actions before a fork exists", () => {
    expect(customAppUrl(prod, undefined)).toBe(prod);
    const state = customAppMenuState(undefined);
    expect(state.customDisabledReason).toBe("Ask the AI to change this app to create one");
    expect(state.changesDisabledReason).toBe(state.customDisabledReason);
  });
});

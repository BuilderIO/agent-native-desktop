import { describe, expect, it } from "vite-plus/test";
import { resolveOriginAppLabel, resolveThreadMetaLabel } from "./originAppLabel";

const entries = [
  { appId: "mail-2", workspaceId: "beta", displayName: "Mail", source: "crm-beta", origin: "" },
  {
    appId: "calendar-2",
    workspaceId: "beta",
    displayName: "Calendar",
    source: "crm-beta",
    origin: "",
  },
] as never;

it("labels a thread with the app it was started from", () => {
  expect(resolveOriginAppLabel(entries, "mail-2")?.displayName).toBe("Mail");
});

it("shows nothing for a plain chat", () => {
  expect(resolveOriginAppLabel(entries, null)).toBeNull();
  expect(resolveOriginAppLabel(entries, undefined)).toBeNull();
});

it("shows nothing when the app is not in this build's catalog", () => {
  expect(resolveOriginAppLabel(entries, "app-that-is-gone")).toBeNull();
});

describe("resolveThreadMetaLabel", () => {
  const scratchProjectTitle = "No project";

  it("names the app when the thread came from one", () => {
    expect(
      resolveThreadMetaLabel({
        originAppName: "Mail",
        projectDisplayName: scratchProjectTitle,
        scratchProjectTitle,
      }),
    ).toBe("Mail");
  });

  it("keeps a real project's name", () => {
    expect(
      resolveThreadMetaLabel({
        originAppName: null,
        projectDisplayName: "agent-native",
        scratchProjectTitle,
      }),
    ).toBe("agent-native");
  });

  it("shows nothing for a plain scratch chat instead of 'No project'", () => {
    expect(
      resolveThreadMetaLabel({
        originAppName: null,
        projectDisplayName: scratchProjectTitle,
        scratchProjectTitle,
      }),
    ).toBeNull();
  });
});

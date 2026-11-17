import type { ShellAppEntry } from "@agent-native/shell";
import { describe, expect, it } from "vite-plus/test";

import { workspaceAppEntryForSession } from "./workspaceAppSession";

const entry = (appId: string, profileId: string, url: string): ShellAppEntry =>
  ({
    workspaceId: "workspace-1",
    workspaceName: "Workspace",
    appId,
    displayName: appId,
    source: "workspace-app",
    capabilities: ["preview"],
    url,
    profileId,
  }) as ShellAppEntry;

const entries = [
  entry("calendar", "labs-calendar-2", "https://labs.agent-native.com/calendar-2"),
  entry("mail", "labs-mail-2", "https://labs.agent-native.com/mail-2"),
];

describe("workspaceAppEntryForSession", () => {
  it("matches the app whose profile the preview was opened with", () => {
    expect(
      workspaceAppEntryForSession(
        { profileId: "labs-calendar-2", url: "https://labs.agent-native.com/calendar-2" },
        entries,
      )?.appId,
    ).toBe("calendar");
  });

  it("matches a deep link on the app's own origin by path segment", () => {
    expect(
      workspaceAppEntryForSession(
        { profileId: undefined, url: "https://labs.agent-native.com/calendar-2/event/42" },
        entries,
      )?.appId,
    ).toBe("calendar");
  });

  it("does not claim a neighbouring path that merely starts with the app's path", () => {
    expect(
      workspaceAppEntryForSession(
        { profileId: undefined, url: "https://labs.agent-native.com/mail-21" },
        entries,
      ),
    ).toBeUndefined();
  });

  it("ignores another origin and an unknown page", () => {
    expect(
      workspaceAppEntryForSession(
        { profileId: undefined, url: "https://example.com/calendar-2" },
        entries,
      ),
    ).toBeUndefined();
    expect(
      workspaceAppEntryForSession(
        { profileId: undefined, url: "https://labs.agent-native.com/" },
        entries,
      ),
    ).toBeUndefined();
  });

  it("returns undefined for a session with no url yet", () => {
    expect(workspaceAppEntryForSession({ profileId: undefined, url: "" }, entries)).toBeUndefined();
    expect(
      workspaceAppEntryForSession({ profileId: "unknown-profile", url: undefined }, entries),
    ).toBeUndefined();
  });
});

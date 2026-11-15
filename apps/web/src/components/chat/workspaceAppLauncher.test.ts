import { describe, expect, it } from "vite-plus/test";

import { planWorkspaceAppOpen } from "./workspaceAppLauncher";

describe("planWorkspaceAppOpen", () => {
  // An App tab is a preview session scoped to a thread. A draft has no thread yet, so refusing the
  // click is exactly what the reporter saw: "Open Calendar from a project thread - a draft has no
  // thread to put it beside yet." The person asked for Calendar; give them Calendar.
  it("opens the app itself when there is no thread to put an App tab beside", () => {
    expect(planWorkspaceAppOpen("draft")).toEqual({ kind: "open-app" });
    expect(planWorkspaceAppOpen("none")).toEqual({ kind: "open-app" });
  });

  it("opens the App surface beside an existing thread", () => {
    expect(planWorkspaceAppOpen("thread")).toEqual({ kind: "app-surface" });
  });
});

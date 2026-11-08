import { describe, expect, it } from "vite-plus/test";
import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
} from "@agent-native/shell/appProfile";
import { matchAppCustomizationPrompt } from "./customizationIntent";
const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
describe("software customization routing", () => {
  it("routes explicit app edits while leaving ordinary app data requests alone", () => {
    for (const [prompt, appId] of [
      ["change the mail app to let me show multiple inboxes in one feed", "mail-2"],
      ["Please redesign Calendar with a week strip", "calendar-2"],
      ["add keyboard shortcuts to the Tasks app", "tasks-2"],
      ["customize Meeting Notes", "meeting-notes-2"],
      ["archive my mail", null],
      ["change the calendar event to Friday", null],
      ["add a task to review the mail app", null],
      ["explain how I could redesign Mail", null],
    ] as const)
      expect(matchAppCustomizationPrompt(prompt, entries)?.catalogId ?? null).toBe(appId);
  });
});

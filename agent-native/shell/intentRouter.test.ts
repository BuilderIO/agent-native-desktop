// @effect-diagnostics globalDate:off - Calendar paths use deterministic local civil dates.
import { describe, expect, it } from "vite-plus/test";
import { classifyAppIntent, isAppsListRequest, keepsWorkspaceAppContext } from "./intentRouter";

const now = new Date(2026, 10, 14, 23, 45);

describe("isAppsListRequest", () => {
  it.each(["what apps do I have", "show my apps", "list the apps in this workspace"])(
    "opens Dispatch's app list: %s",
    (message) => {
      expect(isAppsListRequest(message)).toBe(true);
      expect(classifyAppIntent(message, now)).toEqual({
        appId: "dispatch",
        view: "apps",
        deepLink: "/apps",
      });
    },
  );
  it.each(["build me an app for tasks", "what is an apps script", "open my docs"])(
    "ignores %s",
    (message) => expect(isAppsListRequest(message)).toBe(false),
  );
});

describe("classifyAppIntent", () => {
  it.each([
    ["open Tasks", "tasks", "/my-issues"],
    ["show my tasks", "tasks", "/my-issues"],
    ["whats in my tasks inbox", "tasks", "/inbox"],
    ["show my tasks in CRM", "crm", "/tasks"],
    ["open CRM", "crm", "/"],
    ["open Calendar", "calendar", "/day/2026/11/14"],
    ["show calendar December 2", "calendar", "/day/2026/12/02"],
    ["open my calender", "calendar", "/day/2026/11/14"],
    ["open Calendar next week", "calendar", "/week/2026/11/15"],
    ["open Calendar next month", "calendar", "/month/2026/12"],
    ["open Calendar last month", "calendar", "/month/2026/10"],
    ["open Calendar for February", "calendar", "/month/2027/02"],
    ["open Calendar for this meeting", "calendar", "/day/2026/11/14"],
    ["show my calendar tomorrow", "calendar", "/day/2026/11/15"],
    ["open my mail inbox", "mail", "/home"],
    ["open Mail drafts", "mail", "/home?folder=drafts"],
    ["open Gmail", "mail", "/home"],
    ["show meeting notes", "meeting-notes", "/my-notes"],
    ["show action items in Meeting Notes", "meeting-notes", "/action-items"],
    ["open Voice history", "voice", "/history"],
    ["open Dictation", "voice", "/history"],
    ["open Voice dictionary", "voice", "/dictionary"],
    ["open Clips dictations", "clips", "/dictate"],
    ["voice notes in Clips", "clips", "/dictate"],
    ["open Clips past meetings", "clips", "/meetings?tab=past"],
    ["open Brain indexing status", "brain", "/admin/indexing-status"],
    ["show my automations", "automations", "/overview"],
    ["show my saved insights in Product Analytics", "product-analytics", "/insights?tab=all"],
    ["open Analytics", "analytics", "/home"],
    ["show analytics", "analytics", "/home"],
    ["open my docs", "content", "/home"],
    ["open Notion", "content", "/home"],
    ["open my slides", "slides", "/"],
    ["show my decks", "slides", "/"],
    ["open Social", "social", "/"],
    ["switch to Social", "social", "/"],
    ["open Team Chat", "team-chat", "/home"],
  ])("explicit destination %s → %s", (message, appId, deepLink) => {
    expect(classifyAppIntent(message, now, "tasks")).toMatchObject({ appId, deepLink });
  });

  it.each([
    "what's on my todo list",
    "what do I need to do?",
    "my tasks",
    "my to-do list please",
    "what's on my plate?",
    "what does my day look like?",
    "my schedule on Jan 3rd 2027",
    "today's agenda",
    "am I free tomorrow?",
    "meetings next week",
    "calendar tomorrow",
    "open my design review notes",
    "pull up the design review note",
    "design review",
    "search my notes for pricing",
    "find pricing in my notes",
    "notes mentioning pricing",
    "pull up my voice notes",
    "show what i dictated",
    "my dictations",
    "recent voice notes",
    "what meetings did i have",
    "how’s indexing going",
    "show indexing status",
    "show my saved insights",
    "my todos from meetings",
    "dictionary add Kubernetes",
    "add Kubernetes to my dictionary",
    "summarize my last meeting",
    "automations",
    "what's in my inbox",
    "check my in box",
    "any emails from Sarah?",
    "draft a reply to Sarah",
    "open the draft",
    "show my drafts",
    "compose an email",
    "write an email to Sarah",
    "new email",
    "find my notebooks about revenue",
    "how are signups trending",
    "what is our retention?",
    "open the dashboard",
    "make a deck about Q4",
    "draft a presentation",
    "notes from my last meeting",
    "show my recent docs",
    "recent pages",
    "open my Q4 planning doc",
    "find onboarding docs",
    "any pages about onboarding",
    "draft a doc about our launch plan",
    "now show me tomorrow",
    "show me next month",
    "filter for GitHub",
    "any new notifications?",
    "hello",
    "tell me a joke",
    "draft a roadmap",
    "write a novel",
    "shuffle a deck of cards",
    "design a wooden deck",
    "write release notes for v2",
    "take notes on this",
    "write a calendar component",
    "fix the inbox API",
    "don't open my calendar",
    "do not switch to mail",
    "don't open Clips",
    "/calendar",
    "```tasks```",
    "https://example.com/mail",
    "talk about analytics and Social",
    "open Calendar and Mail",
    "open Calendar February 30",
    "open Calendar 2026-13-01",
    "check my dms and draft an email",
  ])("defers keyword or ambiguous request to the context-aware route: %s", (message) => {
    expect(classifyAppIntent(message, now)).toBeNull();
  });

  it.each(["there", "it", "that", "this"])("keeps Tasks for a deictic social task: %s", (word) => {
    const message = `ok thanks. add post the social post ${word}`;
    expect(classifyAppIntent(message, now, "tasks")).toBeNull();
    expect(keepsWorkspaceAppContext(message, "tasks")).toBe(true);
  });

  it.each([
    ["what's open right now", "mail"],
    ["tell me about this meeting", "calendar"],
    ["which meeting is this", "meeting-notes"],
    ["change that query to only include 2025", "analytics"],
    ["open the schedule", "social"],
    ["whats scheduled", "social"],
    ["show my recent projects", "analytics"],
    ["show the customer calls folder", "meeting-notes"],
    ["followup draft pls", "mail"],
    ["email myself the monthly orders", "mail"],
    ["mark this action item done", "meeting-notes"],
    ["rename my task list", "crm"],
    ["make it more formal", "mail"],
  ])("keeps the visible subject for %s in %s", (message, current) => {
    expect(classifyAppIntent(message, now, current)).toBeNull();
    expect(keepsWorkspaceAppContext(message, current)).toBe(true);
  });

  it("uses local dates across month/year boundaries and caps input", () => {
    expect(classifyAppIntent("open Calendar tomorrow", new Date(2026, 11, 31, 23))?.deepLink).toBe(
      "/day/2027/01/01",
    );
    expect(classifyAppIntent("open Calendar", new Date(Number.NaN))).toBeNull();
    expect(classifyAppIntent("open Tasks ".repeat(1000), now)).toBeNull();
  });
});

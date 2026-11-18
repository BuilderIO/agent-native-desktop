// @effect-diagnostics globalDate:off - Calendar paths use deterministic local civil dates.
import { describe, expect, it } from "vite-plus/test";
import { classifyAppIntent, isAppsListRequest } from "./intentRouter";

const now = new Date(2026, 10, 14, 23, 45);

describe("isAppsListRequest", () => {
  it.each(["what apps do I have", "show my apps", "list the apps in this workspace"])(
    "answers in chat: %s",
    (message) => {
      expect(isAppsListRequest(message)).toBe(true);
      expect(classifyAppIntent(message, now)).toBeNull();
    },
  );
  it.each(["build me an app for tasks", "what is an apps script", "open my docs"])(
    "ignores %s",
    (message) => expect(isAppsListRequest(message)).toBe(false),
  );
});

describe("classifyAppIntent", () => {
  it.each([
    ["what do I need to do?", "tasks", "my-list", "/my-issues"],
    ["show my recent docs", "content", "home", "/home"],
    ["whats in my docs", "content", "home", "/home"],
    ["recent pages", "content", "home", "/home"],
    ["open my Q4 planning doc", "content", "home", "/home"],
    ["search my docs for onboarding", "content", "search", "/home"],
    ["find onboarding docs", "content", "search", "/home"],
    ["any pages about onboarding", "content", "search", "/home"],
    ["draft a doc about our launch plan", "content", "home", "/home"],
    ["write up a launch plan doc", "content", "home", "/home"],
    ["new doc: launch plan", "content", "home", "/home"],
    ["pull up the notion spec", "content", "home", "/home"],
    ["what do I have to get done today?", "tasks", "my-list", "/my-issues"],
    ["what does my day look like?", "calendar", "day", "/day/2026/11/14"],
    ["show calendar December 2", "calendar", "day", "/day/2026/12/02"],
    ["my schedule on Jan 3rd 2027", "calendar", "day", "/day/2027/01/03"],
    ["open my design review notes", "meeting-notes", "my-notes", "/my-notes"],
    ["pull up the design review note", "meeting-notes", "my-notes", "/my-notes"],
    ["design review", "meeting-notes", "my-notes", "/my-notes"],
    ["search my notes for pricing", "meeting-notes", "search", "/search?q=pricing"],
    ["find pricing in my notes", "meeting-notes", "search", "/search?q=pricing"],
    ["notes mentioning pricing", "meeting-notes", "search", "/search?q=pricing"],
    ["pull up my voice notes", "clips", "dictate", "/dictate"],
    ["show what i dictated", "clips", "dictate", "/dictate"],
    ["my dictations", "clips", "dictate", "/dictate"],
    ["recent voice notes", "clips", "dictate", "/dictate"],
    ["what meetings did i have", "clips", "past-meetings", "/meetings?tab=past"],
    ["show my automations", "automations", "overview", "/overview"],
    ["automations", "automations", "overview", "/overview"],
    ["my todos from meetings", "meeting-notes", "action-items", "/action-items"],
    ["dictionary add Kubernetes", "voice", "dictionary", "/dictionary"],
    ["add Kubernetes to my dictionary", "voice", "dictionary", "/dictionary"],
    ["summarize my last meeting", "meeting-notes", "my-notes", "/my-notes"],
    ["what's on my todo list", "tasks", "my-list", "/my-issues"],
    ["show my tasks", "tasks", "my-list", "/my-issues"],
    ["what's on my plate?", "tasks", "my-list", "/my-issues"],
    ["open my issues", "tasks", "my-list", "/my-issues"],
    ["my to-do list please", "tasks", "my-list", "/my-issues"],
    ["show my to do list", "tasks", "my-list", "/my-issues"],
    ["any overdue tasks?", "tasks", "my-list", "/my-issues"],
    ["what do I have going on today", "calendar", "day", "/day/2026/11/14"],
    ["what's on today?", "calendar", "day", "/day/2026/11/14"],
    ["anything happening tomorrow?", "calendar", "day", "/day/2026/11/15"],
    ["what's on my calendar this week", "calendar", "week", "/week/2026/11/08"],
    ["show my schedule tomorrow", "calendar", "day", "/day/2026/11/15"],
    ["open my calender", "calendar", "day", "/day/2026/11/14"],
    ["today's agenda", "calendar", "day", "/day/2026/11/14"],
    ["show appointments on Monday", "calendar", "day", "/day/2026/11/16"],
    ["am I free tomorrow?", "calendar", "day", "/day/2026/11/15"],
    ["am I busy today?", "calendar", "day", "/day/2026/11/14"],
    ["meetings next week", "calendar", "week", "/week/2026/11/15"],
    ["calendar last week", "calendar", "week", "/week/2026/11/01"],
    ["calendar yesterday", "calendar", "day", "/day/2026/11/13"],
    ["schedule 2026-12-31", "calendar", "day", "/day/2026/12/31"],
    ["calendar next month", "calendar", "month", "/month/2026/12"],
    ["my schedule last month", "calendar", "month", "/month/2026/10"],
    ["whats in my tasks inbox", "tasks", "inbox", "/inbox"],
    ["what's in my inbox", "mail", "inbox", "/home"],
    ["check my in box", "mail", "inbox", "/home"],
    [
      "what's in my inbox — do not send, archive, delete, create or edit anything",
      "mail",
      "inbox",
      "/home",
    ],
    ["show my inbox; never draft replies", "mail", "inbox", "/home"],
    [
      "any emails from Sarah? Do not create or send anything.",
      "mail",
      "search",
      "/search/from%3Asarah",
    ],
    ["any emails from Sarah?", "mail", "search", "/search/from%3Asarah"],
    ["mail from Sarah Jones about Q4", "mail", "search", "/search/from%3A%22sarah%20jones%22"],
    ["email from sarah@example.com", "mail", "search", "/search/from%3Asarah%40example.com"],
    ["any e-mails from José?", "mail", "search", "/search/from%3Ajos%C3%A9"],
    ["draft a reply to Sarah", "mail", "drafts", "/home?folder=drafts"],
    ["open the draft", "mail", "drafts", "/home?folder=drafts"],
    ["show my drafts", "mail", "drafts", "/home?folder=drafts"],
    ["reply to the latest email", "mail", "drafts", "/home?folder=drafts"],
    ["compose an email", "mail", "compose", "/home?compose=1"],
    ["write an email to Sarah", "mail", "compose", "/home?compose=1"],
    ["new email", "mail", "compose", "/home?compose=1"],
    ["show analytics", "analytics", "dashboard", "/home"],
    ["find my notebooks about revenue", "analytics", "dashboard", "/home"],
    ["how are signups trending", "analytics", "dashboard", "/home"],
    ["what is our retention?", "analytics", "dashboard", "/home"],
    ["show conversion metrics", "analytics", "dashboard", "/home"],
    ["open the dashboard", "analytics", "dashboard", "/home"],
    ["how are sign-ups doing?", "analytics", "dashboard", "/home"],
    ["make a deck about Q4", "slides", "decks", "/"],
    ["show my decks", "slides", "decks", "/"],
    ["draft a presentation", "slides", "decks", "/"],
    ["open my slides", "slides", "decks", "/"],
    ["notes from my last meeting", "meeting-notes", "my-notes", "/my-notes"],
    ["what did we decide in the standup", "meeting-notes", "my-notes", "/my-notes"],
    ["show meeting notes", "meeting-notes", "my-notes", "/my-notes"],
    ["meeting recap please", "meeting-notes", "my-notes", "/my-notes"],
    ["what decisions did we make in the meeting", "meeting-notes", "my-notes", "/my-notes"],
    ["  WHAT’S IN MY INBOX?  ", "mail", "inbox", "/home"],
  ])("%s → %s/%s", (message, appId, view, deepLink) => {
    expect(classifyAppIntent(message, now)).toMatchObject({ appId, view, deepLink });
  });

  it.each([
    "hello",
    "what is 2 + 2?",
    "tell me a joke",
    "explain photosynthesis",
    "thanks",
    "now show me tomorrow",
    "today",
    "what should I cook today?",
    "draft a poem",
    "draft a reply to this question",
    "draft a roadmap",
    "draft a project plan",
    "calendar February 30",
    "write a task scheduler in Rust",
    "write a novel",
    "shuffle a deck of cards",
    "design a wooden deck",
    "implement a task runner",
    "explain the event loop",
    "write a calendar component",
    "fix the inbox API",
    "test the analytics function",
    "don't open my calendar",
    "do not switch to mail",
    "update the README docs",
    "add jsdoc to my helpers",
    "build a landing page for my site",
    "the notion of time",
    "write release notes for v2",
    "take notes on this",
    "what is a python dictionary",
    "/calendar",
    "```tasks```",
    "https://example.com/mail",
    "schedule 2026-02-30",
    "schedule 2026-13-01",
    "explain how automations work",
    "write a dictation parser",
    "don't open Clips",
  ])("leaves the pane alone: %s", (message) => {
    expect(classifyAppIntent(message, now)).toBeNull();
  });

  it.each([
    ["my tasks", "crm", "/tasks"],
    ["whats on my task list", "crm", "/tasks"],
    ["what do i need to do today", "crm", "/tasks"],
    ["open Tasks", "crm", "/my-issues"],
    ["show my tasks in CRM", "tasks", "/tasks"],
    ["my dictations", "clips", "/dictate"],
    ["my dictations", "voice", "/history"],
    ["open Voice history", "clips", "/history"],
    ["open Dictation", "clips", "/history"],
    ["my dictations in Voice", "clips", "/history"],
    ["voice notes in Clips", "voice", "/dictate"],
    ["open Clips dictations", "voice", "/dictate"],
    ["what meetings did i have", "clips", "/meetings?tab=past"],
    ["what meetings did i have in Calendar", "clips", "/day/2026/11/14"],
    ["what meetings did i have", "meeting-notes", null],
    ["what are my action items", "meeting-notes", "/action-items"],
    ["any follow ups i owe", "meeting-notes", "/action-items"],
    ["show my automations", "analytics", "/overview"],
    ["show automations in Analytics", "analytics", "/home"],
    ["now show me tomorrow", "calendar", "/day/2026/11/15"],
    ["and next week?", "calendar", "/week/2026/11/15"],
    ["show me Monday", "calendar", "/day/2026/11/16"],
    ["tomorrow", "mail", null],
    ["filter for GitHub", "mail", "/search/github"],
    ["filter for from:github.com", "mail", "/search/from%3Agithub.com"],
    ["filter for Sarah Jones", "mail", "/search/sarah%20jones"],
    ["filter for GitHub", "calendar", null],
    ["what should I cook tomorrow?", "calendar", null],
    ["draft a reply to this email saying thanks, I'll look tomorrow", "mail", null],
    ["reply to it: sounds good", "mail", null],
    ["draft a reply to Sarah", "mail", null],
    ["show me next month", "calendar", "/month/2026/12"],
    ["month view", "calendar", "/month/2026/11"],
    ["what's coming up in december", "calendar", "/month/2026/12"],
    ["what's coming up in february", "calendar", "/month/2027/02"],
    ["show me next month", "mail", null],
    ["what's in my inbox", "tasks", null],
    ["any new notifications?", "tasks", "/inbox"],
  ])("scopes follow-up %s to %s", (message, current, path) => {
    expect(classifyAppIntent(message, now, current)?.deepLink ?? null).toBe(path);
  });

  it.each([
    ["what's open right now", "mail"],
    ["tell me about this meeting", "calendar"],
    ["which meeting is this", "meeting-notes"],
    ["change that query to only include 2025", "analytics"],
    ["what do we have here", "social"],
    ["open the schedule", "social"],
    ["whats scheduled", "social"],
    ["show my recent projects", "analytics"],
    ["show the customer calls folder", "meeting-notes"],
    ["write a follow-up for that meeting", "mail"],
    ["followup draft pls", "mail"],
    ["email everyone in my first meeting tmrw", "mail"],
    ["draft renewal email", "mail"],
    ["email myself the monthly orders", "mail"],
    ["mark this action item done", "meeting-notes"],
    ["rename my task list", "crm"],
    ["make it more formal", "mail"],
  ])("keeps the visible subject for %s in %s", (message, current) => {
    expect(classifyAppIntent(message, now, current)).toBeNull();
  });

  it.each([
    ["search my docs for onboarding", "content", "onboarding"],
    ["find onboarding docs", "content", "onboarding"],
    ["any pages about onboarding", "content", "onboarding"],
    ["search my notes for pricing", "meeting-notes", "pricing"],
  ])("pre-opens the actual search for %s", (message, appId, search) => {
    const intent = classifyAppIntent(message, now);
    expect(intent).toMatchObject(
      appId === "content" ? { appId, search } : { appId, deepLink: `/search?q=${search}` },
    );
  });

  it("uses local dates across month/year boundaries and caps input", () => {
    expect(classifyAppIntent("calendar tomorrow", new Date(2026, 11, 31, 23))?.deepLink).toBe(
      "/day/2027/01/01",
    );
    expect(classifyAppIntent("calendar", new Date(Number.NaN))).toBeNull();
    expect(classifyAppIntent("tasks ".repeat(1000), now)).toBeNull();
  });
});

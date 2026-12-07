import { describe, expect, it } from "vite-plus/test";

import {
  assistantSuggestions,
  lastExchange,
  starterSuggestions,
} from "./assistantSuggestions.logic";

const resolve = (suggestion: { readonly prompt: string }) => suggestion.prompt;
const prompts = (context: Parameters<typeof assistantSuggestions>[0]) =>
  assistantSuggestions(context, resolve).map((chip) => chip.prompt);
const base = {
  connected: new Set<"mail" | "calendar">(),
  firstRun: false,
  lastUserText: null,
  lastAssistantText: null,
  predicted: null,
};

describe("assistantSuggestions", () => {
  it("leaves the first run to the welcome card's starters, which match what is connected", () => {
    expect(prompts({ ...base, firstRun: true, connected: new Set(["mail", "calendar"]) })).toEqual(
      [],
    );
    expect(starterSuggestions(new Set(["calendar"])).map((starter) => starter.prompt)).toEqual([
      "Find workflows to automate",
      "Block off an hour each day this week for focus time",
    ]);
    expect(
      starterSuggestions(new Set(["mail", "calendar"])).map((starter) => starter.prompt),
    ).toEqual([
      "Find workflows to automate",
      "Give me a morning brief of today's inbox and calendar",
      "Triage my inbox and draft replies to anything urgent",
    ]);
    expect(starterSuggestions(new Set()).map((starter) => starter.prompt)).toEqual([
      "Find workflows to automate",
    ]);
  });

  it("keeps the read-only suggestion for meetings the user could skip", () => {
    expect(
      prompts({
        ...base,
        connected: new Set(["calendar"]),
        lastUserText: "What meetings do I have?",
        workflowDiscoveryAvailable: false,
      }),
    ).toContain("Which meetings this week could I skip?");
  });

  it("offers discovery without requiring Mail or Calendar", () => {
    expect(prompts({ ...base, lastUserText: "hi" })).toEqual(["Find workflows to automate"]);
  });

  it("follows the topic of the last exchange, leads with the provider's prediction, and never repeats the last prompt", () => {
    expect(
      prompts({
        ...base,
        connected: new Set(["mail", "calendar"]),
        lastUserText: "Prep me for my next meeting",
        lastAssistantText: "Your 2pm meeting is with the design team.",
        predicted: "Move it to 3pm",
      }),
    ).toEqual([
      "Move it to 3pm",
      "Find workflows to automate",
      "Find a free hour tomorrow for focus time",
    ]);
  });
});

describe("lastExchange", () => {
  it("skips scheduled wake prompts so the welcome still counts as a first run", () => {
    expect(
      lastExchange([
        { role: "user", text: "[always-on wake] Welcome. The person did not write this message." },
        { role: "assistant", text: "Hi" },
      ]),
    ).toEqual({ lastUserText: null, lastAssistantText: "Hi", firstRun: true });
  });
});

import { describe, expect, it } from "vite-plus/test";

import { detectComputerUseIntent } from "./computerUseIntent.logic.ts";

describe("detectComputerUseIntent", () => {
  it.each([
    "open System Settings and turn on dark mode",
    "Click through Figma and screenshot each frame",
    "what's on my screen right now?",
    "please control my computer to rename these files",
    "find the vacation pictures in Photos",
    "put these slides in Keynote",
    "use computer use for this",
    "Launch Slack and scroll to the last unread message",
  ])("recognizes %j", (text) => {
    expect(detectComputerUseIntent(text)).toBe(true);
  });

  it.each([
    "",
    "fix the failing test in apps/web",
    "post a summary in Slack when you are done",
    "match the design in Figma",
    "run the notes migration",
    "the preview browser shows a blank page",
    "```\nopen Finder\n```",
    "see `click Figma` in the docs and https://figma.com/file/open-finder",
  ])("ignores %j", (text) => {
    expect(detectComputerUseIntent(text)).toBe(false);
  });

  it("accepts missing text", () => {
    expect(detectComputerUseIntent(null)).toBe(false);
    expect(detectComputerUseIntent(undefined)).toBe(false);
  });
});

// oxlint-disable effecttsgo/global-date -- the generated titles carry a fixed date so the table is stable.
import { describe, expect, it } from "vite-plus/test";
import { buildCaptureTitle } from "./CaptureTitle.ts";

// Generated with the reference bundle oracle over the inputs below (source pin 810b9e08,
// templates/clips/desktop/src/lib/recording-title.ts) and stored as data: the expected titles are the
// source's own output, never a slice of its code.
const CASES = [
  {
    input: {
      appName: "Figma",
      windowTitle: "Design file",
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Figma - Design file - 8 November 2026",
      sourceAppName: "Figma",
      sourceWindowTitle: "Design file",
    },
  },
  {
    input: {
      appName: "Google Chrome",
      windowTitle: "Docs \u2013 Q4 plan - Google Chrome",
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Docs \u2013 Q4 plan - 8 November 2026",
      sourceAppName: "Google Chrome",
      sourceWindowTitle: "Docs \u2013 Q4 plan - Google Chrome",
    },
  },
  {
    input: {
      appName: "arc",
      windowTitle: "Inbox - Arc",
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Inbox - Arc - 8 November 2026",
      sourceAppName: "arc",
      sourceWindowTitle: "Inbox - Arc",
    },
  },
  {
    input: {
      appName: "Figma",
      windowTitle: "Figma",
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Figma - 8 November 2026",
      sourceAppName: "Figma",
      sourceWindowTitle: "Figma",
    },
  },
  {
    input: {
      appName: "Figma",
      windowTitle: null,
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: { title: "Figma - 8 November 2026", sourceAppName: "Figma", sourceWindowTitle: null },
  },
  {
    input: {
      appName: null,
      windowTitle: "Keynote",
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Keynote - 8 November 2026",
      sourceAppName: null,
      sourceWindowTitle: "Keynote",
    },
  },
  {
    input: {
      appName: null,
      windowTitle: null,
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Window recording - 8 November 2026",
      sourceAppName: null,
      sourceWindowTitle: null,
    },
  },
  {
    input: {
      appName: null,
      windowTitle: null,
      displaySurface: "browser",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Browser tab - 8 November 2026",
      sourceAppName: null,
      sourceWindowTitle: null,
    },
  },
  {
    input: {
      appName: null,
      windowTitle: null,
      displaySurface: "monitor",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Screen recording - 8 November 2026",
      sourceAppName: null,
      sourceWindowTitle: null,
    },
  },
  {
    input: {
      appName: null,
      windowTitle: null,
      displaySurface: "monitor",
      mode: "camera",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Camera recording - 8 November 2026",
      sourceAppName: null,
      sourceWindowTitle: null,
    },
  },
  {
    input: {
      appName: "  Slack  ",
      windowTitle: "   #general   ",
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Slack - #general - 8 November 2026",
      sourceAppName: "Slack",
      sourceWindowTitle: "#general",
    },
  },
  {
    input: {
      appName: '"Figma"',
      windowTitle: "'Design file'",
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Figma - Design file - 8 November 2026",
      sourceAppName: "Figma",
      sourceWindowTitle: "Design file",
    },
  },
  {
    input: {
      appName: "Caf\u00e9",
      windowTitle: "cafe",
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Caf\u00e9 - cafe - 8 November 2026",
      sourceAppName: "Caf\u00e9",
      sourceWindowTitle: "cafe",
    },
  },
  {
    input: {
      appName:
        "XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
      windowTitle:
        "YYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYY",
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title:
        "XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX - YYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYY - 8 November 2026",
      sourceAppName:
        "XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
      sourceWindowTitle:
        "YYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYY",
    },
  },
  {
    input: {
      appName: "Safari",
      windowTitle: "Apple - Safari",
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Apple - 8 November 2026",
      sourceAppName: "Safari",
      sourceWindowTitle: "Apple - Safari",
    },
  },
  {
    input: {
      appName: "Firefox",
      windowTitle: "Mozilla Firefox",
      displaySurface: "window",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    },
    expected: {
      title: "Mozilla Firefox - 8 November 2026",
      sourceAppName: "Firefox",
      sourceWindowTitle: "Mozilla Firefox",
    },
  },
] as const;

describe("capture title", () => {
  it("reproduces the source's generated titles exactly", () => {
    for (const { input, expected } of CASES) {
      const built = buildCaptureTitle(input as never);
      expect(built.title, JSON.stringify(input)).toBe(expected.title);
      expect(built.sourceAppName).toBe(expected.sourceAppName);
      expect(built.sourceWindowTitle).toBe(expected.sourceWindowTitle);
      expect(built.titleSource).toBe("context");
    }
  });

  it("prefixes nothing and never returns an empty title", () => {
    const built = buildCaptureTitle({
      appName: "",
      windowTitle: "   ",
      displaySurface: "monitor",
      mode: "screen",
      now: new Date("2026-11-08T20:00:00Z"),
    });
    expect(built.title).toBe("Screen recording - 8 November 2026");
  });
});

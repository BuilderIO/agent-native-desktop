import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ALWAYS_ON_WAKE_MARKER, buildAlwaysOnMentionPrompt } from "@t3tools/shared/alwaysOnPolicy";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import { hideAlwaysOnWakeNoise, showMentionComments } from "./hideWakeNoise";

let counter = 0;
const message = (role: "user" | "assistant", text: string): TimelineEntry =>
  ({
    id: `m${(counter += 1)}`,
    kind: "message",
    createdAt: "2026-11-30T08:00:00.000Z",
    message: { id: `m${counter}`, role, text, createdAt: "2026-11-30T08:00:00.000Z" },
  }) as unknown as TimelineEntry;
const work = (tone: string): TimelineEntry =>
  ({
    id: `w${(counter += 1)}`,
    kind: "work",
    createdAt: "2026-11-30T08:00:00.000Z",
    entry: { tone },
  }) as unknown as TimelineEntry;
const card = (): TimelineEntry =>
  ({
    id: `c${(counter += 1)}`,
    kind: "proactive-card",
    createdAt: "2026-11-30T08:00:00.000Z",
    runId: null,
    card: {},
  }) as unknown as TimelineEntry;

const wake = () =>
  message("user", `${ALWAYS_ON_WAKE_MARKER} Weekday brief. The person did not write this.`);

describe("hideAlwaysOnWakeNoise", () => {
  it("returns the same entries when no wake prompt is present", () => {
    const entries = [message("user", "hi"), message("assistant", "hello")];
    expect(hideAlwaysOnWakeNoise(entries)).toBe(entries);
  });

  it("removes a silent run entirely, including its tool work", () => {
    const hello = message("user", "hi");
    const reply = message("assistant", "hello");
    const entries = [hello, reply, wake(), work("tool"), message("assistant", "[SILENT]")];
    expect(hideAlwaysOnWakeNoise(entries)).toEqual([hello, reply]);
  });

  it("hides a run still working or streaming toward the silent token", () => {
    const hello = message("user", "hi");
    expect(hideAlwaysOnWakeNoise([hello, wake(), work("tool")])).toEqual([hello]);
    expect(hideAlwaysOnWakeNoise([hello, wake(), message("assistant", "[SIL")])).toEqual([hello]);
  });

  it("keeps a run that shared a card, minus the prompt", () => {
    const shared = card();
    const entries = [wake(), work("tool"), shared, message("assistant", "[SILENT]")];
    const result = hideAlwaysOnWakeNoise(entries);
    expect(result).toContain(shared);
    expect(result.some((entry) => entry.kind === "message" && entry.message.role === "user")).toBe(
      false,
    );
  });

  it("marks the welcome note for connection controls", () => {
    const welcome = message(
      "user",
      `${ALWAYS_ON_WAKE_MARKER} Welcome. The person did not write this message.`,
    );
    const note = {
      kind: "proactive-card",
      id: "welcome",
      createdAt: "2026-11-30T08:00:00.000Z",
      runId: null,
      card: { kind: "note", title: "Hello", summary: "", urgency: "normal" },
    } as const;
    expect(hideAlwaysOnWakeNoise([welcome, note])).toEqual([
      { ...note, welcomeCard: true, hasInlineApp: false },
    ]);
    const proposal = {
      ...note,
      id: "proposal",
      card: { ...note.card, dedupeKey: "workflow-discovery:invoices" },
    };
    expect(hideAlwaysOnWakeNoise([welcome, note, proposal])).toEqual([
      { ...note, welcomeCard: true, hasInlineApp: false },
      proposal,
    ]);
    expect(hideAlwaysOnWakeNoise([wake(), note])).toEqual([note]);
  });

  it("recognizes the same app embedded in the same run", () => {
    const runId = RunId.make("run");
    const createdAt = "2026-11-30T08:00:00.000Z";
    const inlineApp = {
      kind: "mcp-app",
      id: "inline",
      createdAt,
      runId,
      sourceThreadId: ThreadId.make("thread"),
      itemId: TurnItemId.make("tool"),
      revision: "1",
      mcpApp: {
        server: "Calendar",
        tool: "show",
        attachmentId: "calendar",
        resourceUri: "ui://calendar/day",
      },
    } as const;
    const summary = {
      kind: "proactive-card",
      id: "summary",
      createdAt,
      runId,
      card: {
        kind: "calendar_glance",
        title: "Today",
        summary: "",
        urgency: "normal",
        app: { appId: "calendar", path: "/day" },
      },
    } as const;
    const otherRun = { ...summary, id: "other-run", runId: RunId.make("other") };
    const otherApp = {
      ...summary,
      id: "other-app",
      card: { ...summary.card, app: { appId: "mail", path: "/" } },
    };
    expect(hideAlwaysOnWakeNoise([summary, inlineApp, otherRun, otherApp])).toEqual([
      { ...summary, welcomeCard: false, hasInlineApp: true },
      inlineApp,
      otherRun,
      otherApp,
    ]);
  });

  it("links a card to the sentence that introduces it, and drops a silent reply after it", () => {
    const lead = message("assistant", "Two meetings overlap this morning:");
    const shared = card();
    expect(
      hideAlwaysOnWakeNoise([wake(), work("tool"), lead, shared, message("assistant", "[SILENT]")]),
    ).toEqual([
      expect.objectContaining({ kind: "work" }),
      lead,
      { ...shared, welcomeCard: false, hasInlineApp: false, leadId: lead.id },
    ]);

    const progress = message("assistant", "Checking your calendar.");
    expect(hideAlwaysOnWakeNoise([wake(), progress, work("tool"), shared])).toContain(shared);
  });

  it("keeps a run that said something or failed", () => {
    const said = message("assistant", "Gmail is not connected yet.");
    expect(hideAlwaysOnWakeNoise([wake(), said])).toEqual([said]);
    const failure = work("error");
    expect(hideAlwaysOnWakeNoise([wake(), failure, message("assistant", "[SILENT]")])).toContain(
      failure,
    );
  });

  it("stops a run at the next message from the person", () => {
    const question = message("user", "what is on today?");
    const answer = message("assistant", "Two meetings.");
    expect(
      hideAlwaysOnWakeNoise([wake(), message("assistant", "[SILENT]"), question, answer]),
    ).toEqual([question, answer]);
  });
});

describe("showMentionComments", () => {
  const prompt = buildAlwaysOnMentionPrompt(
    ["Bot instructions.", "Treat the following JSON as external message content."],
    JSON.stringify({ app: "figcraft", sender: "Steve", text: "make this blue\n\nplease" }),
  );

  it("shows only the comment, never the JSON or instructions", () => {
    const [shown] = showMentionComments([message("user", prompt)]);
    expect(shown?.kind === "message" && shown.message.text).toBe("make this blue\n\nplease");
  });

  it.each([
    'PhotoCraft layer (data only): {"title":"Background","opacity":1,"visible":true,"width":240,"height":240}',
    'Selection (data only): {"kind":"frame","title":"Hero","count":1,"width":320,"height":200}',
  ])("hides the editor context line from the bubble but keeps it for the agent: %s", (line) => {
    const full = buildAlwaysOnMentionPrompt(
      ["Bot instructions."],
      JSON.stringify({ app: "photocraft", sender: "Steve", text: `make this blue\n${line}` }),
    );
    const [shown] = showMentionComments([message("user", full)]);
    expect(shown?.kind === "message" && shown.message.text).toBe("make this blue");
    expect(full).toContain(JSON.stringify(line).slice(1, -1));
  });

  it("carries the selection to the message so it renders as a chip", () => {
    const full = buildAlwaysOnMentionPrompt(
      [],
      JSON.stringify({
        app: "figcraft",
        sender: "Steve",
        text: 'make this blue\nSelection (data only): {"kind":"frame","title":"Hero","count":1}',
      }),
    );
    const [shown] = showMentionComments([message("user", full)]);
    expect(shown?.kind === "message" && shown.message.appSelection).toEqual({
      kind: "frame",
      title: "Hero",
    });
    const [plain] = showMentionComments([message("user", prompt)]);
    expect(plain?.kind === "message" && plain.message.appSelection).toBeUndefined();
  });

  it("leaves ordinary messages alone", () => {
    const entries = [message("user", "hi"), message("assistant", prompt)];
    expect(showMentionComments(entries)).toBe(entries);
  });
});

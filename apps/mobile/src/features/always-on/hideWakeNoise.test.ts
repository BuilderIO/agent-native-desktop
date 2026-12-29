import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ALWAYS_ON_WAKE_MARKER } from "@t3tools/shared/alwaysOnPolicy";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadFeed,
  deriveThreadFeedPresentation,
  type ThreadFeedEntry,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { hideAlwaysOnWakeNoise } from "./hideWakeNoise";

let counter = 0;
const message = (role: string, text: string): ThreadFeedEntry =>
  ({
    type: "message",
    id: `m${(counter += 1)}`,
    createdAt: "2026-11-30T08:00:00.000Z",
    message: { id: `m${counter}`, role, text },
  }) as unknown as ThreadFeedEntry;
const other = (type: string, extra: Record<string, unknown> = {}): ThreadFeedEntry =>
  ({
    type,
    id: `o${(counter += 1)}`,
    createdAt: "2026-11-30T08:00:00.000Z",
    ...extra,
  }) as unknown as ThreadFeedEntry;

const wake = () =>
  message("user", `${ALWAYS_ON_WAKE_MARKER} Weekday brief. The person did not write this.`);

describe("hideAlwaysOnWakeNoise", () => {
  it("returns the same feed when no wake prompt is present", () => {
    const feed = [message("user", "hi"), message("assistant", "hello")];
    expect(hideAlwaysOnWakeNoise(feed)).toBe(feed);
  });

  it("removes a silent run entirely, including its tool work and thinking", () => {
    const hello = message("user", "hi");
    const reply = message("assistant", "hello");
    const feed = [
      hello,
      reply,
      wake(),
      other("activity-group"),
      other("work-toggle", { hasFailure: false }),
      other("thinking"),
      message("assistant", "[SILENT]"),
    ];
    expect(hideAlwaysOnWakeNoise(feed)).toEqual([hello, reply]);
  });

  it("hides a run still streaming toward the silent token", () => {
    const hello = message("user", "hi");
    expect(hideAlwaysOnWakeNoise([hello, wake(), message("assistant", "[SIL")])).toEqual([hello]);
  });

  it("links a card to the sentence that introduces it, and drops a silent reply after it", () => {
    const lead = message("assistant", "Two meetings overlap this morning:");
    const shared = other("proactive-card", { runId: null, card: {} });
    const [first, second, ...rest] = hideAlwaysOnWakeNoise([
      wake(),
      lead,
      shared,
      message("assistant", "[SILENT]"),
    ]);
    expect([first, rest]).toEqual([lead, []]);
    expect(second).toMatchObject({
      id: shared.id,
      leadId: lead.type === "message" && lead.message.id,
    });
  });

  it("keeps a run that said something or failed, minus the prompt", () => {
    const said = message("assistant", "Gmail is not connected yet.");
    expect(hideAlwaysOnWakeNoise([wake(), said])).toEqual([said]);
    const failure = other("work-toggle", { hasFailure: true });
    expect(hideAlwaysOnWakeNoise([wake(), failure, message("assistant", "[SILENT]")])).toContain(
      failure,
    );
  });

  it("keeps workflow proposals actionable at welcome and hides the weekly discovery transcript", () => {
    const proposal = other("proactive-card", {
      card: { kind: "note", dedupeKey: "workflow-discovery:invoices" },
    });
    const welcome = message(
      "user",
      `${ALWAYS_ON_WAKE_MARKER} Welcome. The person did not write this message.`,
    );
    expect(hideAlwaysOnWakeNoise([welcome, proposal])).toEqual([proposal]);

    const weekly = message(
      "user",
      `${ALWAYS_ON_WAKE_MARKER} Weekly workflow discovery. The person did not write this message.`,
    );
    expect(
      hideAlwaysOnWakeNoise([
        weekly,
        other("activity-group"),
        proposal,
        message("assistant", "[SILENT]"),
      ]),
    ).toEqual([proposal]);
  });

  it("stops a run at the next message from the person", () => {
    const question = message("user", "what is on today?");
    const answer = message("assistant", "Two meetings.");
    expect(
      hideAlwaysOnWakeNoise([wake(), message("assistant", "[SILENT]"), question, answer]),
    ).toEqual([question, answer]);
  });

  it("keeps a card's lead sentence in view once its run settles", () => {
    const at = DateTime.makeUnsafe("2026-12-07T08:00:00.000Z");
    const threadId = ThreadId.make("thread-1");
    const runId = RunId.make("run-1");
    const base = (id: string, ordinal: number) => ({
      id: TurnItemId.make(id),
      threadId,
      runId,
      ordinal,
      status: "completed" as const,
      createdAt: at,
      updatedAt: at,
    });
    const projected = (
      item: OrchestrationV2TurnItem,
      position: number,
    ): OrchestrationV2ProjectedTurnItem => ({
      position,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    });
    const userMessage = (): OrchestrationV2TurnItem =>
      ({
        ...base("user", 0),
        type: "user_message",
        messageId: MessageId.make("user"),
        text: `${ALWAYS_ON_WAKE_MARKER} Morning brief.`,
        attachments: [],
      }) as unknown as OrchestrationV2TurnItem;
    const reply = (text: string, ordinal: number) =>
      projected(
        {
          ...base(text, ordinal),
          type: "assistant_message",
          messageId: MessageId.make(text),
          text,
          streaming: false,
        } as unknown as OrchestrationV2TurnItem,
        ordinal,
      );
    const shared = {
      ...base("shared", 3),
      type: "dynamic_tool",
      toolName: "t3_share_with_user",
      input: { kind: "calendar_glance", title: "Overlap", summary: "", urgency: "normal" },
      output: { shareStatus: "delivered", shareItemId: "card-shared" },
    } as unknown as OrchestrationV2TurnItem;
    const feed = hideAlwaysOnWakeNoise(
      buildThreadFeed([
        projected(userMessage(), 0),
        reply("progress", 1),
        reply("lead", 2),
        projected(shared, 3),
        reply("after", 4),
      ]),
    );
    for (const toolCallVisibility of ["showAll", "zen"] as const) {
      const shown = deriveThreadFeedPresentation(
        feed,
        null,
        new Set(),
        new Set(),
        null,
        false,
        undefined,
        { toolCallVisibility, revealedMessageId: null },
      ).flatMap((entry) =>
        entry.type === "message" && entry.message.role === "assistant"
          ? [entry.message.text]
          : entry.type === "proactive-card"
            ? ["card"]
            : [],
      );
      expect(shown).toEqual(["lead", "card", "after"]);
    }
  });
});

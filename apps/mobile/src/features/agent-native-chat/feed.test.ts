import type { AgentThreadState } from "@agent-native/agentkit";
import { describe, expect, it } from "vite-plus/test";

import { isRunning, threadToFeed } from "./feed";

const thread = (overrides: Record<string, unknown>) =>
  ({
    messages: [],
    activeRunIds: [],
    runs: {},
    ...overrides,
  }) as unknown as AgentThreadState;

const message = (id: string, role: string, parts: unknown[]) => ({
  id,
  role,
  parts,
  createdAt: "2026-11-14T10:00:00.000Z",
});

describe("threadToFeed", () => {
  it("shows text messages in order and skips empty or non-chat ones", () => {
    const feed = threadToFeed(
      thread({
        messages: [
          message("a", "user", [{ type: "text", text: "hi" }]),
          message("b", "assistant", [{ type: "data", data: {} }]),
          message("c", "system", [{ type: "text", text: "hidden" }]),
          message("d", "assistant", [
            { type: "text", text: "hello" },
            { type: "text", text: "there" },
          ]),
        ],
      }),
      "t1",
    );
    expect(feed.map((entry) => entry.type === "message" && entry.message.text)).toEqual([
      "hi",
      "hello\nthere",
    ]);
  });

  it("marks only the last assistant message as streaming while a run is active", () => {
    const state = thread({
      messages: [
        message("a", "user", [{ type: "text", text: "hi" }]),
        message("b", "assistant", [{ type: "text", text: "wor" }]),
      ],
      activeRunIds: ["r1"],
      runs: { r1: { status: "running" } },
    });
    expect(isRunning(state)).toBe(true);
    const streaming = threadToFeed(state, "t1").map(
      (entry) => entry.type === "message" && entry.message.streaming,
    );
    expect(streaming).toEqual([false, true]);
  });
});

import { ALWAYS_ON_WAKE_MARKER } from "@t3tools/shared/alwaysOnPolicy";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import { hideAlwaysOnWakeNoise } from "./hideWakeNoise";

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

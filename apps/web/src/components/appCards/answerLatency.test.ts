import { expect, it } from "vite-plus/test";
import { medianAnswerLatency } from "./answerLatency";

it("calculates the median response time from client answer records", () => {
  const record = (latencyMs: number) => ({
    askedAt: "2026-01-01T00:00:00.000Z",
    answeredAt: "2026-01-01T00:00:00.000Z",
    latencyMs,
  });
  expect(medianAnswerLatency([])).toBeNull();
  expect(medianAnswerLatency([record(300), record(100), record(200)])).toBe(200);
  expect(medianAnswerLatency([record(100), record(300)])).toBe(200);
});

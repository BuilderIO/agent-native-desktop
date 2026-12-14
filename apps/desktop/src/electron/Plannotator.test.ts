import { expect, it, vi } from "vite-plus/test";
import { reviewFeedback } from "./Plannotator.ts";

vi.mock("electron", () => ({}));

it("accepts notes only for the open review and distinguishes dismissal from failure", () => {
  const plan = "/reviews/Plan.md";
  const parse = (decision: string, extra = {}) =>
    reviewFeedback(JSON.stringify({ target: plan, decision, ...extra }), plan);
  expect(parse("annotated", { feedback: "Check the distance." })).toBe("Check the distance.");
  expect(parse("annotated", { nothingToSend: true, feedback: "No feedback" })).toBe("");
  expect(parse("dismissed")).toBe("");
  expect(parse("annotated", { target: "/other.md", feedback: "Wrong file" })).toBeUndefined();
  expect(parse("annotated")).toBeUndefined();
  expect(parse("unknown", { feedback: "No" })).toBeUndefined();
  expect(reviewFeedback("bad output", plan)).toBeUndefined();
});

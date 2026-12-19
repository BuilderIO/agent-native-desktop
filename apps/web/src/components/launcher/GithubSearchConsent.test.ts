import { describe, expect, it } from "vite-plus/test";
import { githubSearchAnswer } from "./GithubSearchConsent";

describe("githubSearchAnswer", () => {
  it("approves only an explicit Search with the edited, trimmed terms", () => {
    expect(githubSearchAnswer("search", "  local notes ")).toEqual({
      status: "approved",
      terms: "local notes",
    });
  });
  it("declines on cancel, close or blank terms", () => {
    expect(githubSearchAnswer("cancel", "local notes")).toEqual({ status: "declined" });
    expect(githubSearchAnswer("search", "   ")).toEqual({ status: "declined" });
  });
  it("caps what can be sent", () => {
    const answer = githubSearchAnswer("search", "x".repeat(500));
    expect(answer.status === "approved" && answer.terms.length).toBe(120);
  });
});

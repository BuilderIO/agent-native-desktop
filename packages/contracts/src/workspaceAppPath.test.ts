import { describe, expect, it } from "vite-plus/test";
import { resolveWorkspaceAppPath, workspaceAppLocationMatches } from "./workspaceAppPath.ts";

describe("workspace app paths", () => {
  it("accepts a rendered router canonical thread URL without accepting a different thread", () => {
    expect(
      workspaceAppLocationMatches(
        "https://example.com/mail-2/thread/a",
        "https://example.com/mail-2/home?thread=a&account=me",
      ),
    ).toBe(true);
    expect(
      workspaceAppLocationMatches(
        "https://example.com/mail-2/thread/a",
        "https://example.com/mail-2/home?thread=b",
      ),
    ).toBe(false);
    expect(
      workspaceAppLocationMatches(
        "https://example.com/mail-2/search/from%3Agithub.com",
        "https://example.com/mail-2/home",
      ),
    ).toBe(false);
  });
  it("keeps relative routes and query strings under the app mount", () => {
    const base = "https://example.com/mail-2";
    expect(
      resolveWorkspaceAppPath(
        "https://example.com/tasks",
        "/_agent-native/open?view=issue&issueId=issue-1&agentSidebar=closed",
      ),
    ).toBe("https://example.com/tasks/issue/issue-1");
    expect(resolveWorkspaceAppPath(base)).toBe(base);
    expect(resolveWorkspaceAppPath(base, "/search/from%3Agithub.com")).toBe(
      `${base}/search/from%3Agithub.com`,
    );
    expect(resolveWorkspaceAppPath(base, "/home?draftId=draft-1")).toBe(
      `${base}/home?draftId=draft-1`,
    );
    expect(resolveWorkspaceAppPath(base, `${base}/thread/123`)).toBe(`${base}/thread/123`);
    for (const path of [
      "https://other.example/mail-2",
      "https://example.com/calendar-2",
      "https://example.com/mail-20",
      "//other.example/mail-2",
      "/../../calendar-2",
      "/%2e%2e/calendar-2",
      "/%2f../calendar-2",
      "javascript:alert(1)",
      "https://user:pass@example.com/mail-2",
      "/x\\y",
    ]) {
      expect(() => resolveWorkspaceAppPath(base, path), path).toThrow();
    }
  });
});

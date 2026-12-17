import { describe, expect, it } from "vite-plus/test";
import {
  matchWorkspaceAppLink,
  resolveWorkspaceAppPath,
  sameWorkspaceAppView,
  workspaceAppDestination,
  workspaceAppLocationMatches,
} from "./workspaceAppPath.ts";

describe("workspace app paths", () => {
  it("accepts a rendered router canonical thread URL without accepting a different thread", () => {
    expect(
      workspaceAppLocationMatches(
        "https://example.com/mail-2/thread/a?account=alpha",
        "https://example.com/mail-2/home?thread=a&account=beta",
      ),
    ).toBe(false);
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
  it.each([
    ["/issue/issue-1?agentSidebar=closed", "/issue/issue-1", true],
    ["/issue/issue-1", "/_agent-native/open?view=issue&issueId=issue-1&agentSidebar=closed", true],
    ["/issue/issue-1", "/issue/issue-2", false],
    ["/issue/issue-1?account=mine", "/issue/issue-1?account=other", false],
  ])("matches rendered issue routes %s / %s", (expected, actual, matches) => {
    expect(
      workspaceAppLocationMatches(
        `https://example.com/tasks${expected}`,
        `https://example.com/tasks${actual}`,
      ),
    ).toBe(matches);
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

describe("workspace app links", () => {
  const labs = "https://labs.example";
  const apps = [
    { id: "mail", url: `${labs}/mail-2` },
    { id: "calendar", url: `${labs}/calendar-2` },
    { id: "ws-1:mail", url: "https://team.example/mail" },
    { id: "ws-1:root", url: "https://team.example/" },
    { id: "browser", url: "agent-native://browser" },
  ];
  const match = (href: string) => {
    const found = matchWorkspaceAppLink(href, apps, (app) => app);
    return found && [found.app.id, found.url];
  };

  it.each([
    [`${labs}/mail-2`, "mail", `${labs}/mail-2`],
    [
      `${labs}/mail-2/home?cv=urgent&account=a%40b.c`,
      "mail",
      `${labs}/mail-2/home?cv=urgent&account=a%40b.c`,
    ],
    [
      "/mail-2/home?thread=1&account=a%40b.c",
      "mail",
      `${labs}/mail-2/home?thread=1&account=a%40b.c`,
    ],
    [
      "/_agent-native/open?app=mail&to=%2Fthread%2F1%3Faccount%3Dme",
      "mail",
      `${labs}/mail-2/thread/1?account=me`,
    ],
    [
      "/_agent-native/open?app=calendar-2&to=/calendar-2/day/2026/12/07",
      "calendar",
      `${labs}/calendar-2/day/2026/12/07`,
    ],
    [
      `${labs}/_agent-native/open?app=mail&to=/home&f_from=bo`,
      "mail",
      `${labs}/mail-2/home?f_from=bo`,
    ],
    [
      `${labs}/mail-2/_agent-native/open?app=mail&view=x&to=/thread/1`,
      "mail",
      `${labs}/mail-2/thread/1`,
    ],
    [
      `${labs}/mail-2/_agent-native/open?view=inbox&threadId=1`,
      "mail",
      `${labs}/mail-2/_agent-native/open?view=inbox&threadId=1`,
    ],
    [
      "https://team.example/_agent-native/open?app=mail&to=/home",
      "ws-1:mail",
      "https://team.example/mail/home",
    ],
    ["https://team.example/mail/home", "ws-1:mail", "https://team.example/mail/home"],
    ["https://team.example/other", "ws-1:root", "https://team.example/other"],
  ])("opens %s in its app", (href, id, url) => {
    expect(match(href)).toEqual([id, url]);
  });

  it.each([
    "https://evil.example/mail-2/home",
    "https://evil.example/_agent-native/open?app=mail&to=/home",
    `${labs}/mail-20/home`,
    `${labs}/pricing`,
    "https://user:pass@labs.example/mail-2/home",
    "//labs.example/mail-2/home",
    "/_agent-native/open?app=missing&to=/home",
    "/_agent-native/open?to=/home",
    "/_agent-native/open?app=mail&to=https://evil.example",
    "/_agent-native/open?app=mail&to=//evil.example",
    "/_agent-native/open?app=mail&to=/_agent-native/sign-out",
    `${labs}/mail-2/_agent-native/sign-in`,
    `${labs}/mail-2/api/export`,
    "/Users/me/mail-2",
    "mailto:me@example.com",
    "#section",
  ])("leaves %s to its usual handler", (href) => {
    expect(match(href)).toBeNull();
  });

  it.each(["account", "cv", "selected", "thread", "date"])(
    "treats another %s as another view",
    (key) => {
      const view = (value: string) => `${labs}/mail-2/home?${key}=${value}`;
      expect(sameWorkspaceAppView(view("a"), view("b"))).toBe(false);
      expect(sameWorkspaceAppView(view("a"), `${labs}/mail-2/home`)).toBe(false);
      expect(sameWorkspaceAppView(view("a"), `${view("a")}&agentSidebar=closed`)).toBe(true);
    },
  );

  it("keeps the open mailbox unless the link names one", () => {
    const current = `${labs}/mail-2/home?account=a`;
    expect(workspaceAppDestination(current, `${labs}/mail-2/thread/1`)).toBe(
      `${labs}/mail-2/thread/1?account=a`,
    );
    expect(workspaceAppDestination(current, `${labs}/mail-2/home?account=b`)).toBe(
      `${labs}/mail-2/home?account=b`,
    );
  });
});

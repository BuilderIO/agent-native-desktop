import { describe, expect, it } from "vite-plus/test";
import type { ShellAppEntry } from "./appProfile";
import {
  appsUsedByRun,
  collectAppTags,
  formatAppTag,
  matchAppTags,
  messageAppChipEntries,
  stripAppTags,
  taggedAppEntries,
} from "./appTags";

const app = (workspaceId: string, workspaceName: string, appId: string, displayName: string) =>
  ({
    workspaceId,
    workspaceName,
    appId,
    displayName,
    source: "workspace-app",
    capabilities: ["preview"],
    profileId: `${workspaceId}-${appId}`,
    url: `https://${workspaceId}.example/${appId}`,
  }) satisfies ShellAppEntry;

const labs = [
  app("beta", "Labs", "analytics", "Analytics"),
  app("beta", "Labs", "calendar", "Calendar"),
  app("beta", "Labs", "chat", "Team Chat"),
  app("beta", "Labs", "dictation", "Dictation"),
  app("beta", "Labs", "social", "Social"),
];
const builder = [app("ws-builder", "Builder.io", "content", "Content")];

describe("matchAppTags", () => {
  it("puts prefix matches first, then subsequence matches in catalogue order", () => {
    const matches = matchAppTags(labs, "ca", "Apps");
    expect(matches.map((match) => match.entry.displayName)).toEqual([
      "Calendar",
      "Team Chat",
      "Dictation",
      "Social",
    ]);
    expect(matches[0]!.matched).toEqual([0, 1]);
    expect(matches[1]!.matched).toEqual([5, 7]);
  });

  it("labels one workspace Apps and several workspaces by name at each run", () => {
    expect(matchAppTags(labs, "", "Apps").map((match) => match.header)).toEqual([
      "Apps",
      null,
      null,
      null,
      null,
    ]);
    const mixed = matchAppTags([...labs, ...builder], "c", "Apps");
    expect(mixed.map((match) => [match.entry.displayName, match.header])).toEqual([
      ["Calendar", "Labs"],
      ["Content", "Builder.io"],
      ["Analytics", "Labs"],
      ["Team Chat", null],
      ["Dictation", null],
      ["Social", null],
    ]);
  });

  it("orders by workspace before catalogue order and stops at seven", () => {
    const many = Array.from({ length: 9 }, (_, index) =>
      app("beta", "Labs", `a${index}`, `A${index}`),
    );
    expect(matchAppTags(many, "a", "Apps")).toHaveLength(7);
    expect(matchAppTags([...builder, ...labs], "", "Apps")[0]!.entry.appId).toBe("content");
    expect(matchAppTags(labs, "zz", "Apps")).toEqual([]);
  });
});

describe("app tag tokens", () => {
  it("round-trips through the message text", () => {
    const token = formatAppTag(labs[1]!);
    expect(token).toBe("[@Calendar](app:calendar)");
    const connected = formatAppTag({ ...builder[0]!, workspaceId: "ws-0123abcd" });
    expect(connected).toBe("[@Content](app:ws-0123abcd:content)");
    const text = `${token} what is on today and check ${connected} too`;
    expect(collectAppTags(text).map((tag) => [tag.name, tag.app])).toEqual([
      ["Calendar", "calendar"],
      ["Content", "ws-0123abcd:content"],
    ]);
    expect(stripAppTags(text)).toBe("what is on today and check too");
    expect(stripAppTags("plain [link](https://x.test)")).toBe("plain [link](https://x.test)");
    expect(stripAppTags("check [@Calendar](app:calendar).\n    indented code")).toBe(
      "check.\n    indented code",
    );
  });

  it("resolves tags to apps once each, skipping unknown apps", () => {
    const text = "[@Calendar](app:calendar) [@Gone](app:gone) [@Calendar](app:calendar)";
    expect(taggedAppEntries(text, labs).map((entry) => entry.appId)).toEqual(["calendar"]);
  });
});

describe("message app chips", () => {
  const items = [
    {
      type: "dynamic_tool",
      runId: "run-1",
      status: "completed",
      toolName: "agent_native_app_call",
      input: { app: "social" },
    },
    {
      type: "dynamic_tool",
      runId: "run-1",
      status: "inProgress",
      toolName: "mcp.agent_native_app_open",
      input: { app: "calendar" },
    },
    {
      type: "dynamic_tool",
      runId: "run-1",
      status: "failed",
      toolName: "agent_native_app_call",
      input: { app: "dictation" },
    },
    {
      type: "dynamic_tool",
      runId: "run-1",
      status: "completed",
      toolName: "agent_native_app_call",
      input: { app: "social" },
    },
    {
      type: "dynamic_tool",
      runId: "run-2",
      status: "completed",
      toolName: "shell",
      input: { app: "chat" },
    },
  ];

  it("lists the apps the agent's app tools used in each run", () => {
    const used = appsUsedByRun(items);
    expect(used.get("run-1")).toEqual(["social", "calendar"]);
    expect(used.get("run-2")).toBeUndefined();
  });

  it("shows tags first and adds used apps without repeating one", () => {
    const chips = messageAppChipEntries(
      "[@Calendar](app:calendar) today",
      appsUsedByRun(items).get("run-1") ?? [],
      labs,
    );
    expect(chips.map((entry) => entry.appId)).toEqual(["calendar", "social"]);
  });
});

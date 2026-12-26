import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SidebarThreadLeadingIcon } from "../components/sidebar/SidebarThreadLeadingIcon";
import type { SidebarProviderEntry } from "../components/sidebar/SidebarThreadRow";
import type { SidebarThreadSummary } from "../types";
import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { shellAppKey, type ShellAppEntry } from "@agent-native/shell";
import {
  resolveOriginAppLabel,
  resolveThreadAppSelection,
  resolveThreadMetaLabel,
} from "./originAppLabel";

const entries = [
  { appId: "mail-2", workspaceId: "beta", displayName: "Mail", source: "crm-beta", origin: "" },
  {
    appId: "calendar-2",
    workspaceId: "beta",
    displayName: "Calendar",
    source: "crm-beta",
    origin: "",
  },
] as never;

it("labels a thread with the app it was started from", () => {
  expect(resolveOriginAppLabel(entries, "mail-2")?.displayName).toBe("Mail");
});

it("shows nothing for a plain chat", () => {
  expect(resolveOriginAppLabel(entries, null)).toBeNull();
  expect(resolveOriginAppLabel(entries, undefined)).toBeNull();
});

it("shows nothing when the app is not in this build's catalog", () => {
  expect(resolveOriginAppLabel(entries, "app-that-is-gone")).toBeNull();
});

it("resolves a review by its app id when catalog apps share an origin", () => {
  const mail = {
    workspaceId: "personal",
    workspaceName: "Personal",
    appId: "mail",
    displayName: "Mail",
    source: "workspace-app",
    capabilities: ["preview"],
    profileId: "mail-profile",
    url: "https://labs.example.com/mail-2",
  } satisfies ShellAppEntry;
  const tasks = {
    ...mail,
    appId: "tasks",
    displayName: "Team Tasks",
    url: "https://labs.example.com/tasks-2",
  };
  expect(resolveOriginAppLabel([mail, tasks], "tasks")).toBe(tasks);
  const connectedTasks = {
    ...tasks,
    workspaceId: "ws-connected",
    url: "https://team.example/tasks",
  };
  expect(resolveOriginAppLabel([tasks, connectedTasks], "ws-connected:tasks")).toBe(connectedTasks);
  expect(resolveOriginAppLabel([mail, tasks], "missing")).toBeNull();
});

describe("resolveThreadAppSelection", () => {
  const mail: ShellAppEntry = {
    workspaceId: "personal",
    workspaceName: "Personal",
    appId: "mail",
    displayName: "Mail",
    source: "workspace-app",
    capabilities: ["preview"],
    profileId: "mail-profile",
    url: "https://mail.example.com",
  };
  const calendar: ShellAppEntry = {
    ...mail,
    appId: "calendar",
    displayName: "Calendar",
    profileId: "calendar-profile",
    url: "https://calendar.example.com",
  };
  const otherMail: ShellAppEntry = { ...mail, workspaceId: "other" };
  const environmentId = EnvironmentId.make("local");
  const input = {
    currentApp: calendar,
    panelOpen: true,
    entries: [mail, calendar, otherMail],
    originApp: shellAppKey(mail),
    threadEnvironmentId: environmentId,
    paneEnvironmentId: environmentId,
  };

  it("follows the selected thread's catalog app, including its workspace", () => {
    expect(resolveThreadAppSelection(input)).toBe(mail);
    expect(resolveThreadAppSelection({ ...input, originApp: "mail" })).toBe(mail);
    expect(resolveThreadAppSelection({ ...input, originApp: shellAppKey(otherMail) })).toBe(
      otherMail,
    );
  });

  it("shows the app the thread last showed over the one it started from", () => {
    expect(resolveThreadAppSelection({ ...input, lastApp: shellAppKey(calendar) })).toBe(calendar);
    expect(
      resolveThreadAppSelection({ ...input, currentApp: mail, lastApp: shellAppKey(calendar) }),
    ).toBe(calendar);
    expect(resolveThreadAppSelection({ ...input, originApp: null, lastApp: "mail" })).toBe(mail);
    expect(resolveThreadAppSelection({ ...input, lastApp: "missing" })).toBe(mail);
  });

  it("restores a remembered app even when no app is currently selected", () => {
    expect(
      resolveThreadAppSelection({
        ...input,
        currentApp: null,
        panelOpen: false,
        lastApp: shellAppKey(calendar),
      }),
    ).toBe(calendar);
  });

  it("restores chat-only threads without keeping the currently selected app", () => {
    expect(resolveThreadAppSelection({ ...input, lastApp: null })).toBeNull();
  });

  it("keeps closed panes, plain threads, unknown apps and other environments unchanged", () => {
    expect(resolveThreadAppSelection({ ...input, currentApp: null })).toBeNull();
    expect(resolveThreadAppSelection({ ...input, panelOpen: false })).toBe(calendar);
    expect(resolveThreadAppSelection({ ...input, originApp: null })).toBe(calendar);
    expect(resolveThreadAppSelection({ ...input, originApp: "missing" })).toBe(calendar);
    expect(
      resolveThreadAppSelection({ ...input, paneEnvironmentId: EnvironmentId.make("remote") }),
    ).toBe(calendar);
    expect(resolveThreadAppSelection({ ...input, paneEnvironmentId: null })).toBe(calendar);
    expect(resolveThreadAppSelection({ ...input, currentApp: mail })).toBe(mail);
  });
});

describe("resolveThreadMetaLabel", () => {
  const scratchProjectTitle = "No project";

  it("names the app when the thread came from one", () => {
    expect(
      resolveThreadMetaLabel({
        originAppName: "Mail",
        projectDisplayName: scratchProjectTitle,
        scratchProjectTitle,
      }),
    ).toBe("Mail");
  });

  it("keeps a real project's name", () => {
    expect(
      resolveThreadMetaLabel({
        originAppName: null,
        projectDisplayName: "agent-native",
        scratchProjectTitle,
      }),
    ).toBe("agent-native");
  });

  it("shows nothing for a plain scratch chat instead of 'No project'", () => {
    expect(
      resolveThreadMetaLabel({
        originAppName: null,
        projectDisplayName: scratchProjectTitle,
        scratchProjectTitle,
      }),
    ).toBeNull();
  });
});

it("prefers the origin app icon and falls back to the current provider", () => {
  const thread = {
    originApp: "mail",
    runtime: null,
    modelSelection: { instanceId: "claude" },
    providerInstanceHistory: [],
  } as unknown as SidebarThreadSummary;
  const providerEntryByInstanceId = new Map<string, SidebarProviderEntry>([
    ["claude", { instanceId: "claude", driverKind: "claudeAgent", displayName: "Claude" }],
  ] as never);
  const render = (originApp: string | null) =>
    renderToStaticMarkup(
      createElement(SidebarThreadLeadingIcon, {
        thread: { ...thread, originApp },
        providerEntryByInstanceId,
      }),
    );
  expect(render("mail")).toContain('data-app-icon="mail"');
  expect(render(null)).not.toContain("data-app-icon");
  expect(render(null)).toContain("<svg");
  expect(render("missing")).toBe(render(null));
});

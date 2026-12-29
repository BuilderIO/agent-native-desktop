import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type AlwaysOnBot, type AlwaysOnUpsertBotInput } from "@t3tools/contracts/alwaysOn";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { AssistantsSettings } from "./AssistantsSettings";

const mocks = vi.hoisted(() => ({
  state: null as { bots: AlwaysOnBot[]; feed: []; unreadCount: number; timeZone: string } | null,
  enabled: true,
  upsertBot: vi.fn(),
  deleteBot: vi.fn(),
  openBot: vi.fn(),
  providersAtom: null as unknown,
  permAtom: null as unknown,
}));

vi.mock("../../state/alwaysOn", () => ({
  useAlwaysOn: () => ({
    environmentId: EnvironmentId.make("local"),
    enabled: mocks.enabled,
    state: mocks.state,
    error: null,
  }),
  useAlwaysOnCommands: () => ({
    upsertBot: mocks.upsertBot,
    deleteBot: mocks.deleteBot,
  }),
}));

vi.mock("../../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      upsertAlwaysOnBot: {
        ...actual.serverEnvironment.upsertAlwaysOnBot,
        permissionAtom: () => mocks.permAtom as never,
      },
      deleteAlwaysOnBot: {
        ...actual.serverEnvironment.deleteAlwaysOnBot,
        permissionAtom: () => mocks.permAtom as never,
      },
      ensureAlwaysOnBot: {
        ...actual.serverEnvironment.ensureAlwaysOnBot,
        permissionAtom: () => mocks.permAtom as never,
      },
      providersValueAtom: () => mocks.providersAtom as never,
    },
  };
});

vi.mock("./useOpenAlwaysOnBot", () => ({ useOpenAlwaysOnBot: () => mocks.openBot }));

const baseBots: AlwaysOnBot[] = [
  {
    id: "assistant",
    name: "Stevie",
    handle: "stevie",
    icon: "bot",
    color: "amber",
    avatarSeed: "stevie-raccoon-0",
    isDefault: true,
    allowTeammateMentions: true,
    instructions: "",
    proactive: true,
    wakes: [],
    threadId: ThreadId.make("thread-stevie"),
    projectId: null,
    modelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  } as unknown as AlwaysOnBot,
  {
    id: "bot-claude-code",
    name: "Claude Code",
    handle: "claude-code",
    icon: "bot",
    color: "amber",
    avatarSeed: "fox-headphones-1",
    externalProvider: "claude-code",
    isDefault: false,
    allowTeammateMentions: false,
    instructions: "",
    proactive: false,
    wakes: [],
    threadId: ThreadId.make("thread-cc"),
    projectId: null,
    modelSelection: null,
    createdAt: "2026-01-02T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  } as unknown as AlwaysOnBot,
  {
    id: "bot-chatgpt",
    name: "ChatGPT",
    handle: "chatgpt",
    icon: "bot",
    color: "green",
    avatarSeed: "owl-glasses-3",
    externalProvider: "chatgpt",
    isDefault: false,
    allowTeammateMentions: false,
    instructions: "",
    proactive: false,
    wakes: [],
    threadId: null,
    projectId: null,
    modelSelection: null,
    createdAt: "2026-01-03T00:00:00.000Z",
    updatedAt: "2026-01-03T00:00:00.000Z",
  } as unknown as AlwaysOnBot,
  {
    id: "bot-grok-sales",
    name: "Grok Sales",
    handle: "grok-sales",
    icon: "bot",
    color: "violet",
    avatarSeed: "cat-beret-5",
    externalProvider: "grok-bot",
    isDefault: false,
    allowTeammateMentions: false,
    instructions: "",
    proactive: false,
    wakes: [],
    threadId: null,
    projectId: null,
    modelSelection: null,
    createdAt: "2026-01-04T00:00:00.000Z",
    updatedAt: "2026-01-04T00:00:00.000Z",
  } as unknown as AlwaysOnBot,
];

function setup(bots: AlwaysOnBot[] = baseBots) {
  mocks.enabled = true;
  mocks.permAtom = Atom.make(true);
  mocks.providersAtom = Atom.make([
    { driver: "claudeAgent", status: "ready" },
    { driver: "codex", status: "ready" },
  ]);
  mocks.state = { bots, feed: [], unreadCount: 0, timeZone: "America/Los_Angeles" };
  mocks.upsertBot.mockReset();
  mocks.upsertBot.mockResolvedValue({ _tag: "Success" });
  mocks.deleteBot.mockReset();
  mocks.deleteBot.mockResolvedValue({ _tag: "Success" });
}

describe("AssistantsSettings", () => {
  it("hides only the disabled built-in assistant, including in the empty state", async () => {
    setup([baseBots[0]!]);
    mocks.enabled = false;
    await using screen = await render(<AssistantsSettings />, { router: "/settings/assistants" });
    await expect.element(screen.getByText("No assistants yet")).toBeVisible();
    mocks.state = { ...mocks.state!, bots: baseBots };
    await screen.rerender(<AssistantsSettings />);
    expect(screen.getByText("Stevie")).not.toBeInTheDocument();
    expect(screen.getByRole("article").all()).toHaveLength(3);
  });

  it("opens unified Add assistant sheet with detected harnesses and 1-click external connect", async () => {
    setup([baseBots[0]!]);
    await using screen = await render(<AssistantsSettings />, { router: "/settings/assistants" });

    await screen.getByRole("button", { name: "Add assistant" }).click();

    await expect.element(screen.getByText("New assistant")).toBeInTheDocument();
    await expect.element(screen.getByText("Claude Code")).toBeInTheDocument();
    await expect.element(screen.getByText("Codex")).toBeInTheDocument();
    await expect.element(screen.getByText("Claude / Duet")).toBeInTheDocument();
    await expect.element(screen.getByText("ChatGPT")).toBeInTheDocument();
    await expect.element(screen.getByText("Grok Bot")).toBeInTheDocument();
    await expect.element(screen.getByText("Muse")).toBeInTheDocument();
    expect(screen.getByText("Detected").elements()).toHaveLength(2);

    await screen.getByRole("button", { name: "Add", exact: true }).first().click();
    expect(mocks.upsertBot).toHaveBeenCalledTimes(1);
    const call = mocks.upsertBot.mock.calls[0]?.[0] as { input: AlwaysOnUpsertBotInput };
    expect(call.input).toMatchObject({
      name: "Claude Code",
      handle: "claude-code",
      externalProvider: "claude-code",
      allowTeammateMentions: false,
    });
  });

  it("keeps consumer external bots private-locked and shows MCP link and Continue action", async () => {
    setup(baseBots);
    await using screen = await render(<AssistantsSettings />, { router: "/settings/assistants" });

    await expect.element(screen.getByText("Stevie")).toBeInTheDocument();
    await expect.element(screen.getByText("ChatGPT", { exact: true })).toBeInTheDocument();
    await expect.element(screen.getByText("Grok Sales")).toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Continue in ChatGPT" }))
      .toBeInTheDocument();

    await screen.getByRole("button", { name: "ChatGPT options" }).click();
    await expect.element(screen.getByRole("button", { name: "Copy MCP link" })).toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
    expect(screen.getByRole("switch").query()).toBeNull();
  });
});

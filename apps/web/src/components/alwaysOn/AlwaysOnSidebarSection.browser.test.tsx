import { EnvironmentId, ThreadId, type AlwaysOnBot } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { AlwaysOnSidebarSection } from "./AlwaysOnSidebarSection";

const mocks = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  state: null as unknown,
  upsertBot: vi.fn(),
  openBot: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...actual, useParams: () => mocks.params };
});
vi.mock("../../state/alwaysOn", () => ({
  useAlwaysOn: () => ({
    environmentId: EnvironmentId.make("local"),
    enabled: true,
    state: mocks.state,
    error: null,
  }),
  useAlwaysOnCommands: () => ({
    feedAction: vi.fn(),
    upsertBot: mocks.upsertBot,
    deleteBot: vi.fn(),
  }),
  unreadCountForBot: () => 0,
}));
vi.mock("./useOpenAlwaysOnBot", () => ({ useOpenAlwaysOnBot: () => mocks.openBot }));

const defaultBot = {
  id: "default",
  name: "Agent",
  icon: "bot",
  isDefault: true,
  instructions: "",
  proactive: true,
  wakes: [],
  threadId: ThreadId.make("juno-thread"),
  projectId: null,
  modelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as AlwaysOnBot;
const secondaryBot = {
  ...defaultBot,
  id: "secondary",
  name: "Researcher",
  isDefault: false,
  threadId: ThreadId.make("research-thread"),
} as AlwaysOnBot;

function setup() {
  mocks.state = { bots: [defaultBot], feed: [], unreadCount: 0 };
}

describe("AlwaysOnSidebarSection", () => {
  it("shows Assistant with a neutral robot icon and omits Updates", async () => {
    setup();
    mocks.params = {};
    await using screen = await render(<AlwaysOnSidebarSection />, { router: "/assistant" });

    expect(screen.getByRole("button", { name: "Assistant" })).toBeInTheDocument();
    expect(screen.container.querySelector("svg.text-warning")).toBeNull();
    expect(screen.container.querySelector("svg[aria-hidden='true']")).toBeInTheDocument();
    const buttonNames = [...screen.container.querySelectorAll("button")].map((button) =>
      button.textContent?.trim(),
    );
    expect(buttonNames).not.toContain("Updates");
    expect(buttonNames).not.toContain("New assistant");
    expect(buttonNames).not.toContain("Memory & skills");
  });

  it("keeps assistant creation and memory controls out of the sidebar", async () => {
    setup();
    mocks.state = { bots: [defaultBot, secondaryBot], feed: [], unreadCount: 0 };
    mocks.params = { environmentId: "local", threadId: "research-thread" };
    await using otherBotScreen = await render(<AlwaysOnSidebarSection />, {
      router: "/threads/local/research-thread",
    });
    const otherBotActions = [...otherBotScreen.container.querySelectorAll("button")].map((button) =>
      button.textContent?.trim(),
    );
    expect(otherBotActions).not.toContain("New assistant");
    expect(otherBotActions).not.toContain("Memory & skills");

    mocks.params = { environmentId: "local", threadId: "juno-thread" };
    await using screen = await render(<AlwaysOnSidebarSection />, {
      router: "/threads/local/juno-thread",
    });

    const assistantActions = [...screen.container.querySelectorAll("button")].map((button) =>
      button.textContent?.trim(),
    );
    expect(assistantActions).not.toContain("New assistant");
    expect(assistantActions).not.toContain("Memory & skills");
    expect(screen.getByRole("button", { name: "Main assistant" })).toBeInTheDocument();
  });

  it("keeps the existing edit action available for renaming an assistant", async () => {
    setup();
    mocks.state = { bots: [defaultBot, secondaryBot], feed: [], unreadCount: 0 };
    mocks.params = { environmentId: "local", threadId: "juno-thread" };
    await using screen = await render(<AlwaysOnSidebarSection />, {
      router: "/threads/local/juno-thread",
    });

    await screen.getByRole("button", { name: "Researcher options" }).click();
    await screen.getByRole("menuitem", { name: "Edit" }).click();
    const name = screen.getByRole("textbox", { name: "Assistant name" });
    await name.fill("Quinn");
    expect(name).toHaveValue("Quinn");
  });
});

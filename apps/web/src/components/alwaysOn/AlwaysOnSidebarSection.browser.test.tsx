import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type AlwaysOnBot } from "@t3tools/contracts/alwaysOn";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { registerMenuAction } from "../../shortcuts/dispatcher";
import Sidebar from "../Sidebar";
import { SidebarProvider } from "../ui/sidebar";

import { render } from "../../../test/render";
import { AlwaysOnSidebarSection } from "./AlwaysOnSidebarSection";

const mocks = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  state: null as unknown,
  openBot: vi.fn(),
  upsertBot: vi.fn(),
  enabled: true,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...actual, useParams: () => mocks.params };
});
vi.mock("../../state/alwaysOn", () => ({
  useAlwaysOn: () => ({
    environmentId: EnvironmentId.make("local"),
    enabled: mocks.enabled,
    state: mocks.state,
    error: null,
  }),
  useAlwaysOnCommands: () => ({
    feedAction: vi.fn(),
    upsertBot: mocks.upsertBot,
  }),
  unreadCountForBot: () => 0,
}));
vi.mock("../../branding", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../branding")>()),
  IS_AGENT_NATIVE: true,
}));
vi.mock("../../state/server", async (original) => {
  const real = await original<typeof import("../../state/server")>();
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    ...real,
    serverEnvironment: {
      ...real.serverEnvironment,
      upsertAlwaysOnBot: {
        ...real.serverEnvironment.upsertAlwaysOnBot,
        permissionAtom: () => allowed,
      },
    },
  };
});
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
  mocks.enabled = true;
  mocks.state = { bots: [defaultBot], feed: [], unreadCount: 0 };
}

describe("AlwaysOnSidebarSection", () => {
  it("shows Assistant in its own section and omits Updates", async () => {
    setup();
    mocks.params = {};
    await using screen = await render(<AlwaysOnSidebarSection />, { router: "/assistant" });

    expect(screen.getByRole("heading", { name: "Assistants" })).toBeInTheDocument();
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

  it("keeps quick compose above Recent and splits creation actions once an assistant exists", async () => {
    mocks.params = {};
    await page.viewport(414, 736);
    mocks.state = { bots: [], feed: [], unreadCount: 0 };
    mocks.enabled = false;
    mocks.upsertBot
      .mockReset()
      .mockResolvedValue({ _tag: "Success", value: { bot: secondaryBot } });
    mocks.openBot.mockClear();
    const openChat = vi.fn();
    using stack = new DisposableStack();
    stack.defer(registerMenuAction("chat.new", openChat));

    const shell = () => (
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    );
    await using screen = await render(shell());
    const chatsHeader = screen
      .getByRole("button", { name: "Recent", exact: true })
      .element()
      .closest('[data-slot="sidebar-section-header"]');
    await screen.getByRole("button", { name: "New chat", exact: true }).click();
    expect(openChat).toHaveBeenCalledOnce();
    expect(screen.getByRole("heading", { name: "Assistants" })).not.toBeInTheDocument();

    const createMenu = screen.getByRole("button", { name: "Create", exact: true });
    expect(chatsHeader).toContainElement(createMenu.element());
    await createMenu.click();
    await page.getByRole("menuitem", { name: "New chat" }).click();
    expect(openChat).toHaveBeenCalledTimes(2);
    await createMenu.click();
    await page.getByRole("menuitem", { name: "New assistant" }).click();
    const dialog = page.getByRole("dialog", { name: "New assistant" });

    expect(mocks.upsertBot).not.toHaveBeenCalled();
    await expect.element(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(mocks.upsertBot).not.toHaveBeenCalled();

    await screen.unmount();
    await page.viewport(1180, 800);
    mocks.state = { bots: [defaultBot, secondaryBot], feed: [], unreadCount: 0 };
    await using withAssistant = await render(shell());
    const assistants = withAssistant.getByRole("region", { name: "Assistants" });
    expect(assistants).toBeVisible();
    expect(assistants.getByText("Researcher")).toBeVisible();
    expect(assistants.getByText("Main assistant")).not.toBeInTheDocument();
    expect(
      withAssistant.getByRole("button", { name: "Create", exact: true }),
    ).not.toBeInTheDocument();
    const populatedChatsHeader = withAssistant
      .getByRole("button", { name: "Recent", exact: true })
      .element()
      .closest('[data-slot="sidebar-section-header"]');
    const chatPlus = withAssistant
      .getByRole("button", { name: "New chat", exact: true })
      .all()
      .find((button) => populatedChatsHeader?.contains(button.element()));
    expect(chatPlus).toBeDefined();
    await chatPlus?.click();
    await assistants.getByRole("button", { name: "New assistant" }).click();
    expect(openChat).toHaveBeenCalledTimes(3);
    await expect.element(dialog).toBeVisible();
    expect(mocks.upsertBot).not.toHaveBeenCalled();
    await dialog.getByRole("textbox", { name: "Assistant name" }).fill("Alex");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(mocks.upsertBot).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: expect.objectContaining({
        name: "Alex",
        proactive: false,
        allowTeammateMentions: false,
        wakes: [],
      }),
    });
    expect(mocks.openBot).not.toHaveBeenCalled();
  });

  it("opens the selected assistant editor from its row", async () => {
    setup();
    mocks.state = { bots: [defaultBot, secondaryBot], feed: [], unreadCount: 0 };
    mocks.params = { environmentId: "local", threadId: "juno-thread" };
    await using screen = await render(<AlwaysOnSidebarSection />, {
      router: "/threads/local/juno-thread",
    });

    await screen.getByRole("button", { name: "Researcher options" }).click();
    await screen.getByRole("menuitem", { name: "Edit assistant" }).click();
    await expect.element(screen.getByRole("dialog", { name: "Edit Researcher" })).toBeVisible();
  });
});

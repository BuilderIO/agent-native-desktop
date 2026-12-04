import { EnvironmentId, ThreadId, type AlwaysOnBot } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { AssistantCreateButton } from "./AssistantCreateButton";

const mocks = vi.hoisted(() => ({
  upsertBot: vi.fn(),
  openBot: vi.fn(),
}));

vi.mock("../../state/alwaysOn", () => ({
  useAlwaysOn: () => ({
    environmentId: EnvironmentId.make("local"),
    enabled: true,
    state: { bots: [defaultBot] },
  }),
  useAlwaysOnCommands: () => ({ upsertBot: mocks.upsertBot }),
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
  threadId: ThreadId.make("agent-thread"),
  projectId: null,
  modelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as AlwaysOnBot;
const newBot = { ...defaultBot, id: "new", name: "Nova", isDefault: false } as AlwaysOnBot;

describe("AssistantCreateButton", () => {
  it("creates a uniquely named assistant and opens its chat in one click", async () => {
    mocks.upsertBot.mockResolvedValue({ _tag: "Success", value: { bot: newBot } });
    await using screen = await render(<AssistantCreateButton visible />);

    await screen.getByRole("button", { name: "New assistant" }).click();

    expect(mocks.upsertBot).toHaveBeenCalledTimes(1);
    const input = mocks.upsertBot.mock.calls[0]?.[0].input;
    expect(input.name).toMatch(
      /^(Nova|Atlas|Sage|Milo|Cleo|Juno|Wren|Sora|River|Lumi|Koda|Theo|Iris|Quinn|Aria|Felix)$/,
    );
    expect(input.name).not.toBe(defaultBot.name);
    expect(mocks.openBot).toHaveBeenCalledWith(newBot);
  });

  it("does not render outside Assistant", async () => {
    await using screen = await render(<AssistantCreateButton visible={false} />);
    expect(screen.container.querySelector('button[aria-label="New assistant"]')).toBeNull();
  });
});

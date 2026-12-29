import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { AlwaysOnBot } from "@t3tools/contracts/alwaysOn";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useOpenAlwaysOnBot } from "./useOpenAlwaysOnBot";
import { Button } from "../ui/button";

const mocks = vi.hoisted(() => ({
  ensureBot: vi.fn(),
  setMode: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("../../state/alwaysOn", () => ({
  useAlwaysOnCommands: () => ({ ensureBot: mocks.ensureBot }),
}));
vi.mock("../../state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => mocks.setMode,
}));
vi.mock("./showAlwaysOnChat", () => ({ showAlwaysOnChat: mocks.navigate }));

const newBot = Schema.decodeSync(AlwaysOnBot)({
  id: "new",
  name: "Nova",
  icon: "bot",
  isDefault: false,
  instructions: "",
  proactive: false,
  wakes: [],
  threadId: ThreadId.make("agent-thread"),
  projectId: null,
  modelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const environmentId = EnvironmentId.make("local");

function OpenAssistant({ bot }: { bot: AlwaysOnBot }) {
  const open = useOpenAlwaysOnBot(environmentId);
  return <Button onClick={() => void open(bot)}>Open</Button>;
}

describe("opening a local assistant", () => {
  it("requires approval on first open and preserves the mode of existing chats", async () => {
    mocks.navigate.mockClear();
    mocks.setMode.mockReset();
    mocks.ensureBot.mockResolvedValue({ _tag: "Success", value: { bot: newBot } });
    mocks.setMode.mockResolvedValue({ _tag: "Success" });
    await using screen = await render(<OpenAssistant bot={{ ...newBot, threadId: null }} />);
    await screen.getByRole("button", { name: "Open" }).click();
    expect(mocks.setMode).toHaveBeenCalledWith({
      environmentId,
      input: expect.objectContaining({
        threadId: newBot.threadId,
        runtimeMode: "approval-required",
      }),
    });
    expect(mocks.setMode).toHaveBeenCalledBefore(mocks.navigate);
    await screen.rerender(<OpenAssistant bot={newBot} />);
    await screen.getByRole("button", { name: "Open" }).click();
    expect(mocks.setMode).toHaveBeenCalledOnce();
    expect(mocks.navigate).toHaveBeenCalledTimes(2);
    mocks.setMode.mockResolvedValueOnce({ _tag: "Failure" });
    await screen.rerender(<OpenAssistant bot={{ ...newBot, threadId: null }} />);
    await screen.getByRole("button", { name: "Open" }).click();
    expect(mocks.navigate).toHaveBeenCalledTimes(2);
  });
});

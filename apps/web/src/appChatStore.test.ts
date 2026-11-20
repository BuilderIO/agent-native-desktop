import { expect, it, vi } from "vite-plus/test";
import { messageAppFromTurn } from "./appChatStore";

vi.mock("./state/entities", () => ({ readThreadShell: vi.fn() }));
vi.mock("./composerDraftStore", () => ({ useComposerDraftStore: { getState: vi.fn() } }));

it("uses the app opened or acted on by this message's turn, never an earlier turn", () => {
  const runs = [
    { id: "social-turn", userMessageId: "tweet" },
    { id: "calendar-turn", userMessageId: "today-at-8pm" },
    { id: "next-turn", userMessageId: "next" },
  ];
  const tool = (
    runId: string,
    app: string,
    toolName = "mcp__t3-code__agent_native_app_open",
    status = "completed",
  ) => ({
    type: "dynamic_tool",
    runId,
    toolName,
    status,
    input: { app },
  });
  const projection = {
    runs,
    turnItems: [tool("social-turn", "social"), tool("calendar-turn", "calendar")],
  };
  expect(messageAppFromTurn(projection, "today-at-8pm")).toBe("calendar");
  expect(messageAppFromTurn(projection, "tweet")).toBe("social");
  expect(messageAppFromTurn(projection, "next")).toBeNull();
  expect(
    messageAppFromTurn(
      { runs, turnItems: [tool("calendar-turn", "calendar", "agent_native_app_call")] },
      "today-at-8pm",
    ),
  ).toBe("calendar");
  expect(
    messageAppFromTurn(
      { runs, turnItems: [tool("calendar-turn", "social", "agent_native_app_open", "failed")] },
      "today-at-8pm",
    ),
  ).toBeNull();
  expect(
    messageAppFromTurn(
      { runs, turnItems: [tool("calendar-turn", "social", "mcp__other__tool")] },
      "today-at-8pm",
    ),
  ).toBeNull();
});

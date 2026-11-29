import { expect, it, vi } from "vite-plus/test";

import { landOnServers, setChatBackend, useChatBackend } from "./chatBackend";

vi.mock("react-native", () => ({ Platform: { OS: "ios", isPad: false } }));
vi.mock("react", () => ({
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => string) => snapshot(),
}));
vi.mock("./session", () => ({ newThreadId: () => "hosted-chat" }));

it("keeps iPhone Home on hosted chat when launch or a backend switch requests the server shell", () => {
  landOnServers();
  expect(useChatBackend()).toBe("agent-native");
  setChatBackend("servers");
  expect(useChatBackend()).toBe("agent-native");
});

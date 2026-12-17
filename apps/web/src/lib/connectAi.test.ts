import { expect, it, vi } from "vite-plus/test";
import { closeConnectAi, completeConnectAi, readConnectAi, requestConnectAi } from "./connectAi";

it("a cancelled or repeated completion cannot consume a later connection request", () => {
  const cancelled = vi.fn();
  const resume = vi.fn();
  try {
    requestConnectAi({ onConnected: cancelled });
    const first = readConnectAi();
    closeConnectAi();
    requestConnectAi({ onConnected: resume });
    const second = readConnectAi();
    completeConnectAi("claude", null, first);
    expect(cancelled).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
    expect(readConnectAi()).toBe(second);

    completeConnectAi("chatgpt", null, second);
    completeConnectAi("chatgpt", null, second);
    expect(resume).toHaveBeenCalledExactlyOnceWith("chatgpt", null);
    expect(readConnectAi()).toBeNull();
  } finally {
    closeConnectAi();
  }
});

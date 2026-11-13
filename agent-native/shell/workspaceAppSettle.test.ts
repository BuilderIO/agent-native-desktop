import { expect, it, vi } from "vite-plus/test";
import { trackWorkspaceAppRequests, waitForWorkspaceAppScreen } from "./workspaceAppSettle";

it("does not return a cached screen while the pane is fetching fresh data", async () => {
  vi.useFakeTimers();
  const requests = { pending: 0 };
  const guestWindow = Object.assign(new EventTarget(), { __agentNativePaneRequests: requests });
  vi.stubGlobal("window", guestWindow);
  vi.stubGlobal("document", { documentElement: {} });
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  try {
    let finished = false;
    let content = "Cached five tasks".repeat(5);
    const pending = waitForWorkspaceAppScreen(() => ({
      url: "https://example.invalid/tasks/my-issues",
      title: "My issues",
      screen: content,
      contentKey: content,
      busy: false,
      signIn: false,
      conversationUnavailable: false,
    })).then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(40);
    requests.pending = 1;
    guestWindow.dispatchEvent(new Event("agent-native:pane-request-state"));
    await vi.advanceTimersByTimeAsync(80);
    expect(finished).toBe(false);
    content = "Six tasks including the newly assigned task".repeat(3);
    requests.pending = 0;
    guestWindow.dispatchEvent(new Event("agent-native:pane-request-state"));
    await vi.advanceTimersByTimeAsync(80);
    await pending;
    expect(finished).toBe(true);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("releases pending pane reads when a request fails", async () => {
  let reject!: (reason: Error) => void;
  const response = new Promise<Response>((_resolve, fail) => {
    reject = fail;
  });
  const guestWindow = Object.assign(new EventTarget(), {
    fetch: vi.fn((_input: RequestInfo | URL) => response),
    __agentNativePaneRequests: undefined as { pending: number } | undefined,
  });
  vi.stubGlobal("window", guestWindow);
  vi.stubGlobal("location", { href: "https://example.invalid/tasks/my-issues" });
  try {
    trackWorkspaceAppRequests("https://example.invalid/tasks");
    const read = guestWindow.fetch("https://example.invalid/tasks/api/issues");
    expect(guestWindow.__agentNativePaneRequests?.pending).toBe(1);
    const failure = expect(read).rejects.toThrow("offline");
    reject(new Error("offline"));
    await failure;
    expect(guestWindow.__agentNativePaneRequests?.pending).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

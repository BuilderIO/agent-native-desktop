import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { AppGet } from "./AppGet";
import { editors, acquireById, useLibrary, clearError } from "./library";

const { source, createThread, sendTurn, openModChat } = vi.hoisted(() => ({
  source: vi.fn(),
  createThread: vi.fn(),
  sendTurn: vi.fn(),
  openModChat: vi.fn(),
}));
vi.mock("./sourceClient", () => ({
  source,
  hasT3: true,
  hasSource: true,
  subscribeToT3Update: vi.fn(),
}));
vi.mock("./modJobGateway", () => ({ modJobGateway: { createThread, sendTurn } }));
vi.mock("./modAppChat", () => ({ openModChat }));

function View({ id }: { id: string }) {
  const { busy, error } = useLibrary();
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <AppGet
          app={editors.find((a) => a.id === id)!}
          actionLabel="Get"
          installed={false}
          busyAppId={busy}
        />
        <output>{error}</output>
      </TooltipProvider>
    </GTProvider>
  );
}

it.each([
  ["opendaw", "openDAW"],
  ["excalidraw", "Excalidraw"],
])(
  "requests one install turn for %s before a local build or after a failed stock check",
  async (id, name) => {
    vi.clearAllMocks();
    const thread = { environmentId: "env", threadId: "chat" };
    createThread.mockResolvedValue(thread);
    source.mockImplementation(async ({ action }) => {
      if (action === "editorStock") throw new Error("fetch failed at /Users/private");
      return { setupIssue: "failed", setupError: "Rust nightly missing in /Users/private" };
    });
    await using screen = await render(<View id={id} />);
    await screen.getByRole("button", { name: "Get " + name }).click();
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    expect(createThread).toHaveBeenCalledExactlyOnceWith("Install " + name, null);
    expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, thread);
    expect(openModChat.mock.invocationCallOrder[0]).toBeLessThan(
      sendTurn.mock.invocationCallOrder[0]!,
    );
    expect(JSON.stringify(sendTurn.mock.calls)).toContain("agent_native_app_get with app " + id);
    expect(JSON.stringify(sendTurn.mock.calls)).not.toContain("/Users/");
    expect(source.mock.calls.map(([r]) => r.action)).toEqual(
      id === "opendaw" ? [] : ["editorStock"],
    );
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "Get " + name }).query()).toBeTruthy(),
    );
    expect(await acquireById(id, "get")).toMatchObject({ status: "failed" });
    expect(sendTurn).toHaveBeenCalledOnce();
    expect(screen.container.querySelector("output")!.textContent).toBe("");
  },
);

it("keeps diagnostics out of the Store if a provider cannot start", async () => {
  vi.clearAllMocks();
  createThread.mockResolvedValue(null);
  source.mockResolvedValue({ setupIssue: "failed", setupError: "rustup at /Users/private" });
  await using screen = await render(<View id="opendaw" />);
  try {
    await screen.getByRole("button", { name: "Get openDAW" }).click();
    await expect.element(screen.getByText("Could not install openDAW. Try again.")).toBeVisible();
    expect(screen.container.textContent).not.toMatch(/rustup|private/);
    expect(sendTurn).not.toHaveBeenCalled();
    expect(createThread).toHaveBeenCalledOnce();
  } finally {
    clearError();
  }
});

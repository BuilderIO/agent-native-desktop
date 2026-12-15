import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { createMemoryStorage } from "~/lib/storage";
import { render, stubGlobal } from "../../../test/render";
import { modJobGateway } from "./modJobGateway";

const { navigate, createThread, sendTurn } = vi.hoisted(() => ({
  navigate: vi.fn(),
  createThread: vi.fn(),
  sendTurn: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ navigate }),
}));
vi.mock("./modJobGateway", () => ({ modJobGateway: { createThread, sendTurn } }));
it("opens a completed job after the first silent attempt had no model", async () => {
  // The activity store reads its persisted history at module initialization.
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const [{ ModActivity }, { modJobStore }, { attachModJobChat }] = await Promise.all([
    import("./ModActivity"),
    import("./modJobs"),
    import("./modJobChat"),
  ]);
  const item = {
    id: "excalidraw:code",
    appId: "excalidraw",
    name: "Code window",
    installed: false,
    phase: "idle" as const,
  };
  const job = modJobStore.begin([item.id], [item])!;
  createThread.mockResolvedValueOnce(null);
  await attachModJobChat(modJobStore, job.id, modJobGateway);
  modJobStore.observe({ busy: false, items: [{ ...item, installed: true }] });
  expect(modJobStore.get(job.id)?.chat).toBe("unavailable");
  const other = modJobStore.beginT3Update();
  modJobStore.finishT3Update("succeeded");
  const dest = { environmentId: "synthetic", threadId: "new" };
  createThread.mockResolvedValueOnce(dest);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModActivity />
    </GTProvider>,
  );
  const row = screen.getByText("Installed Code window").element().parentElement!;
  const open = page.elementLocator(row).getByRole("button", { name: "Open chat" });
  await open.click();
  expect(createThread).toHaveBeenCalledTimes(2);
  await vi.waitFor(() =>
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ params: dest })),
  );
  await open.click();
  expect(createThread).toHaveBeenCalledTimes(2);
  expect(modJobStore.get(other.id)?.chat).toBe("pending");
  expect(sendTurn).not.toHaveBeenCalled();
  expect(modJobStore.get(job.id)).toMatchObject({
    status: "succeeded",
    chat: "ready",
    thread: dest,
    asked: false,
  });
});

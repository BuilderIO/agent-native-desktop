import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ModActivity } from "./ModActivity";
import { modJobStore } from "./modJobs";
import { attachModJobChat } from "./modJobChat";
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
  const dest = { environmentId: "synthetic", threadId: "new" };
  createThread.mockResolvedValueOnce(dest);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModActivity />
    </GTProvider>,
  );
  const open = screen.getByRole("button", { name: "Open chat" });
  await open.click();
  expect(createThread).toHaveBeenCalledTimes(2);
  await vi.waitFor(() =>
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ params: dest })),
  );
  await open.click();
  expect(createThread).toHaveBeenCalledTimes(2);
  expect(sendTurn).not.toHaveBeenCalled();
  expect(modJobStore.get(job.id)).toMatchObject({
    status: "succeeded",
    chat: "ready",
    thread: dest,
    asked: false,
  });
});

import "~/index.css";
import { projectUserMessageForProvider } from "@t3tools/shared/composerContextReferences";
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
  createThread.mockClear();
  sendTurn.mockClear();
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

it("offers help for a failed Get while another builds and follows Retry in the original chat", async () => {
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  sendTurn.mockClear();
  const [{ ModChatStatus }, { modJobStore }, { attachModJobChat }] = await Promise.all([
    import("./ModActivity"),
    import("./modJobs"),
    import("./modJobChat"),
  ]);
  const inbox = {
    id: "t3:inbox",
    appId: "t3",
    name: "Inbox",
    installed: false,
    phase: "idle" as const,
  };
  const tools = {
    id: "figcraft:tools",
    appId: "figcraft",
    name: "Tools",
    installed: false,
    phase: "building" as const,
  };
  const first = modJobStore.begin([inbox.id], [inbox, tools])!;
  const second = modJobStore.begin([tools.id], [inbox, tools])!;
  const thread = { environmentId: "synthetic", threadId: "inbox" };
  createThread.mockResolvedValueOnce(thread);
  await attachModJobChat(modJobStore, first.id, modJobGateway);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModChatStatus {...thread} />
    </GTProvider>,
  );
  const help = screen.getByRole("button", { name: "Ask agent for help" });
  expect(help.query()).toBeNull();
  modJobStore.observe({
    busy: true,
    items: [
      {
        ...inbox,
        phase: "failed",
        error: "Your draft changed during installation. diff --git a/private b/private",
      },
      tools,
    ],
  });
  await expect.element(help).toBeVisible();
  expect(modJobStore.get(second.id)?.status).toBe("running");
  expect(sendTurn).not.toHaveBeenCalled();
  await help.click();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  const [destination, text, context] = vi.mocked(modJobGateway.sendTurn).mock.calls[0]!;
  expect(destination).toEqual(thread);
  expect(text).toContain("Mods · Inbox");
  expect(text).not.toContain(first.id);
  expect(text).not.toMatch(/diff --git|private|Tools|instructions/);
  const projected = projectUserMessageForProvider({ text, context });
  expect(projected).toContain(first.id);
  expect(projected).toContain(inbox.id);
  expect(projected).toContain("Your draft changed while the mod was installing.");
  expect(projected).not.toContain(second.id);
  expect(projected).not.toMatch(/diff --git|private|Tools/);
  expect(modJobStore.resume([inbox.id])?.id).toBe(first.id);
  await expect.element(screen.getByText("Installing Inbox")).toBeVisible();
  modJobStore.observe({ busy: true, items: [{ ...inbox, installed: true }, tools] });
  await expect.element(screen.getByText("Installed Inbox")).toBeVisible();
  expect(modJobStore.get(first.id)).toMatchObject({ status: "succeeded", thread });
  expect(modJobStore.get(second.id)?.status).toBe("running");
  expect(sendTurn).toHaveBeenCalledOnce();
  modJobStore.observe({ busy: false, items: [{ ...tools, phase: "installed", installed: true }] });
  expect(modJobStore.get(second.id)?.status).toBe("succeeded");
});

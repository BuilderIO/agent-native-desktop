import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { GTProvider } from "gt-react";
import { useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import { act, render } from "../../../test/render";
import { setEditor } from "./library";
import { ModChatStatus } from "./ModActivity";
import { enqueueGet, getQueueSnapshot, getRow, subscribeToGets } from "./reviewedGetQueue";
import { SidebarModCard, sidebarListing } from "./SidebarModCard";
import { startSourceAgent } from "./sourceAgent";
import type { useAdaptationHost } from "./useAdaptationHost";
import { useReviewedMods, type ReviewedMod } from "./useReviewedMods";

vi.mock("./sourceAgent", async (original) => ({
  ...(await original<typeof import("./sourceAgent")>()),
  preferredAppChoice: () => ({ selection: { instanceId: "codex", model: "test" } }),
  startSourceAgent: vi.fn(),
}));

const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("repair") };
const item: ReviewedMod = {
  id: "excalidraw:cancel-repair",
  appId: "excalidraw",
  name: "Fixed Dark Mode",
  description: "",
  phase: "idle",
  installed: false,
  canUndo: false,
  canAdapt: true,
};

function Repair() {
  const row = getRow(item, useSyncExternalStore(subscribeToGets, getQueueSnapshot));
  const mods = useReviewedMods(false);
  return (
    <>
      <SidebarModCard listing={sidebarListing(row)} mods={mods} onSelect={vi.fn()} />
      <ModChatStatus {...thread} />
    </>
  );
}

it("keeps Stopping in the sidebar and chat until the interrupted repair run ends", async () => {
  const held = Promise.withResolvers<void>();
  const interrupt = vi.fn(() => held.promise);
  const host = {
    interrupt,
    platform: "darwin",
    local: { ready: true },
    localId: thread.environmentId,
    config: {},
    source: async () => ({ workspace: "/tmp/repair-copy", prompt: "Apply the selected change." }),
  } as unknown as ReturnType<typeof useAdaptationHost>;
  const run = { userMessageId: "", id: "writer", status: "running" };
  const detail = Atom.make({ projection: { runs: [run] } });
  using _projection = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(detail as never);
  vi.mocked(startSourceAgent).mockImplementationOnce(
    async (_host, _os, _choice, _dir, _text, _title, start, prepared) => {
      run.userMessageId = prepared!.messageId;
      start(thread, "auto");
      return thread;
    },
  );
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <Repair />
    </GTProvider>,
  );
  setEditor(item.appId);
  const work = enqueueGet({
    appId: item.appId,
    item,
    host,
    background: true,
    router: screen.router!,
    catalog: [item],
    install: vi.fn(),
    latest: () => item,
    refresh: async () => {},
  });
  try {
    const progress = screen.getByRole("progressbar");
    await expect
      .element(progress)
      .toHaveAttribute("aria-label", "Resolving conflict with agent Fixed Dark Mode");
    await screen.getByRole("button", { name: "Cancel Fixed Dark Mode" }).click();
    expect(interrupt).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { threadId: "repair", runId: "writer" },
    });
    expect(progress.element().getAttribute("aria-label")).toBe("Stopping… Fixed Dark Mode");
    expect(screen.getByText("Stopping…").query()).not.toBeNull();
    held.resolve();
    await held.promise;
    expect(screen.getByRole("button", { name: /Retry|Cancel/ }).query()).toBeNull();
    expect(progress.element().getAttribute("aria-label")).toBe("Stopping… Fixed Dark Mode");
  } finally {
    held.resolve();
    await act(async () => {
      appAtomRegistry.set(detail, { projection: { runs: [{ ...run, status: "interrupted" }] } });
      await work;
    });
    setEditor(null);
  }
  await expect.element(screen.getByRole("button", { name: "Retry Fixed Dark Mode" })).toBeVisible();
  expect(screen.getByText("Stopping…").query()).toBeNull();
});

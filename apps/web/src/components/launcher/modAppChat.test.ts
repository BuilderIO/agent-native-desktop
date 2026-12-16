import type { AnyRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { activeEditorChat, setEditor } from "./library";
import { showEditorMention } from "./modAppChat";

const ref = { environmentId: "local", threadId: "mention-thread" } as ScopedThreadRef;
afterEach(() => setEditor(null));

it("opens the chat beside the canvas and routes to the mention thread", async () => {
  setEditor("figcraft");
  expect(activeEditorChat()).toBeNull();
  const navigate = vi.fn(async () => {});
  await showEditorMention({ navigate } as unknown as AnyRouter, ref);
  expect(activeEditorChat()).toBe("figcraft");
  expect(navigate).toHaveBeenCalledExactlyOnceWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "local", threadId: "mention-thread" },
  });
});

it("does nothing once the canvas is gone", async () => {
  const navigate = vi.fn(async () => {});
  await showEditorMention({ navigate } as unknown as AnyRouter, ref);
  expect(navigate).not.toHaveBeenCalled();
});

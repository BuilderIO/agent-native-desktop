import { expect, it, vi } from "vite-plus/test";
import { reloadEditionFrames } from "./EditionFrames.ts";

const frame = (url: string) => ({ url, reload: vi.fn(() => true) });

it("reloads only the frames showing that editor, at their current address", () => {
  const board = frame("t3code://excalidraw.artcraft.invalid/#room=abc");
  const other = frame("t3code://posthog.artcraft.invalid/project/1/dashboard/2");
  const host = frame("t3code://app/chat");
  const closed = frame("t3code://excalidraw.artcraft.invalid/");
  const reloaded = reloadEditionFrames(
    [
      { isDestroyed: () => false, mainFrame: { framesInSubtree: [host, board, other] } },
      { isDestroyed: () => true, mainFrame: { framesInSubtree: [closed] } },
    ],
    "excalidraw",
  );
  expect(reloaded).toBe(true);
  expect(board.reload).toHaveBeenCalledOnce();
  expect(other.reload).not.toHaveBeenCalled();
  expect(host.reload).not.toHaveBeenCalled();
  expect(closed.reload).not.toHaveBeenCalled();
});

it("reports a frame that refused to reload", () => {
  const board = { url: "t3code://excalidraw.artcraft.invalid/", reload: vi.fn(() => false) };
  expect(
    reloadEditionFrames(
      [{ isDestroyed: () => false, mainFrame: { framesInSubtree: [board] } }],
      "excalidraw",
    ),
  ).toBe(false);
});

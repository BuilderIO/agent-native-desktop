import { expect, it, vi } from "vite-plus/test";
import { editionScope, reloadEditionFrames } from "./EditionFrames.ts";

let tokens = 0;
const frame = (url: string) => ({ url, frameToken: `t${++tokens}`, reload: vi.fn(() => true) });
const window = (id: number, ...framesInSubtree: ReturnType<typeof frame>[]) => ({
  id,
  isDestroyed: () => false,
  mainFrame: { framesInSubtree },
});

it("reloads only the frames showing that editor, at their current address", () => {
  const board = frame("t3code://excalidraw.artcraft.invalid/#room=abc");
  const other = frame("t3code://posthog.artcraft.invalid/project/1/dashboard/2");
  const host = frame("t3code://app/chat");
  const closed = frame("t3code://excalidraw.artcraft.invalid/");
  const reloaded = reloadEditionFrames(
    [window(1, host, board, other), { ...window(2, closed), isDestroyed: () => true }],
    "excalidraw",
  );
  expect(reloaded).toBe(true);
  expect(board.reload).toHaveBeenCalledOnce();
  expect(other.reload).not.toHaveBeenCalled();
  expect(host.reload).not.toHaveBeenCalled();
  expect(closed.reload).not.toHaveBeenCalled();
});

it("reports a frame that refused to reload", () => {
  const board = { ...frame("t3code://excalidraw.artcraft.invalid/"), reload: vi.fn(() => false) };
  expect(reloadEditionFrames([window(1, board)], "excalidraw")).toBe(false);
});

it("counts every frame a switch reloads, in every window and copy", () => {
  const photo = frame("t3code://photocraft.artcraft.invalid/");
  const copy = frame("t3code://photocraft.artcraft.invalid/?photoCopy");
  const fig = frame("t3code://figcraft.artcraft.invalid/file/1");
  const otherPhoto = frame("t3code://photocraft.artcraft.invalid/");
  const otherCopy = frame("t3code://photocraft.artcraft.invalid/?photoCopy");
  const otherFig = frame("t3code://figcraft.artcraft.invalid/file/2");
  const contents = [
    window(1, frame("t3code://app/chat"), photo, copy, fig),
    window(2, frame("t3code://app/chat"), otherPhoto, otherCopy, otherFig),
  ];
  // Each window asking sees the same set, with the frames outside it counted apart.
  expect(editionScope(contents, "photocraft", 1)).toMatchObject({ views: 4, elsewhere: 2 });
  expect(editionScope(contents, "figcraft", 1)).toMatchObject({ views: 2, elsewhere: 1 });
  // A window with no view of its own still sees the others.
  expect(editionScope(contents, "photocraft", 3)).toMatchObject({ views: 4, elsewhere: 4 });
  expect(editionScope(contents, "photocraft", 1).key).toBe(
    editionScope(contents, "photocraft", 2).key,
  );
  // The count is the reload set.
  reloadEditionFrames(contents, "photocraft");
  const reloaded = [photo, copy, fig, otherPhoto, otherCopy, otherFig].filter(
    (item) => item.reload.mock.calls.length > 0,
  );
  expect(reloaded).toEqual([photo, copy, otherPhoto, otherCopy]);
});

it("changes its key whenever a frame opens, closes, navigates or is replaced", () => {
  const photo = frame("t3code://photocraft.artcraft.invalid/");
  const copy = frame("t3code://photocraft.artcraft.invalid/?photoCopy");
  const key = (...windows: ReturnType<typeof window>[]) => editionScope(windows, "photocraft").key;
  const before = key(window(1, photo), window(2, copy));
  expect(key(window(1, photo), window(2, copy))).toBe(before);
  expect(key(window(1, photo))).not.toBe(before);
  expect(key(window(1, photo), window(2, copy, frame(copy.url)))).not.toBe(before);
  expect(key(window(1, photo), window(2, { ...copy, url: `${copy.url}#2` }))).not.toBe(before);
  expect(key(window(1, photo), window(2, { ...copy, frameToken: "new" }))).not.toBe(before);
  expect(key(window(1, photo), window(3, copy))).not.toBe(before);
  // Unrelated editors do not count.
  expect(key(window(1, photo, frame("t3code://figcraft.artcraft.invalid/")), window(2, copy))).toBe(
    before,
  );
});

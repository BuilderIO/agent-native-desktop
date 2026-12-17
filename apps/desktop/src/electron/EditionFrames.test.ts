import { describe, expect, it, vi } from "vite-plus/test";
import { editionScope, reloadEditionFrames, switchEdition } from "./EditionFrames.ts";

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
  expect(reloaded.refused).toBe(false);
  expect(board.reload).toHaveBeenCalledOnce();
  expect(other.reload).not.toHaveBeenCalled();
  expect(host.reload).not.toHaveBeenCalled();
  expect(closed.reload).not.toHaveBeenCalled();
});

it("reports a frame that refused to reload", () => {
  const board = { ...frame("t3code://excalidraw.artcraft.invalid/"), reload: vi.fn(() => false) };
  expect(reloadEditionFrames([window(1, board)], "excalidraw").refused).toBe(true);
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

describe.each(["figcraft", "photocraft"])("switching %s", (id) => {
  // A launcher whose switch waits on `release`, like a queued job or a slow read of the install.
  function launcher(showing: boolean) {
    const state = { showing, release: () => {} };
    const handle = vi.fn(async (enabled: boolean, commit: (flip: () => void) => void) => {
      await new Promise<void>((resolve) => (state.release = resolve));
      commit(() => (state.showing = enabled));
      return { viewingOriginal: state.showing };
    });
    return { state, handle };
  }
  const page = () => frame(`t3code://${id}.artcraft.invalid/file/1`);
  const reloads = (windows: ReturnType<typeof window>[]) =>
    windows
      .flatMap((item) => item.mainFrame.framesInSubtree)
      .filter((f) => f.reload.mock.calls.length);

  it.each([
    [
      "a dirty view opens in another window",
      (windows: ReturnType<typeof window>[]) => windows.push(window(2, page())),
    ],
    [
      "the view is replaced at the same address",
      (windows: ReturnType<typeof window>[]) => (windows[0] = window(1, page())),
    ],
  ])("flips and reloads nothing when %s while the switch waits", async (_, drift) => {
    for (const enabled of [true, false]) {
      const windows = [window(1, page())];
      const { state, handle } = launcher(!enabled);
      const agreed = editionScope(windows, id).key;
      const status = vi.fn(async () => ({ fresh: editionScope(windows, id).key }));
      const switched = switchEdition(
        { id, enabled, frames: agreed },
        () => windows,
        handle,
        status,
      );
      await vi.waitFor(() => expect(handle).toHaveBeenCalled());
      drift(windows);
      const before = [...windows];
      state.release();
      expect(await switched).toEqual({ fresh: editionScope(windows, id).key });
      expect(state.showing).toBe(!enabled);
      expect(reloads(before)).toEqual([]);
      expect(handle).toHaveBeenCalledOnce();
    }
  });

  it("flips and reloads the agreed views when nothing changed", async () => {
    for (const enabled of [true, false]) {
      const windows = [window(1, page()), window(2, page())];
      const { state, handle } = launcher(!enabled);
      const status = vi.fn(async () => ({}));
      const switched = switchEdition(
        { id, enabled, frames: editionScope(windows, id).key },
        () => windows,
        handle,
        status,
      );
      await vi.waitFor(() => expect(handle).toHaveBeenCalled());
      state.release();
      expect(await switched).toEqual({ viewingOriginal: enabled });
      expect(reloads(windows)).toHaveLength(2);
      expect(status).not.toHaveBeenCalled();
    }
  });

  it("never switches without an agreement", async () => {
    const windows = [window(1, page())];
    const { state, handle } = launcher(false);
    const switched = switchEdition(
      { id, enabled: true },
      () => windows,
      handle,
      async () => "status",
    );
    await vi.waitFor(() => expect(handle).toHaveBeenCalled());
    state.release();
    expect(await switched).toBe("status");
    expect(state.showing).toBe(false);
    expect(reloads(windows)).toEqual([]);
  });

  it("switches back when a view refuses to reload", async () => {
    const stuck = { ...page(), reload: vi.fn(() => false) };
    const windows = [window(1, stuck)];
    const { state, handle } = launcher(false);
    const switched = switchEdition(
      { id, enabled: true, frames: editionScope(windows, id).key },
      () => windows,
      handle,
      async () => "status",
    );
    await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(1));
    state.release();
    await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(2));
    state.release();
    await expect(switched).rejects.toThrow("Could not switch versions.");
    expect(state.showing).toBe(false);
    expect(stuck.reload).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "a copy opens in another window",
      (windows: ReturnType<typeof window>[]) => windows.push(window(4, page())),
    ],
    [
      "a view is replaced at the same address",
      (windows: ReturnType<typeof window>[]) => (windows[0] = window(1, page())),
    ],
  ])("switches back over only the agreed views when %s before it", async (_, drift) => {
    for (const enabled of [true, false]) {
      const good = page();
      const stuck = { ...page(), reload: vi.fn(() => false) };
      const windows = [window(1, good), window(3, stuck)];
      const { state, handle } = launcher(!enabled);
      const switched = switchEdition(
        { id, enabled, frames: editionScope(windows, id).key },
        () => windows,
        handle,
        async () => "status",
      );
      await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(1));
      state.release();
      await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(2));
      const agreed = new Set(reloads(windows));
      drift(windows);
      const kept = windows.some((item) => item.mainFrame.framesInSubtree.includes(good));
      state.release();
      await expect(switched).rejects.toThrow("Could not switch versions.");
      expect(state.showing).toBe(!enabled);
      expect(reloads(windows).filter((f) => !agreed.has(f))).toEqual([]);
      expect(good.reload).toHaveBeenCalledTimes(kept ? 2 : 1);
      expect(stuck.reload).toHaveBeenCalledOnce();
    }
  });
});

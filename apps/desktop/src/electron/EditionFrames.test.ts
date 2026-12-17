import { describe, expect, it, vi } from "vite-plus/test";
import {
  cancelEditionSwitch,
  type EditionNotice,
  editionNotice,
  editionScope,
  figcraftSaved,
  holdEdition,
  reloadEditionFrames,
  SWITCH_LIMIT_MS,
  switchEdition,
} from "./EditionFrames.ts";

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
    const handle = vi.fn(
      async (enabled: boolean, commit: (flip: () => void) => void | Promise<void>) => {
        await new Promise<void>((resolve) => (state.release = resolve));
        await commit(() => (state.showing = enabled));
        return { viewingOriginal: state.showing };
      },
    );
    return { state, handle };
  }
  const saved = async () => true;
  const page = () => frame(`t3code://${id}.artcraft.invalid/file/1`);
  const reloads = (windows: ReturnType<typeof window>[]) =>
    windows
      .flatMap((item) => item.mainFrame.framesInSubtree)
      .filter((f) => f.reload.mock.calls.length);
  // Window 1 asks; every other window showing the editor answers that it holds its views.
  let holdIds = 0;
  async function held(windows: ReturnType<typeof window>[], request: { expiresAt?: number } = {}) {
    const switchId = `${id}-held-${++holdIds}`;
    const notice = vi.fn<EditionNotice>(
      async (event) =>
        new Set(event === "freeze" ? windows.map((item) => item.id).filter((w) => w !== 1) : []),
    );
    const ok = await holdEdition({ id, switchId, ...request }, () => windows, notice, 1);
    return { switchId, notice, ok };
  }
  const hold = async (windows: ReturnType<typeof window>[]) => (await held(windows)).switchId;

  it.each([
    [
      "a dirty view opens in another window",
      (windows: ReturnType<typeof window>[]) => windows.push(window(2, page())),
      { expired: true },
    ],
    [
      "the view is replaced at the same address",
      (windows: ReturnType<typeof window>[]) => (windows[0] = window(1, page())),
      {},
    ],
  ])("flips and reloads nothing when %s while the switch waits", async (_, drift, expired) => {
    for (const enabled of [true, false]) {
      const windows = [window(1, page())];
      const { state, handle } = launcher(!enabled);
      const agreed = editionScope(windows, id).key;
      const status = vi.fn(async () => ({ fresh: editionScope(windows, id).key }));
      const switched = switchEdition(
        { id, enabled, frames: agreed, switchId: await hold(windows) },
        () => windows,
        handle,
        status,
        saved,
      );
      await vi.waitFor(() => expect(handle).toHaveBeenCalled());
      drift(windows);
      const before = [...windows];
      state.release();
      expect(await switched).toEqual({ fresh: editionScope(windows, id).key, ...expired });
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
        { id, enabled, frames: editionScope(windows, id).key, switchId: await hold(windows) },
        () => windows,
        handle,
        status,
        saved,
      );
      await vi.waitFor(() => expect(handle).toHaveBeenCalled());
      state.release();
      expect(await switched).toEqual({ viewingOriginal: enabled });
      expect(reloads(windows)).toHaveLength(2);
      expect(status).not.toHaveBeenCalled();
    }
  });

  it("never switches without an agreement or a hold", async () => {
    const windows = [window(1, page())];
    const { state, handle } = launcher(false);
    const status = async () => ({ status: true });
    const frames = editionScope(windows, id).key;
    const unheld = { id, enabled: true, frames, switchId: `${id}-unheld` };
    expect(await switchEdition(unheld, () => windows, handle, status, saved)).toEqual({
      status: true,
      expired: true,
    });
    expect(handle).not.toHaveBeenCalled();
    const switched = switchEdition(
      { id, enabled: true, switchId: await hold(windows) },
      () => windows,
      handle,
      status,
      saved,
    );
    await vi.waitFor(() => expect(handle).toHaveBeenCalled());
    state.release();
    expect(await switched).toEqual({ status: true });
    expect(state.showing).toBe(false);
    expect(reloads(windows)).toEqual([]);
  });

  it("switches back when a view refuses to reload", async () => {
    const stuck = { ...page(), reload: vi.fn(() => false) };
    const windows = [window(1, stuck)];
    const { state, handle } = launcher(false);
    const switched = switchEdition(
      { id, enabled: true, frames: editionScope(windows, id).key, switchId: await hold(windows) },
      () => windows,
      handle,
      async () => "status",
      saved,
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
        { id, enabled, frames: editionScope(windows, id).key, switchId: await hold(windows) },
        () => windows,
        handle,
        async () => "status",
        saved,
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

  it("keeps a view edited while an unconfirmed switch waits", async () => {
    for (const enabled of [true, false]) {
      const windows = [window(1, page())];
      const { state, handle } = launcher(!enabled);
      let clean = true;
      const checked = vi.fn(async () => clean);
      const switched = switchEdition(
        { id, enabled, frames: editionScope(windows, id).key, switchId: await hold(windows) },
        () => windows,
        handle,
        async () => ({ viewingOriginal: state.showing }),
        checked,
      );
      // The switch holds the queue while FigCraft goes from saved to edited.
      await vi.waitFor(() => expect(handle).toHaveBeenCalled());
      clean = false;
      state.release();
      const reply = await switched;
      expect(state.showing).toBe(id === "figcraft" ? !enabled : enabled);
      if (id === "figcraft") {
        expect(reply).toEqual({ viewingOriginal: !enabled, unsaved: true });
        expect(reloads(windows)).toEqual([]);
        expect(checked).toHaveBeenCalledOnce();
      } else {
        // PhotoCraft always asks the user first, so there is nothing to check again.
        expect(reply).toEqual({ viewingOriginal: enabled });
        expect(checked).not.toHaveBeenCalled();
      }
    }
  });

  it("does not check again once the user agreed to lose the edit", async () => {
    for (const enabled of [true, false]) {
      const windows = [window(1, page())];
      const { state, handle } = launcher(!enabled);
      const checked = vi.fn(async () => false);
      const switched = switchEdition(
        {
          id,
          enabled,
          frames: editionScope(windows, id).key,
          consented: true,
          switchId: await hold(windows),
        },
        () => windows,
        handle,
        async () => "status",
        checked,
      );
      await vi.waitFor(() => expect(handle).toHaveBeenCalled());
      state.release();
      expect(await switched).toEqual({ viewingOriginal: enabled });
      expect(reloads(windows)).toHaveLength(1);
      expect(checked).not.toHaveBeenCalled();
    }
  });

  it("checks the views again after the saved answer comes back", async () => {
    const windows = [window(1, page())];
    const { state, handle } = launcher(false);
    const switched = switchEdition(
      { id, enabled: true, frames: editionScope(windows, id).key, switchId: await hold(windows) },
      () => windows,
      handle,
      async () => ({ status: true }),
      async () => {
        windows.push(window(2, page()));
        return true;
      },
    );
    await vi.waitFor(() => expect(handle).toHaveBeenCalled());
    state.release();
    expect(await switched).toEqual(
      id === "figcraft" ? { status: true, expired: true } : { viewingOriginal: true },
    );
    if (id === "figcraft") expect(state.showing).toBe(false);
  });

  // The renderer froze its views at `start` and gives up on them 30 s later.
  const start = 1_000_000;
  let switches = 0;
  async function consented(enabled: boolean, request: { expiresAt?: number | undefined } = {}) {
    const switchId = `${id}-${++switches}`;
    const windows = [window(1, page()), window(2, page())];
    const { state, handle } = launcher(!enabled);
    const checked = vi.fn(async () => false);
    const notice = vi.fn<EditionNotice>(async (event) => new Set(event === "freeze" ? [2] : []));
    const timing = { expiresAt: start + SWITCH_LIMIT_MS, ...request };
    const held = await holdEdition({ id, switchId, ...timing }, () => windows, notice, 1);
    const switched = switchEdition(
      { id, enabled, frames: editionScope(windows, id).key, consented: true, switchId, ...timing },
      () => windows,
      handle,
      async () => ({ viewingOriginal: state.showing }),
      checked,
    );
    return { switchId, windows, state, handle, checked, notice, held, switched };
  }

  it("switches with the user's consent while the renderer still holds its views", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const enabled of [true, false]) {
        vi.setSystemTime(start);
        const { switchId, windows, state, handle, notice, switched } = await consented(enabled);
        await vi.waitFor(() => expect(handle).toHaveBeenCalled());
        vi.setSystemTime(start + SWITCH_LIMIT_MS - 1);
        state.release();
        expect(await switched).toEqual({ viewingOriginal: enabled });
        expect(reloads(windows)).toHaveLength(2);
        expect(notice.mock.calls).toEqual([
          ["freeze", { id, switchId }],
          ["thaw", { id, switchId, switched: true }, new Set([2])],
        ]);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["the renderer stops holding its views", () => vi.setSystemTime(start + 30_000)],
    ["its own limit passes", () => vi.setSystemTime(start + SWITCH_LIMIT_MS)],
    ["the renderer cancels it", (switchId: string) => void cancelEditionSwitch(switchId)],
  ])("flips and reloads nothing once %s while a consented switch waits", async (_, drop) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const enabled of [true, false]) {
        vi.setSystemTime(start);
        const { switchId, windows, state, handle, checked, notice, switched } =
          await consented(enabled);
        await vi.waitFor(() => expect(handle).toHaveBeenCalled());
        drop(switchId);
        state.release();
        expect(await switched).toEqual({ viewingOriginal: !enabled, expired: true });
        expect(state.showing).toBe(!enabled);
        expect(reloads(windows)).toEqual([]);
        expect(checked).not.toHaveBeenCalled();
        expect(notice.mock.calls).toEqual([
          ["freeze", { id, switchId }],
          ["thaw", { id, switchId, switched: false }, new Set([2])],
        ]);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives a switch without a deadline at most SWITCH_LIMIT_MS from arrival", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(start);
      const { windows, state, handle, switched } = await consented(true, { expiresAt: undefined });
      await vi.waitFor(() => expect(handle).toHaveBeenCalled());
      vi.setSystemTime(start + SWITCH_LIMIT_MS);
      state.release();
      expect(await switched).toEqual({ viewingOriginal: false, expired: true });
      expect(reloads(windows)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never queues a switch that expired or was cancelled before it arrived", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(start + SWITCH_LIMIT_MS);
      const late = await consented(true);
      expect(await late.switched).toEqual({ viewingOriginal: false, expired: true });
      vi.setSystemTime(start);
      cancelEditionSwitch(`${id}-${switches + 1}`);
      const dropped = await consented(true);
      expect(await dropped.switched).toEqual({ viewingOriginal: false, expired: true });
      for (const { handle, notice, held } of [late, dropped]) {
        expect(held).toBe(false);
        expect(handle).not.toHaveBeenCalled();
        expect(notice).not.toHaveBeenCalled();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  // Window 1 asks while windows 2 and 3 show the editor; `answer` is what came back.
  async function refused(enabled: boolean, answer: (cancel: () => void) => Promise<number[]>) {
    const switchId = `${id}-refused-${++switches}`;
    const windows = [window(1, page()), window(2, page()), window(3, page())];
    const { state, handle } = launcher(!enabled);
    const notice = vi.fn<EditionNotice>(
      async (event) =>
        new Set(event === "freeze" ? await answer(() => cancelEditionSwitch(switchId)) : []),
    );
    const held = await holdEdition({ id, switchId }, () => windows, notice, 1);
    const status = async () => ({ viewingOriginal: state.showing });
    const frames = editionScope(windows, id).key;
    const request = { id, enabled, frames, consented: true, switchId };
    const switched = await switchEdition(request, () => windows, handle, status, saved);
    return { switchId, windows, state, handle, notice, held, switched };
  }

  it.each([
    ["rejects the notice", async () => [2]],
    ["does not answer in time", async () => [2]],
    ["has no listener", async () => []],
    ["holds only after the switch was cancelled", async (cancel: () => void) => (cancel(), [2, 3])],
  ])("switches nothing when a window %s", async (_, answer) => {
    for (const enabled of [true, false]) {
      const { switchId, windows, state, handle, notice, held, switched } = await refused(
        enabled,
        answer,
      );
      expect(held).toBe(false);
      expect(switched).toEqual({ viewingOriginal: !enabled, expired: true });
      expect(state.showing).toBe(!enabled);
      expect(handle).not.toHaveBeenCalled();
      expect(reloads(windows)).toEqual([]);
      const acked = new Set(await answer(() => {}));
      expect(notice.mock.calls).toEqual([
        ["freeze", { id, switchId }],
        ["thaw", { id, switchId, switched: false }, acked],
      ]);
    }
  });

  it("switches nothing when a window that never held opens before the flip", async () => {
    for (const enabled of [true, false]) {
      const switchId = `${id}-opened-${++switches}`;
      const windows = [window(1, page()), window(2, page())];
      const { state, handle } = launcher(!enabled);
      const notice = vi.fn<EditionNotice>(async (event) => new Set(event === "freeze" ? [2] : []));
      expect(await holdEdition({ id, switchId }, () => windows, notice, 1)).toBe(true);
      const frames = editionScope(windows, id).key;
      const switched = switchEdition(
        { id, enabled, frames, consented: true, switchId },
        () => windows,
        handle,
        async () => ({ viewingOriginal: state.showing }),
        saved,
      );
      await vi.waitFor(() => expect(handle).toHaveBeenCalled());
      windows.push(window(3, page()));
      state.release();
      expect(await switched).toEqual({ viewingOriginal: !enabled, expired: true });
      expect(state.showing).toBe(!enabled);
      expect(reloads(windows)).toEqual([]);
      expect(notice.mock.calls.at(-1)).toEqual([
        "thaw",
        { id, switchId, switched: false },
        new Set([2]),
      ]);
    }
  });

  it("lets go of every held window when the renderer cancels before switching", async () => {
    const switchId = `${id}-let-go`;
    const windows = [window(1, page()), window(2, page())];
    const notice = vi.fn<EditionNotice>(async (event) => new Set(event === "freeze" ? [2] : []));
    expect(await holdEdition({ id, switchId }, () => windows, notice, 1)).toBe(true);
    expect(await holdEdition({ id, switchId }, () => windows, notice, 1)).toBe(false);
    await cancelEditionSwitch(switchId);
    expect(notice.mock.calls).toEqual([
      ["freeze", { id, switchId }],
      ["thaw", { id, switchId, switched: false }, new Set([2])],
    ]);
    const { handle } = launcher(false);
    const frames = editionScope(windows, id).key;
    const request = { id, enabled: true, frames, consented: true, switchId };
    const status = async () => ({ status: true });
    expect(await switchEdition(request, () => windows, handle, status, saved)).toEqual({
      status: true,
      expired: true,
    });
    expect(handle).not.toHaveBeenCalled();
  });
});

describe("figcraftSaved", () => {
  const contents = (answer: () => Promise<unknown>, destroyed = false) => ({
    isDestroyed: () => destroyed,
    executeJavaScript: vi.fn(answer),
  });

  it("is true only when FigCraft answers saved", async () => {
    expect(await figcraftSaved(contents(async () => true))).toBe(true);
    expect(await figcraftSaved(contents(async () => false))).toBe(false);
    expect(await figcraftSaved(contents(async () => "true"))).toBe(false);
    expect(await figcraftSaved(contents(() => Promise.reject(new Error("gone"))))).toBe(false);
    const closed = contents(async () => true, true);
    expect(await figcraftSaved(closed)).toBe(false);
    expect(closed.executeJavaScript).not.toHaveBeenCalled();
  });

  it("is false when FigCraft does not answer within a second", async () => {
    vi.useFakeTimers();
    try {
      const answer = figcraftSaved(contents(() => new Promise(() => {})));
      await vi.advanceTimersByTimeAsync(1000);
      expect(await answer).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("editionNotice", () => {
  it("tells each other window showing the editor, and waits at most a second", async () => {
    vi.useFakeTimers();
    try {
      const page = (id: number, url: string, answer: Promise<unknown>) => ({
        ...window(id, frame(url)),
        executeJavaScript: vi.fn((_code: string) => answer),
      });
      const here = page(1, "t3code://figcraft.artcraft.invalid/", Promise.resolve());
      const other = page(2, "t3code://figcraft.artcraft.invalid/", new Promise(() => {}));
      const unrelated = page(3, "t3code://photocraft.artcraft.invalid/", Promise.resolve());
      const told = editionNotice(
        () => [here, other, unrelated],
        "figcraft",
        1,
      )("thaw", {
        id: "figcraft",
        switchId: "s",
        switched: true,
      });
      await vi.advanceTimersByTimeAsync(1000);
      await told;
      expect(here.executeJavaScript).not.toHaveBeenCalled();
      expect(unrelated.executeJavaScript).not.toHaveBeenCalled();
      expect(other.executeJavaScript).toHaveBeenCalledOnce();
      // The page gets the event the web app listens for.
      const target = new EventTarget();
      const seen: unknown[] = [];
      target.addEventListener("agent-native:edition-thaw", (event) =>
        seen.push((event as CustomEvent).detail),
      );
      new Function("window", other.executeJavaScript.mock.calls[0]![0])(target);
      expect(seen).toEqual([{ id: "figcraft", switchId: "s", switched: true }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["figcraft", "photocraft"])(
    "counts a %s window as held only when it says so within a second",
    async (id) => {
      vi.useFakeTimers();
      try {
        const url = `t3code://${id}.artcraft.invalid/`;
        const page = (n: number, answer: () => Promise<unknown>) => ({
          ...window(n, frame(url)),
          executeJavaScript: vi.fn((_code: string) => answer()),
        });
        const holds = page(2, async () => true);
        const rejects = page(3, () => Promise.reject(new Error("gone")));
        const unheard = page(4, async () => false);
        let answerLate!: (held: boolean) => void;
        const slow = page(5, () => new Promise((resolve) => (answerLate = resolve)));
        const gone = page(6, async () => true);
        const notice = editionNotice(() => [holds, rejects, unheard, slow, gone], id, 1);
        const held = notice("freeze", { id, switchId: "s" });
        await vi.advanceTimersByTimeAsync(1000);
        expect(await held).toEqual(new Set([2, 6]));
        answerLate(true);
        await vi.advanceTimersByTimeAsync(0);
        // The late answer is let go at once; the others were never held.
        expect(slow.executeJavaScript).toHaveBeenCalledTimes(2);
        expect(slow.executeJavaScript.mock.calls[1]![0]).toContain("agent-native:edition-thaw");
        for (const other of [holds, rejects, unheard, gone]) {
          expect(other.executeJavaScript).toHaveBeenCalledOnce();
        }
        // A held window that no longer shows the editor still hears the thaw.
        gone.mainFrame.framesInSubtree.length = 0;
        const thawed = notice("thaw", { id, switchId: "s", switched: false }, new Set([6]));
        await vi.advanceTimersByTimeAsync(1000);
        expect(await thawed).toEqual(new Set());
        expect(gone.executeJavaScript).toHaveBeenCalledTimes(2);
        expect(holds.executeJavaScript).toHaveBeenCalledTimes(2);
        // The page answers held only when the web app's listener says so.
        const code = holds.executeJavaScript.mock.calls[0]![0];
        const target = new EventTarget();
        expect(new Function("window", `return ${code}`)(target)).toBe(false);
        target.addEventListener("agent-native:edition-freeze", (event) => {
          (event as CustomEvent<{ held?: boolean }>).detail.held = true;
        });
        expect(new Function("window", `return ${code}`)(target)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

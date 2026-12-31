import { expect, it, vi } from "vite-plus/test";
import { connectEditorDirty, dirtyChannel } from "./editorDirty";

const origin = "t3code://photocraft.artcraft.invalid";

function setup() {
  const host = new EventTarget() as Window;
  const postMessage = vi.fn();
  const guest = { postMessage } as unknown as Window;
  const dataset: Record<string, string> = {};
  const frame = {
    contentWindow: guest,
    dataset,
    removeAttribute: () => delete dataset.unsavedChanges,
  } as unknown as HTMLIFrameElement;
  const disconnect = connectEditorDirty(host, frame, origin, "photocraft:dirty");
  const flush = (only?: HTMLIFrameElement) => {
    const pending: Promise<boolean>[] = [];
    host.dispatchEvent(
      new CustomEvent("agent-native:flush-editors", { detail: { pending, frame: only } }),
    );
    return pending[0]!;
  };
  const reply = (syncId: unknown, dirty: unknown, overrides = {}) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data: { channel: "photocraft:dirty", syncId, dirty },
        ...overrides,
      }),
    );
  const askedIds = () => postMessage.mock.calls.map(([message]) => message.syncId as number);
  return { host, frame, flush, reply, postMessage, askedIds, disconnect };
}

it("asks PhotoCraft, its copies and the editors that can answer on their own channels", () => {
  const channel = (id: string) => dirtyChannel(id, false);
  expect(["photocraft", "photo-copy-3"].map(channel)).toEqual([
    "photocraft:dirty",
    "photocraft:dirty",
  ]);
  const answering = [
    "wordcraft",
    "texturecraft",
    "materialcraft",
    "designcraft",
    "cadcraft",
    "soundcraft",
    "vectorcraft",
    "gridcraft",
    "deckcraft",
    "notecraft",
    "mailcraft",
    "solidcraft",
    "pdfcraft",
    "filmcraft",
    "effectcraft",
    "lightcraft",
    "figcraft",
  ];
  expect(answering.map(channel)).toEqual(answering.map(() => "agent-native:dirty"));
  expect(["excalidraw", "openpencil"].map(channel)).toEqual([undefined, undefined]);
  // FigCraft's unified tab strip already reports its documents.
  expect(dirtyChannel("figcraft", true)).toBeUndefined();
});

it("marks a frame clean or dirty only from a reply to the current request", async () => {
  const { frame, flush, reply, postMessage, askedIds } = setup();
  const first = flush();
  expect(postMessage).toHaveBeenCalledWith(
    { channel: "photocraft:dirty", syncId: askedIds()[0] },
    origin,
  );
  reply(askedIds()[0], false);
  expect(await first).toBe(true);
  expect(frame.dataset.unsavedChanges).toBe("false");

  // An edit after the clean answer: the older id must not satisfy the newer flush.
  const second = flush();
  const [older, newer] = askedIds();
  reply(older, false);
  expect(frame.dataset.unsavedChanges).toBe("false");
  reply(newer, true);
  expect(await second).toBe(true);
  expect(frame.dataset.unsavedChanges).toBe("true");
});

it("ignores replies from other sources, origins, channels and malformed ids", async () => {
  const { frame, flush, reply, askedIds } = setup();
  const pending = flush();
  const [id] = askedIds();
  reply(id, false, { source: {} });
  reply(id, false, { origin: "t3code://other.artcraft.invalid" });
  reply(id, false, { data: { channel: "unrelated", syncId: id, dirty: false } });
  reply("1", false);
  reply(id, "false");
  reply(id! + 1, false);
  expect(frame.dataset.unsavedChanges).toBeUndefined();
  reply(id, false);
  expect(await pending).toBe(true);
});

it("fails closed: no answer in time removes the attribute and a late clean reply stays ignored", async () => {
  const { frame, flush, reply, askedIds } = setup();
  frame.dataset.unsavedChanges = "false";
  vi.useFakeTimers();
  const pending = flush();
  const [id] = askedIds();
  vi.advanceTimersByTime(400);
  vi.useRealTimers();
  expect(await pending).toBe(false);
  expect(frame.dataset.unsavedChanges).toBeUndefined();
  reply(id, false);
  expect(frame.dataset.unsavedChanges).toBeUndefined();

  // Silence must not turn work known to be unsaved into work Desktop could not check.
  const dirty = flush();
  reply(askedIds()[1], true);
  await dirty;
  vi.useFakeTimers();
  const silent = flush();
  vi.advanceTimersByTime(400);
  vi.useRealTimers();
  expect(await silent).toBe(false);
  expect(frame.dataset.unsavedChanges).toBe("true");
});

it("drops the last clean answer at once when the next request cannot be sent", async () => {
  const { frame, flush, reply, postMessage, askedIds } = setup();
  const first = flush();
  reply(askedIds()[0], false);
  await first;
  expect(frame.dataset.unsavedSync).toBe("ok");
  postMessage.mockImplementation(() => {
    throw new Error("The frame is gone");
  });
  vi.useFakeTimers();
  try {
    expect(await flush()).toBe(false);
    expect(frame.dataset.unsavedSync).toBe("stale");
    expect(frame.dataset.unsavedChanges).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it("stays quiet when only another editor is asked", () => {
  const { frame, flush, postMessage } = setup();
  expect(flush({} as HTMLIFrameElement)).toBeUndefined();
  expect(postMessage).not.toHaveBeenCalled();
  void flush(frame);
  expect(postMessage).toHaveBeenCalledOnce();
});

it("detaches cleanly", async () => {
  const { frame, flush, reply, askedIds, disconnect } = setup();
  const pending = flush();
  reply(askedIds()[0], false);
  await pending;
  disconnect();
  expect(frame.dataset.unsavedChanges).toBeUndefined();
});

const keepsCopies = ["cadcraft", "deckcraft", "designcraft", "gridcraft"];
it.each(keepsCopies)("tells %s to drop its copies of unsaved work, and waits for it", async (id) => {
  const { host, frame, flush, reply, postMessage, askedIds } = setup();
  frame.dataset.editorId = id;
  const discard = (value = true) => {
    const pending: Promise<void>[] = [];
    host.dispatchEvent(
      new CustomEvent("agent-native:discard-editors", { detail: { discard: value, pending } }),
    );
    return pending;
  };
  // Nothing is dropped that the person wasn't asked about.
  expect(discard()).toEqual([]);
  const asked = flush();
  reply(askedIds()[0], true);
  await asked;
  const [gone] = discard();
  expect(postMessage).toHaveBeenLastCalledWith(
    { channel: "photocraft:dirty", discard: true },
    origin,
  );
  let settled = false;
  void gone!.then(() => (settled = true));
  await Promise.resolve();
  expect(settled).toBe(false);
  reply(undefined, undefined, { data: { channel: "photocraft:dirty", discarded: true } });
  await gone;
  await Promise.all(discard(false));
  expect(postMessage).toHaveBeenLastCalledWith(
    { channel: "photocraft:dirty", discard: false },
    origin,
  );
  // Editors that keep no copies aren't waited for.
  frame.dataset.editorId = "wordcraft";
  expect(discard()).toEqual([]);
});

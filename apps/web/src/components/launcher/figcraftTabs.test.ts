import { expect, it, vi } from "vite-plus/test";
import { askFigcraft, connectFigcraft, figcraftSaved } from "./FigcraftTabs";

it("accepts only the mounted editor and drops the unified strip on invalid state or disconnect", () => {
  const origin = "t3code://figcraft.artcraft.invalid";
  const host = new EventTarget() as Window;
  const postMessage = vi.fn();
  const focus = vi.fn();
  const guest = { postMessage, focus } as unknown as Window;
  const publish = vi.fn<Parameters<typeof connectFigcraft>[3]>();
  const declined = vi.fn();
  const onEmpty = vi.fn();
  const disconnect = connectFigcraft(host, guest, origin, publish, declined, onEmpty);
  const channel = "figcraft:tabs";
  expect(postMessage).toHaveBeenCalledWith({ channel, action: "sync" }, origin);
  const doc = { id: 7, active: true, dirty: true, name: "Drawing" };
  const reply = (documents: unknown, overrides = {}) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data: { channel, documents, declined: true },
        ...overrides,
      }),
    );
  reply([doc], { origin: "t3code://other.artcraft.invalid" });
  reply([doc], { source: {} });
  reply([doc], { data: { channel: "unrelated", documents: [doc] } });
  expect(publish).not.toHaveBeenCalled();
  expect(focus).not.toHaveBeenCalled();

  reply([{ ...doc, path: "private" }]);
  const session = publish.mock.lastCall?.[0];
  expect(session?.documents).toEqual([doc]);
  expect(focus).not.toHaveBeenCalled();
  expect(declined).toHaveBeenCalledOnce();
  session?.send({ action: "close", id: 7 });
  expect(postMessage).toHaveBeenLastCalledWith({ channel, action: "close", id: 7 }, origin);
  reply([], { source: {}, data: { channel, closedLastDocument: true } });
  expect(onEmpty).not.toHaveBeenCalled();
  reply([], { data: { channel, closedLastDocument: true } });
  expect(onEmpty).toHaveBeenCalledOnce();
  for (const invalid of [
    null,
    [],
    [doc, doc],
    [doc, { ...doc, id: 8 }],
    [{ ...doc, dirty: 1 }],
    [{ ...doc, active: false }],
  ]) {
    reply(invalid);
    expect(publish).toHaveBeenLastCalledWith(null);
  }
  expect(declined).toHaveBeenCalledOnce();
  disconnect();
  expect(postMessage).toHaveBeenLastCalledWith({ channel, action: "off" }, origin);
  reply([doc]);
  expect(publish).toHaveBeenLastCalledWith(null);
});

it("resolves a sync only on the reply that echoes its own id", async () => {
  vi.useFakeTimers();
  try {
    const origin = "t3code://figcraft.artcraft.invalid";
    const host = new EventTarget() as Window;
    const postMessage = vi.fn();
    const guest = { postMessage, focus: vi.fn() } as unknown as Window;
    const publish = vi.fn<Parameters<typeof connectFigcraft>[3]>();
    const disconnect = connectFigcraft(host, guest, origin, publish, vi.fn(), vi.fn());
    const channel = "figcraft:tabs";
    const reply = (dirty: boolean, syncId?: number) =>
      host.dispatchEvent(
        Object.assign(new Event("message"), {
          source: guest,
          origin,
          data: {
            channel,
            documents: [{ id: 1, active: true, dirty, name: "Drawing" }],
            ...(syncId === undefined ? {} : { syncId }),
          },
        }),
      );
    reply(false);
    const session = publish.mock.lastCall![0]!;
    postMessage.mockClear();

    let settled: boolean | undefined;
    const answered = session.sync().then((ok) => (settled = ok));
    const request = postMessage.mock.calls[0]![0] as { action: string; syncId: number };
    expect(request).toMatchObject({ channel, action: "sync", syncId: expect.any(Number) });

    // An older read finishing late is clean and carries no id, or an older one.
    reply(false);
    reply(false, request.syncId - 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBeUndefined();

    reply(true, request.syncId);
    expect(await answered).toBe(true);
    expect(publish.mock.lastCall![0]!.documents[0]!.dirty).toBe(true);

    const silent = session.sync();
    await vi.advanceTimersByTimeAsync(400);
    expect(await silent).toBe(false);
    disconnect();
  } finally {
    vi.useRealTimers();
  }
});

// Reopen skips its confirmation only on the guest's fresh word that everything is saved.
it("vouches for saved work only on a clean answer to its own sync", async () => {
  vi.useFakeTimers();
  try {
    const origin = "t3code://figcraft.artcraft.invalid";
    const host = new EventTarget() as Window;
    const postMessage = vi.fn();
    const guest = { postMessage, focus: vi.fn() } as unknown as Window;
    let latest: Parameters<Parameters<typeof connectFigcraft>[3]>[0] = null;
    const disconnect = connectFigcraft(
      host,
      guest,
      origin,
      (next) => (latest = next),
      vi.fn(),
      vi.fn(),
    );
    const reply = (dirty: boolean, syncId?: number) =>
      host.dispatchEvent(
        Object.assign(new Event("message"), {
          source: guest,
          origin,
          data: {
            channel: "figcraft:tabs",
            documents: [{ id: 1, active: true, dirty, name: "Drawing" }],
            ...(syncId === undefined ? {} : { syncId }),
          },
        }),
      );
    const asked = () => (postMessage.mock.lastCall![0] as { syncId: number }).syncId;
    const read = () => latest;
    reply(false);

    // An earlier clean report may be stale: a guest that does not answer is unknown.
    const silent = figcraftSaved(read);
    reply(false);
    await vi.advanceTimersByTimeAsync(400);
    expect(await silent).toBe(false);

    const dirty = figcraftSaved(read);
    reply(true, asked());
    expect(await dirty).toBe(false);

    const clean = figcraftSaved(read);
    reply(false, asked());
    expect(await clean).toBe(true);
    disconnect();
  } finally {
    vi.useRealTimers();
  }
});

it("requests focus on close and fulfills it when another document stays open, or cancels on last close", () => {
  const origin = "t3code://figcraft.artcraft.invalid";
  const host = new EventTarget() as Window;
  const postMessage = vi.fn();
  const guest = { postMessage, focus: vi.fn() } as unknown as Window;
  const publish = vi.fn<Parameters<typeof connectFigcraft>[3]>();
  const onEmpty = vi.fn();
  const focus = { request: vi.fn(), fulfill: vi.fn(), cancel: vi.fn() };
  const disconnect = connectFigcraft(host, guest, origin, publish, vi.fn(), onEmpty, focus);
  const channel = "figcraft:tabs";
  const reply = (data: Record<string, unknown>) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data: { channel, ...data },
      }),
    );
  reply({
    documents: [
      { id: 1, active: false, dirty: false, name: "Untitled" },
      { id: 2, active: true, dirty: false, name: "Opened" },
    ],
  });
  const session = publish.mock.lastCall![0]!;
  session.send({ action: "close", id: 2 });
  expect(focus.request).toHaveBeenCalledOnce();
  expect(focus.fulfill).not.toHaveBeenCalled();
  reply({ documents: [{ id: 1, active: true, dirty: false, name: "Untitled" }] });
  expect(focus.fulfill).toHaveBeenCalledOnce();

  session.send({ action: "close", id: 1 });
  expect(focus.request).toHaveBeenCalledTimes(2);
  reply({ closedLastDocument: true });
  expect(focus.cancel).toHaveBeenCalledOnce();
  expect(onEmpty).toHaveBeenCalledOnce();
  disconnect();
});

it("keeps closing active across two quick closes so the final closedLastDocument still retires the app", () => {
  const origin = "t3code://figcraft.artcraft.invalid";
  const host = new EventTarget() as Window;
  const guest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const publish = vi.fn<Parameters<typeof connectFigcraft>[3]>();
  const onEmpty = vi.fn();
  const focus = { request: vi.fn(), fulfill: vi.fn(), cancel: vi.fn() };
  const disconnect = connectFigcraft(host, guest, origin, publish, vi.fn(), onEmpty, focus);
  const channel = "figcraft:tabs";
  const reply = (data: Record<string, unknown>) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data: { channel, ...data },
      }),
    );
  reply({
    documents: [
      { id: 1, active: false, dirty: false, name: "Untitled" },
      { id: 2, active: true, dirty: false, name: "Opened" },
    ],
  });
  const session = publish.mock.lastCall![0]!;
  session.send({ action: "close", id: 2 });
  session.send({ action: "close", id: 1 });
  // First reply closes doc 2 while doc 1 is still closing: must neither fulfill nor clear closing.
  reply({ documents: [{ id: 1, active: true, dirty: false, name: "Untitled" }] });
  expect(focus.fulfill).not.toHaveBeenCalled();
  expect(onEmpty).not.toHaveBeenCalled();
  // Second reply reports the last document closed: must retire the app and cancel focus.
  reply({ closedLastDocument: true });
  expect(focus.cancel).toHaveBeenCalledOnce();
  expect(onEmpty).toHaveBeenCalledOnce();
  disconnect();
});

it("does not focus guest directly on declined close; routes declined close through the shared wish", () => {
  const origin = "t3code://figcraft.artcraft.invalid";
  const host = new EventTarget() as Window;
  const guest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const publish = vi.fn<Parameters<typeof connectFigcraft>[3]>();
  const declined = vi.fn();
  const focus = { request: vi.fn(), fulfill: vi.fn(), cancel: vi.fn() };
  const disconnect = connectFigcraft(host, guest, origin, publish, declined, vi.fn(), focus);
  const channel = "figcraft:tabs";
  const reply = (data: Record<string, unknown>) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data: { channel, ...data },
      }),
    );
  reply({ documents: [{ id: 1, active: true, dirty: true, name: "Dirty" }] });
  const session = publish.mock.lastCall![0]!;
  session.send({ action: "close", id: 1 });
  reply({ documents: [{ id: 1, active: true, dirty: true, name: "Dirty" }], declined: true });
  expect(guest.focus).not.toHaveBeenCalled();
  expect(focus.fulfill).toHaveBeenCalledOnce();
  expect(declined).toHaveBeenCalledOnce();
  disconnect();
});

it("does not cancel an external wish when disconnecting without an in-flight close focus", () => {
  const origin = "t3code://figcraft.artcraft.invalid";
  const host = new EventTarget() as Window;
  const guest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const focus = { request: vi.fn(), fulfill: vi.fn(), cancel: vi.fn() };
  const disconnect = connectFigcraft(host, guest, origin, vi.fn(), vi.fn(), vi.fn(), focus);
  disconnect();
  expect(focus.cancel).not.toHaveBeenCalled();
});

it("clears closingIds on close failure or timeout and still retires on a late closedLastDocument", () => {
  vi.useFakeTimers();
  try {
    const origin = "t3code://figcraft.artcraft.invalid";
    const host = new EventTarget() as Window;
    const guest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
    const publish = vi.fn<Parameters<typeof connectFigcraft>[3]>();
    const onEmpty = vi.fn();
    const focus = { request: vi.fn(), fulfill: vi.fn(), cancel: vi.fn() };
    const disconnect = connectFigcraft(host, guest, origin, publish, vi.fn(), onEmpty, focus);
    const channel = "figcraft:tabs";
    const reply = (data: Record<string, unknown>) =>
      host.dispatchEvent(
        Object.assign(new Event("message"), {
          source: guest,
          origin,
          data: { channel, ...data },
        }),
      );
    reply({
      documents: [
        { id: 1, active: false, dirty: false, name: "Untitled" },
        { id: 2, active: true, dirty: false, name: "Broken" },
      ],
    });
    const session = publish.mock.lastCall![0]!;

    // Failure (`documents: null`) clears pending close ids and cancels its focus wish
    // so a later close still fulfills focus.
    session.send({ action: "close", id: 2 });
    reply({ documents: null });
    expect(focus.cancel).toHaveBeenCalledOnce();
    reply({
      documents: [
        { id: 1, active: false, dirty: false, name: "Untitled" },
        { id: 3, active: true, dirty: false, name: "Next" },
      ],
    });
    session.send({ action: "close", id: 3 });
    reply({ documents: [{ id: 1, active: true, dirty: false, name: "Untitled" }] });
    expect(focus.fulfill).toHaveBeenCalledOnce();

    // Timeout removes a stuck id and cancels its wish without focusing, yet a late closedLastDocument still closes the app.
    focus.fulfill.mockClear();
    focus.cancel.mockClear();
    session.send({ action: "close", id: 1 });
    vi.advanceTimersByTime(2_000);
    expect(focus.fulfill).not.toHaveBeenCalled();
    expect(focus.cancel).toHaveBeenCalledOnce();
    reply({ closedLastDocument: true });
    expect(onEmpty).toHaveBeenCalledOnce();
    expect(focus.cancel).toHaveBeenCalledOnce();
    disconnect();
  } finally {
    vi.useRealTimers();
  }
});

it("does not request or fulfill FigCraft focus when close is sent with focus: false", () => {
  const origin = "t3code://figcraft.artcraft.invalid";
  const host = new EventTarget() as Window;
  const guest = { postMessage: vi.fn(), focus: vi.fn() } as unknown as Window;
  const publish = vi.fn<Parameters<typeof connectFigcraft>[3]>();
  const onEmpty = vi.fn();
  const focus = { request: vi.fn(), fulfill: vi.fn(), cancel: vi.fn() };
  const disconnect = connectFigcraft(host, guest, origin, publish, vi.fn(), onEmpty, focus);
  const channel = "figcraft:tabs";
  const reply = (data: Record<string, unknown>) =>
    host.dispatchEvent(
      Object.assign(new Event("message"), {
        source: guest,
        origin,
        data: { channel, ...data },
      }),
    );
  reply({
    documents: [
      { id: 1, active: false, dirty: false, name: "Untitled" },
      { id: 2, active: true, dirty: false, name: "Other" },
    ],
  });
  const session = publish.mock.lastCall![0]!;
  session.send({ action: "close", id: 2, focus: false });
  expect(focus.request).not.toHaveBeenCalled();
  reply({ documents: [{ id: 1, active: true, dirty: false, name: "Untitled" }] });
  expect(focus.fulfill).not.toHaveBeenCalled();
  session.send({ action: "close", id: 1, focus: false });
  reply({ closedLastDocument: true });
  expect(focus.cancel).not.toHaveBeenCalled();
  expect(onEmpty).toHaveBeenCalledOnce();
  disconnect();
});

it("lets a woken pane go back to sleep when the request cannot be sent", async () => {
  const origin = "t3code://figcraft.artcraft.invalid";
  const host = new EventTarget() as Window;
  const postMessage = vi.fn();
  const guest = { postMessage, focus: vi.fn() } as unknown as Window;
  const publish = vi.fn<Parameters<typeof connectFigcraft>[3]>();
  connectFigcraft(host, guest, origin, publish, vi.fn(), vi.fn());
  const documents = [{ id: 1, active: true, dirty: false, name: "Drawing" }];
  host.dispatchEvent(
    Object.assign(new Event("message"), {
      source: guest,
      origin,
      data: { channel: "figcraft:tabs", documents },
    }),
  );
  const awake = new Set<string>();
  const pane = {
    parentElement: null,
    setAttribute: (name: string) => awake.add(name),
    removeAttribute: (name: string) => awake.delete(name),
  };
  const dataset: Record<string, string> = {};
  const frame = { dataset, parentElement: { closest: () => pane } } as unknown as HTMLIFrameElement;
  postMessage.mockImplementation(() => {
    expect(awake.size).toBe(1);
    throw new Error("The frame is gone");
  });
  expect(await askFigcraft(publish.mock.lastCall![0]!, frame)).toBe(false);
  expect(postMessage).toHaveBeenCalledTimes(2);
  expect(awake.size).toBe(0);
  expect(dataset.unsavedSync).toBe("stale");
});

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ImageEditRequest, type ImageEditResponse } from "@t3tools/contracts/environmentHttp";
import * as Atom from "effect/reactivity/Atom";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import * as environments from "~/state/environments";
import * as primaryEnvironment from "~/state/primaryEnvironment";
import { addPhotoFill, attachPhotoFill } from "./imageEdit";
import { photoFillAccess } from "./photoFillAccess";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("finishes an interrupted revoke without losing the first Add", async () => {
  vi.spyOn(photoFillAccess, "generation").mockReturnValueOnce(0).mockReturnValue(1);
  vi.spyOn(photoFillAccess, "request").mockImplementation(async () => {
    // A revoke raised the generation while the status request was pending.
    photoFillAccess.generation();
    return { connected: false, ready: false };
  });
  const install = vi.fn(async () => true);
  expect(await addPhotoFill(new AbortController().signal, install)).toBe(true);
  expect(install).toHaveBeenCalledOnce();
});

it("attaches an open editor when the first connection makes the host ID available", async () => {
  const local = EnvironmentId.make("local");
  const first = Promise.resolve(null);
  const connected = Promise.resolve(local);
  const getHostEnvironmentId = vi.fn().mockReturnValueOnce(first).mockReturnValue(connected);
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      desktopBridge: { getHostEnvironmentId },
      location: { protocol: "t3code:" },
    }),
  );
  vi.spyOn(environments, "readPrimaryEnvironmentId").mockReturnValue(local);
  const activate = vi.spyOn(photoFillAccess, "activate").mockResolvedValue({
    ready: true,
    connected: true,
  });
  const session = Atom.make(0);
  const lifetime = new AbortController();
  const { port1, port2 } = new MessageChannel();
  const previous = primaryEnvironment.readHostEnvironmentId();
  appAtomRegistry.set(primaryEnvironment.hostEnvironmentIdAtom, null);
  try {
    primaryEnvironment.startHostEnvironmentLookup(session);
    await first;
    const status = new Promise<unknown>((resolve) => {
      port2.onmessage = (event) => resolve(event.data);
    });
    attachPhotoFill(
      port1,
      "t3code://photocraft.artcraft.invalid/",
      lifetime.signal,
      () => true,
      (listen) => {
        listen(true);
        return () => {};
      },
    );
    expect(activate).not.toHaveBeenCalled();
    appAtomRegistry.set(session, 1);
    await connected;
    expect(primaryEnvironment.readHostEnvironmentId()).toBe(local);
    expect(activate).toHaveBeenCalledOnce();
    expect(await status).toMatchObject({ type: "imageEditStatus", enabled: true, ready: true });
  } finally {
    lifetime.abort();
    port1.close();
    port2.close();
    appAtomRegistry.set(primaryEnvironment.hostEnvironmentIdAtom, previous);
  }
});

it("rejects guest permission messages and recovers the saved switch after a server restart", async () => {
  const host = Object.assign(new EventTarget(), {
    desktopBridge: {},
    location: { protocol: "t3code:" },
  });
  vi.stubGlobal("window", host);
  const local = EnvironmentId.make("local");
  vi.spyOn(environments, "readPrimaryEnvironmentId").mockReturnValue(local);
  vi.spyOn(primaryEnvironment, "readHostEnvironmentId").mockReturnValue(local);
  const ready = { ready: true, connected: true };
  const activate = vi.spyOn(photoFillAccess, "activate").mockResolvedValue(ready);
  const request = vi
    .spyOn(photoFillAccess, "request")
    .mockImplementation(async (payload: ImageEditRequest): Promise<ImageEditResponse> => {
      if (payload.action !== "edit") throw new Error("Unexpected operation");
      return activate.mock.calls.length === 1
        ? { ready: false, connected: true, error: "not_allowed" }
        : { ...ready, image: "AQ==" };
    });
  const lifetime = new AbortController();
  const { port1, port2 } = new MessageChannel();
  const next = () =>
    new Promise<unknown>((resolve) => {
      port2.addEventListener("message", (event) => resolve(event.data), { once: true });
    });
  const send = (action: string) => {
    const response = next();
    port2.postMessage({
      type: "imageEdit",
      id: "request",
      action,
      provider: "chatgpt",
      imagePng: new ArrayBuffer(1),
      maskPng: new ArrayBuffer(1),
    });
    return response;
  };
  try {
    const initial = next();
    let apply!: (enabled: boolean) => void;
    attachPhotoFill(
      port1,
      "t3code://photocraft.artcraft.invalid/",
      lifetime.signal,
      () => true,
      (listen) => {
        apply = listen;
        listen(false);
        return () => {};
      },
    );
    port1.start();
    port2.start();
    expect(await initial).toMatchObject({ enabled: false, ready: false });
    for (const action of ["edit", "configure", "enable", "allow", "revoke"])
      expect(await send(action)).toMatchObject({ error: "not_allowed" });
    expect(activate).not.toHaveBeenCalled();
    const on = next();
    apply(true);
    expect(await on).toMatchObject({ enabled: true, ready: true });
    for (const action of ["enable", "allow", "revoke"])
      expect(await send(action)).toMatchObject({ error: "not_allowed" });
    expect(request).not.toHaveBeenCalled();
    expect(activate).toHaveBeenCalledOnce();

    expect(await send("edit")).toMatchObject({ error: "not_allowed" });
    expect(await next()).toMatchObject({ type: "imageEditStatus", ready: true });
    expect(activate).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledOnce();
    expect(await send("edit")).toMatchObject({
      type: "imageEditResult",
      imagePng: expect.any(ArrayBuffer),
    });
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    lifetime.abort();
    port1.close();
    port2.close();
  }
});

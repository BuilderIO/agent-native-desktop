import * as NodeEvents from "node:events";
import { expect, it, vi } from "vite-plus/test";
import { createVoiceRuntimeOwner } from "./VoiceRuntimeOwner.ts";

it("keeps the runtime across rolled cookies and disposes it when the verified account changes", async () => {
  let cookieValue = "one";
  const cookies = Object.assign(new NodeEvents.EventEmitter(), {
    get: vi.fn(async () => [
      { name: "s", domain: "voice.test", path: "/", value: cookieValue, httpOnly: true },
    ]),
  });
  let user = "u1";
  const session = {
    cookies,
    fetch: vi.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ userId: user, orgId: "org" }),
    })),
  } as any;
  const made: { scope: unknown; dispose: ReturnType<typeof vi.fn> }[] = [];
  const create = vi.fn(async (scope: unknown) => {
    const item = { scope, dispose: vi.fn(async () => {}) };
    made.push(item);
    return item;
  });
  const onInvalidated = vi.fn();
  const owner = createVoiceRuntimeOwner({
    origin: "https://voice.test",
    session: () => session,
    create,
    onInvalidated,
  });
  try {
    await owner.get();
    expect(made[0]!.scope).toEqual({ workspaceId: "org", accountId: "u1" });
    const firstIdentity = await owner.authorize(new AbortController().signal);
    user = "u2";
    await expect(owner.get(firstIdentity.key)).rejects.toThrow("Voice session changed");
    expect(made).toHaveLength(1);
    await owner.get();
    expect(made[0]!.dispose).toHaveBeenCalledOnce();
    expect(made[1]!.scope).toEqual({ workspaceId: "org", accountId: "u2" });
    const secondIdentity = await owner.authorize(new AbortController().signal);
    cookieValue = "two";
    cookies.emit("changed", {}, { httpOnly: true });
    expect(await owner.get(secondIdentity.key)).toBe(made[1]);
    expect(made[1]!.dispose).not.toHaveBeenCalled();
    const invalidations = onInvalidated.mock.calls.length;
    user = "u3";
    cookies.emit("changed", {}, { httpOnly: true });
    await vi.waitFor(() => expect(made[1]!.dispose).toHaveBeenCalledOnce());
    expect(onInvalidated).toHaveBeenCalledTimes(invalidations + 1);
    await owner.get();
    expect(made).toHaveLength(3);
  } finally {
    await owner.dispose();
  }
});
it("rejects missing server identity without constructing a runtime", async () => {
  const session = {
    cookies: Object.assign(new NodeEvents.EventEmitter(), { get: async () => [] }),
    fetch: async () => ({ ok: true, text: async () => JSON.stringify({ email: "x" }) }),
  } as any;
  const create = vi.fn();
  const owner = createVoiceRuntimeOwner({
    origin: "https://voice.test",
    session: () => session,
    create,
    onInvalidated: vi.fn(),
  });
  await expect(owner.get()).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
  await owner.dispose();
});
it("immediately invalidates the existing runtime when session verification fails", async () => {
  const cookies = Object.assign(new NodeEvents.EventEmitter(), { get: async () => [] });
  let authenticated = true;
  const session = {
    cookies,
    fetch: async () => ({
      ok: authenticated,
      text: async () => JSON.stringify({ userId: "user", orgId: "org" }),
    }),
  } as any;
  const runtime = { dispose: vi.fn(async () => {}) };
  const onInvalidated = vi.fn();
  const owner = createVoiceRuntimeOwner({
    origin: "https://voice.test",
    session: () => session,
    create: async () => runtime,
    onInvalidated,
  });
  try {
    await owner.get();
    authenticated = false;
    await expect(owner.get()).rejects.toThrow("Sign in to Voice first");
    expect(onInvalidated).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(runtime.dispose).toHaveBeenCalledOnce());
  } finally {
    await owner.dispose();
  }
});
it("discards a runtime if the verified account changes while it is being created", async () => {
  const cookies = Object.assign(new NodeEvents.EventEmitter(), { get: async () => [] });
  let user = "first";
  const session = {
    cookies,
    fetch: async () => ({
      ok: true,
      text: async () => JSON.stringify({ userId: user, orgId: "org" }),
    }),
  } as any;
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runtime = { dispose: vi.fn(async () => {}) };
  const owner = createVoiceRuntimeOwner({
    origin: "https://voice.test",
    session: () => session,
    create: async () => {
      started();
      await gate;
      return runtime;
    },
    onInvalidated: vi.fn(),
  });
  try {
    const pending = owner.get();
    await entered;
    user = "second";
    release();
    await expect(pending).rejects.toThrow("Voice session changed");
    expect(runtime.dispose).toHaveBeenCalledOnce();
  } finally {
    await owner.dispose();
  }
});
it("fails closed when the prior runtime cannot be disposed", async () => {
  const cookies = Object.assign(new NodeEvents.EventEmitter(), { get: async () => [] });
  const session = {
    cookies,
    fetch: async () => ({
      ok: true,
      text: async () => JSON.stringify({ userId: "user", orgId: "org" }),
    }),
  } as any;
  const create = vi.fn(async () => ({
    dispose: async () => {
      throw new Error("capture stop failed");
    },
  }));
  const owner = createVoiceRuntimeOwner({
    origin: "https://voice.test",
    session: () => session,
    create,
    onInvalidated: vi.fn(),
  });
  await owner.get();
  owner.invalidate();
  await expect(owner.get()).rejects.toThrow("capture stop failed");
  expect(create).toHaveBeenCalledOnce();
  await expect(owner.dispose()).rejects.toThrow("capture stop failed");
});

import { expect, it, vi } from "vite-plus/test";
import { createVoiceActivation } from "./VoiceActivation.ts";
function setup() {
  let key = "account-a";
  let resolve!: (value: unknown) => void;
  let readingStarted!: () => void;
  const reading = new Promise<void>((resolve) => {
    readingStarted = resolve;
  });
  const read = new Promise((next) => {
    resolve = next;
  });
  const runtime = { enable: vi.fn(async () => {}) };
  const options = {
    authorize: vi.fn(async () => ({ key, scope: { workspaceId: "workspace", accountId: key } })),
    completion: vi.fn(() => {
      readingStarted();
      return read;
    }),
    runtime: vi.fn(async () => runtime),
    retire: vi.fn(async () => {}),
    needsSetup: vi.fn(),
    enabled: vi.fn(),
  };
  return {
    activation: createVoiceActivation(options),
    reading,
    options,
    runtime,
    resolve,
    switchAccount() {
      key = "account-b";
    },
  };
}
it("rejects account A's deferred completion after switching to account B", async () => {
  const f = setup();
  const pending = f.activation.enable(async () => {});
  await f.reading;
  f.switchAccount();
  f.resolve({ version: 1, shortcut: "fn" });
  await expect(pending).rejects.toThrow("Voice session changed");
  expect(f.options.runtime).not.toHaveBeenCalled();
  expect(f.runtime.enable).not.toHaveBeenCalled();
});
it("never creates or enables normal dictation after guided setup supersedes a pending completion", async () => {
  const f = setup();
  const pending = f.activation.enable(async () => {});
  f.activation.cancel();
  f.resolve({ version: 1, shortcut: "fn" });
  await expect(pending).rejects.toThrow("Voice activation superseded");
  expect(f.options.runtime).not.toHaveBeenCalled();
  expect(f.runtime.enable).not.toHaveBeenCalled();
});
it("requires completion and binds runtime acquisition to the same owner", async () => {
  const f = setup();
  f.resolve(null);
  expect(await f.activation.enable(async () => {})).toBe(false);
  expect(f.options.needsSetup).toHaveBeenCalledOnce();
  expect(f.runtime.enable).not.toHaveBeenCalled();
  f.options.completion.mockResolvedValueOnce({ version: 1, shortcut: "fn" });
  expect(await f.activation.enable(async () => {})).toBe(true);
  expect(f.options.runtime).toHaveBeenCalledExactlyOnceWith("account-a");
  expect(f.options.enabled).toHaveBeenCalledExactlyOnceWith(f.runtime);
});
it("retires the acquired runtime if setup supersedes native preparation", async () => {
  const f = setup();
  f.resolve({ version: 1, shortcut: "fn" });
  await expect(
    f.activation.enable(async () => {
      f.activation.cancel();
    }),
  ).rejects.toThrow("superseded");
  expect(f.runtime.enable).not.toHaveBeenCalled();
  expect(f.options.retire).toHaveBeenCalledExactlyOnceWith(f.runtime);
});

it("keeps a newer activation queued until superseded preparation retires its runtime", async () => {
  const f = setup();
  f.resolve({ version: 1, shortcut: "fn" });
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const preparing = new Promise<void>((resolve) => {
    release = resolve;
  });
  const nextRuntime = { enable: vi.fn(async () => {}) };
  const lifecycle: string[] = [];
  f.options.runtime.mockResolvedValueOnce(f.runtime).mockImplementationOnce(async () => {
    lifecycle.push("next runtime");
    return nextRuntime;
  });
  f.options.retire.mockImplementation(async () => {
    lifecycle.push("retired old runtime");
  });
  const request = new AbortController();
  const first = f.activation.enable(async () => {
    entered();
    await preparing;
  }, request.signal);
  await started;
  const before = f.options.authorize.mock.calls.length;
  const next = f.activation.enable(async () => {});
  request.abort(new Error("Old request closed"));
  try {
    expect(f.options.authorize.mock.calls.length).toBe(before);
  } finally {
    release();
    await expect(first).rejects.toThrow("superseded");
    await expect(next).resolves.toBe(true);
  }
  expect(lifecycle).toEqual(["retired old runtime", "next runtime"]);
  expect(f.runtime.enable).not.toHaveBeenCalled();
  expect(nextRuntime.enable).toHaveBeenCalledOnce();
});

it("cancels only the activation belonging to the requesting signal", async () => {
  const f = setup();
  const request = new AbortController();
  const pending = f.activation.enable(async () => {}, request.signal);
  await f.reading;
  request.abort(new Error("Request closed"));
  f.resolve({ version: 1, shortcut: "fn" });
  await expect(pending).rejects.toThrow("Request closed");
  expect(f.runtime.enable).not.toHaveBeenCalled();
  const next = f.activation.enable(async () => {});
  request.abort();
  await expect(next).resolves.toBe(true);
});

it("does not let an already aborted request supersede a live activation", async () => {
  const f = setup();
  const pending = f.activation.enable(async () => {});
  await f.reading;
  const request = new AbortController();
  request.abort(new Error("Old request"));
  await expect(f.activation.enable(async () => {}, request.signal)).rejects.toThrow("Old request");
  f.resolve({ version: 1, shortcut: "fn" });
  await expect(pending).resolves.toBe(true);
});

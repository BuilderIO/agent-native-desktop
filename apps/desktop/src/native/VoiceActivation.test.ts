import { expect, it, vi } from "vite-plus/test";
import { createVoiceActivation } from "./VoiceActivation.ts";
function setup() {
  let key = "account-a";
  let resolve!: (value: unknown) => void;
  const read = new Promise((next) => {
    resolve = next;
  });
  const runtime = { enable: vi.fn(async () => {}) };
  const options = {
    authorize: vi.fn(async () => ({ key, scope: { workspaceId: "workspace", accountId: key } })),
    completion: vi.fn(() => read),
    runtime: vi.fn(async () => runtime),
    retire: vi.fn(async () => {}),
    needsSetup: vi.fn(),
    enabled: vi.fn(),
  };
  return {
    activation: createVoiceActivation(options),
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

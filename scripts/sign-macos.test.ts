import { sign as signApplication } from "@electron/osx-sign";
import { afterEach, expect, it, vi } from "vite-plus/test";
import sign from "./sign-macos.ts";

vi.mock("@electron/osx-sign", () => ({ sign: vi.fn() }));

const options = { app: "Desktop.app", hardenedRuntime: true };
const missingTimestamp = "A timestamp was expected but was not found.";
const untrustedTimestamp = "The timestamp was not trusted.";

function signingFailure(reason: string) {
  return new Error(
    `Command failed: codesign --force --timestamp Desktop.app\nlib.dylib: replacing existing signature\npreview.webp: ${reason}\n`,
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it.each([missingTimestamp, untrustedTimestamp])(
  "retries signing once with the same options for %s",
  async (reason) => {
    vi.useFakeTimers();
    vi.mocked(signApplication)
      .mockRejectedValueOnce(signingFailure(reason))
      .mockResolvedValueOnce(undefined);
    const result = expect(sign(options)).resolves.toBeUndefined();
    await Promise.all([result, vi.runAllTimersAsync()]);
    const batch = { ...options, batchCodesignCalls: true };
    expect(vi.mocked(signApplication).mock.calls).toEqual([[batch], [batch]]);
  },
);

it.each([missingTimestamp, untrustedTimestamp])(
  "preserves a second signing failure after %s",
  async (reason) => {
    vi.useFakeTimers();
    const second = signingFailure(reason);
    vi.mocked(signApplication)
      .mockRejectedValueOnce(signingFailure(reason))
      .mockRejectedValueOnce(second);
    const result = expect(sign(options)).rejects.toBe(second);
    await Promise.all([result, vi.runAllTimersAsync()]);
    expect(signApplication).toHaveBeenCalledTimes(2);
  },
);

it.each([
  signingFailure("no identity found"),
  signingFailure("The certificate was not trusted."),
  new Error(`Command failed: other-tool Desktop.app\npreview.webp: ${untrustedTimestamp}\n`),
])("propagates unrelated failures immediately (%s)", async (failure) => {
  vi.mocked(signApplication).mockRejectedValueOnce(failure);
  await expect(sign(options)).rejects.toBe(failure);
  expect(signApplication).toHaveBeenCalledTimes(1);
});

import { sign as signApplication } from "@electron/osx-sign";
import { afterEach, expect, it, vi } from "vite-plus/test";
import sign from "./sign-macos.ts";

vi.mock("@electron/osx-sign", () => ({ sign: vi.fn() }));

const options = { app: "Desktop.app", hardenedRuntime: true };
const missingTimestamp = "A timestamp was expected but was not found.";
const untrustedTimestamp = "The timestamp was not trusted.";
const unavailableTimestamp = "The timestamp service is not available.";

function signingFailure(reason: string) {
  return new Error(
    `Command failed: codesign --force --timestamp Desktop.app\nlib.dylib: replacing existing signature\npreview.webp: ${reason}\n`,
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("sandboxes only the bundled cutout executable without network or file entitlements", async () => {
  vi.mocked(signApplication).mockResolvedValueOnce(undefined);
  const original = { entitlements: ["com.apple.security.network.client"] };
  await sign({ ...options, optionsForFile: () => original });
  const perFile = vi.mocked(signApplication).mock.calls[0]?.[0].optionsForFile;
  const path = "Desktop.app/Contents/Resources/native/agent-native-cutout";
  expect(perFile?.(path, { platform: "darwin" })).toEqual({
    hardenedRuntime: true,
    entitlements: ["com.apple.security.app-sandbox"],
  });
  expect(perFile?.(path + "-other", { platform: "darwin" })).toEqual(original);
  expect(perFile?.("Desktop.app", { platform: "darwin" })).toEqual(original);
});

it.each([missingTimestamp, untrustedTimestamp, unavailableTimestamp])(
  "retries signing with the same options for %s",
  async (reason) => {
    vi.useFakeTimers();
    vi.mocked(signApplication)
      .mockRejectedValueOnce(signingFailure(reason))
      .mockResolvedValueOnce(undefined);
    const result = expect(sign(options)).resolves.toBeUndefined();
    await Promise.all([result, vi.runAllTimersAsync()]);
    const batch = {
      ...options,
      ignore: expect.any(Function),
      optionsForFile: expect.any(Function),
      batchCodesignCalls: true,
    };
    expect(vi.mocked(signApplication).mock.calls).toEqual([[batch], [batch]]);
  },
);

it("retries a second missing timestamp with a longer delay and unchanged signing options", async () => {
  vi.useFakeTimers();
  vi.mocked(signApplication)
    .mockRejectedValueOnce(signingFailure(missingTimestamp))
    .mockRejectedValueOnce(signingFailure(missingTimestamp))
    .mockResolvedValueOnce(undefined);
  const result = sign(options);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(signApplication).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(signApplication).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(19_999);
  expect(signApplication).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toBeUndefined();
  const batch = {
    ...options,
    ignore: expect.any(Function),
    optionsForFile: expect.any(Function),
    batchCodesignCalls: true,
  };
  expect(vi.mocked(signApplication).mock.calls).toEqual([[batch], [batch], [batch]]);
});

it("propagates the final timestamp failure after the retry budget is exhausted", async () => {
  vi.useFakeTimers();
  const last = signingFailure(untrustedTimestamp);
  vi.mocked(signApplication)
    .mockRejectedValueOnce(signingFailure(missingTimestamp))
    .mockRejectedValueOnce(signingFailure(untrustedTimestamp))
    .mockRejectedValueOnce(last);
  const result = expect(sign(options)).rejects.toBe(last);
  await Promise.all([result, vi.runAllTimersAsync()]);
  expect(signApplication).toHaveBeenCalledTimes(3);
});

it("stops immediately if a retry encounters a different signing error", async () => {
  vi.useFakeTimers();
  const failure = signingFailure("no identity found");
  vi.mocked(signApplication)
    .mockRejectedValueOnce(signingFailure(missingTimestamp))
    .mockRejectedValueOnce(failure);
  const result = expect(sign(options)).rejects.toBe(failure);
  await Promise.all([result, vi.runAllTimersAsync()]);
  expect(signApplication).toHaveBeenCalledTimes(2);
});

it.each([
  signingFailure("no identity found"),
  signingFailure("The certificate was not trusted."),
  new Error(`Command failed: other-tool Desktop.app\npreview.webp: ${untrustedTimestamp}\n`),
])("propagates unrelated failures immediately (%s)", async (failure) => {
  vi.mocked(signApplication).mockRejectedValueOnce(failure);
  await expect(sign(options)).rejects.toBe(failure);
  expect(signApplication).toHaveBeenCalledTimes(1);
});

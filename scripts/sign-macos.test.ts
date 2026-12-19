import { sign as signApplication } from "@electron/osx-sign";
import { afterEach, expect, it, vi } from "vite-plus/test";
import sign from "./sign-macos.ts";

vi.mock("@electron/osx-sign", () => ({ sign: vi.fn() }));

const options = { app: "Desktop.app", hardenedRuntime: true };
const missingTimestamp = new Error(
  "Command failed: codesign --force --timestamp Desktop.app\npreview.webp: A timestamp was expected but was not found.\n",
);

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("retries a missing codesign timestamp with the same full signing options", async () => {
  vi.useFakeTimers();
  vi.mocked(signApplication)
    .mockRejectedValueOnce(missingTimestamp)
    .mockResolvedValueOnce(undefined);
  const result = expect(sign(options)).resolves.toBeUndefined();
  await Promise.all([result, vi.runAllTimersAsync()]);
  const batch = { ...options, batchCodesignCalls: true };
  expect(vi.mocked(signApplication).mock.calls).toEqual([[batch], [batch]]);
});

it("stops after a second missing timestamp and preserves the failure", async () => {
  vi.useFakeTimers();
  const second = new Error(missingTimestamp.message);
  vi.mocked(signApplication).mockRejectedValueOnce(missingTimestamp).mockRejectedValueOnce(second);
  const result = expect(sign(options)).rejects.toBe(second);
  await Promise.all([result, vi.runAllTimersAsync()]);
  expect(signApplication).toHaveBeenCalledTimes(2);
});

it("fails immediately on a signing identity error", async () => {
  const failure = new Error("Command failed: codesign --timestamp Desktop.app\nno identity found");
  vi.mocked(signApplication).mockRejectedValueOnce(failure);
  await expect(sign(options)).rejects.toBe(failure);
  expect(signApplication).toHaveBeenCalledTimes(1);
});

import { expect, it, vi } from "vite-plus/test";
import {
  createLoginItem,
  resolveStartupLogin,
  STARTUP_LOGIN_SAVE_FAILED,
} from "./StartupLoginDefault.ts";

it("reads a change made in System Settings before toggling the login item", () => {
  let enabled = false;
  const write = vi.fn((value: boolean) => {
    enabled = value;
  });
  const item = createLoginItem({ read: () => enabled, write });
  expect(item.read()).toBe(false);
  enabled = true;
  expect(item.read()).toBe(true);
  expect(write).not.toHaveBeenCalled();
  expect(item.toggle()).toBe(true);
  expect(write).toHaveBeenCalledExactlyOnceWith(false);
  expect(item.read()).toBe(false);
});

it("reports both silent refusal and a thrown login item error", () => {
  const write = vi.fn();
  const item = createLoginItem({ read: () => false, write });
  expect(item.set(true)).toBe(false);
  write.mockImplementationOnce(() => {
    throw new Error("Denied");
  });
  expect(item.toggle()).toBe(false);
  expect(write).toHaveBeenCalledTimes(2);
  expect(item.read()).toBe(false);
});

it("does not toggle an unreadable login item or assume a write worked", () => {
  const write = vi.fn();
  const item = createLoginItem({
    read: () => {
      throw new Error("Unavailable");
    },
    write,
  });
  expect(item.read()).toBeUndefined();
  expect(item.toggle()).toBe(false);
  expect(write).not.toHaveBeenCalled();
  expect(item.set(false)).toBe(false);
  expect(write).toHaveBeenCalledExactlyOnceWith(false);
});

it.each([false, true])("records the initial OS setting (%s) without changing it", (current) => {
  const read = vi.fn(() => current);
  const persistMarker = vi.fn();
  const result = resolveStartupLogin({
    provenance: "fresh",
    isPackaged: true,
    read,
    persistMarker,
  });
  expect(result).toEqual({ enabled: current, status: { state: current ? "enabled" : "disabled" } });
  expect(read).toHaveBeenCalledOnce();
  expect(persistMarker).toHaveBeenCalledExactlyOnceWith(current);
});

it.each([
  ["existing", true, true],
  ["existing", true, false],
  ["unknown", true, false],
  ["unknown", true, true],
  ["fresh", false, false],
] as const)("preserves %s login state (%s, %s)", (provenance, isPackaged, current) => {
  const persistMarker = vi.fn();
  const result = resolveStartupLogin({
    provenance,
    isPackaged,
    read: () => current,
    persistMarker,
  });
  expect(result).toEqual({ enabled: current, status: { state: current ? "enabled" : "disabled" } });
  expect(persistMarker).not.toHaveBeenCalled();
});

it("does not record a decision when the OS startup setting cannot be read", () => {
  const persistMarker = vi.fn();
  const result = resolveStartupLogin({
    provenance: "fresh",
    isPackaged: true,
    read: () => {
      throw new Error("unavailable");
    },
    persistMarker,
  });
  expect(result).toEqual({ enabled: false, status: { state: "unknown" } });
  expect(persistMarker).not.toHaveBeenCalled();
});

it("preserves an existing login item even when the marker cannot be saved", () => {
  const result = resolveStartupLogin({
    provenance: "fresh",
    isPackaged: true,
    read: () => true,
    persistMarker: () => {
      throw new Error("disk full");
    },
  });
  expect(result).toEqual({
    enabled: true,
    status: { state: "error", message: STARTUP_LOGIN_SAVE_FAILED },
  });
});

import { expect, it, vi } from "vite-plus/test";
import {
  resolveStartupLogin,
  STARTUP_LOGIN_ENABLE_FAILED,
  STARTUP_LOGIN_SAVE_FAILED,
} from "./StartupLoginDefault.ts";

function fixture(input: {
  provenance: "fresh" | "existing" | "unknown";
  isPackaged?: boolean;
  current?: boolean;
}) {
  let enabled = input.current ?? false;
  const order: string[] = [];
  const read = vi.fn(() => {
    order.push("read");
    return enabled;
  });
  const persistMarker = vi.fn(() => {
    order.push("persist");
  });
  const enable = vi.fn(() => {
    order.push("enable");
    enabled = true;
  });
  return {
    options: {
      provenance: input.provenance,
      isPackaged: input.isPackaged ?? true,
      read,
      persistMarker,
      enable,
    },
    order,
    read,
    persistMarker,
    enable,
    setEnabled: (value: boolean) => {
      enabled = value;
    },
  };
}

it("enables a fresh packaged install and persists the decision before registering", () => {
  const f = fixture({ provenance: "fresh" });
  expect(resolveStartupLogin(f.options)).toEqual({ enabled: true, status: { state: "enabled" } });
  expect(f.order).toEqual(["read", "persist", "enable", "read"]);
  expect(f.persistMarker).toHaveBeenCalledWith(true);
});

it("preserves OS state for an upgrade with no native-preferences file", () => {
  const f = fixture({ provenance: "existing", current: false });
  expect(resolveStartupLogin(f.options)).toEqual({
    enabled: false,
    status: { state: "disabled" },
  });
  expect(f.persistMarker).not.toHaveBeenCalled();
  expect(f.enable).not.toHaveBeenCalled();
});

it("preserves an existing enabled choice without re-registering", () => {
  const f = fixture({ provenance: "existing", current: true });
  expect(resolveStartupLogin(f.options)).toEqual({ enabled: true, status: { state: "enabled" } });
  expect(f.enable).not.toHaveBeenCalled();
});

it("does not change OS state from an unknown provenance", () => {
  const f = fixture({ provenance: "unknown", current: false });
  expect(resolveStartupLogin(f.options)).toEqual({
    enabled: false,
    status: { state: "disabled" },
  });
  expect(f.enable).not.toHaveBeenCalled();
});

it("does nothing when the OS startup setting cannot be read", () => {
  const f = fixture({ provenance: "fresh" });
  f.read.mockImplementation(() => {
    throw new Error("unavailable");
  });
  expect(resolveStartupLogin(f.options)).toEqual({ enabled: false, status: { state: "unknown" } });
  expect(f.persistMarker).not.toHaveBeenCalled();
  expect(f.enable).not.toHaveBeenCalled();
});

it("does not register or persist on an unpackaged run", () => {
  const f = fixture({ provenance: "fresh", isPackaged: false });
  expect(resolveStartupLogin(f.options)).toEqual({
    enabled: false,
    status: { state: "disabled" },
  });
  expect(f.persistMarker).not.toHaveBeenCalled();
  expect(f.enable).not.toHaveBeenCalled();
});

it("does not register when the durable decision cannot be saved", () => {
  const f = fixture({ provenance: "fresh" });
  f.persistMarker.mockImplementation(() => {
    throw new Error("disk full");
  });
  expect(resolveStartupLogin(f.options)).toEqual({
    enabled: false,
    status: { state: "error", message: STARTUP_LOGIN_SAVE_FAILED },
  });
  expect(f.enable).not.toHaveBeenCalled();
});

it("does not re-register after a save failure followed by an external disable", () => {
  // Launch 1: a fresh install whose marker save fails. No OS mutation happens.
  const first = fixture({ provenance: "fresh" });
  first.persistMarker.mockImplementation(() => {
    throw new Error("disk full");
  });
  expect(resolveStartupLogin(first.options).status.state).toBe("error");
  expect(first.enable).not.toHaveBeenCalled();
  // Launch 2: the base dir now exists, so this is `existing`. The user has since
  // disabled startup externally; the shell must not register it again.
  const second = fixture({ provenance: "existing", current: false });
  expect(resolveStartupLogin(second.options)).toEqual({
    enabled: false,
    status: { state: "disabled" },
  });
  expect(second.persistMarker).not.toHaveBeenCalled();
  expect(second.enable).not.toHaveBeenCalled();
});

it("reports a bounded error when registration silently fails readback", () => {
  const f = fixture({ provenance: "fresh" });
  f.enable.mockImplementation(() => {});
  const result = resolveStartupLogin(f.options);
  expect(result.enabled).toBe(false);
  expect(result.status).toEqual({ state: "error", message: STARTUP_LOGIN_ENABLE_FAILED });
});

it("never leaks an enable failure through the voice status", () => {
  const f = fixture({ provenance: "fresh" });
  f.enable.mockImplementation(() => {
    throw new Error("private native details");
  });
  const result = resolveStartupLogin(f.options);
  expect(JSON.stringify(result)).not.toContain("private native details");
  expect(result.status.state).toBe("error");
});

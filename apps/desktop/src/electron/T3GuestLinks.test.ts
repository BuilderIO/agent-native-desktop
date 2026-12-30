import type { WebContents } from "electron";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { configureGuestWrites, installGuestLinks } from "./T3GuestLinks.ts";

const origin = "http://127.0.0.1:4000";
const url = "https://example.invalid/setup";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function guest() {
  const open = vi.fn(() => null);
  vi.stubGlobal("window", { open });
  vi.stubGlobal("location", { origin });
  vi.stubGlobal("navigator", { userActivation: { isActive: true } });
  vi.stubGlobal("document", { hasFocus: () => true });
  installGuestLinks();
  return open;
}

it("handles the pinned client's noreferrer anchor without creating a blank popup", () => {
  const open = guest();
  const pending = window.open("", "_blank")!;
  pending.opener = null;
  const link = pending.document.createElement("a");
  link.href = url;
  link.rel = "noreferrer";
  pending.document.body.append(link);
  expect(open).not.toHaveBeenCalled();
  link.click();
  link.click();
  expect(open.mock.calls).toEqual([[url, "_blank", "noopener,noreferrer"]]);
  window.open(url, "_blank");
  expect(open).toHaveBeenLastCalledWith(url, "_blank", undefined);
});

it("waits for consent, cancels without opening and permits a fresh retry", async () => {
  const open = guest();
  const pending = window.open("", "_blank")!;
  pending.close();
  pending.location.href = url;
  expect(open).not.toHaveBeenCalled();
  const next = window.open("", "_blank")!;
  await Promise.resolve();
  next.location.href = url;
  expect(open).toHaveBeenCalledOnce();
  expect(next.closed).toBe(true);
});

it("rejects inactive reservations and invalid targets", () => {
  const open = guest();
  for (const target of [
    origin,
    "file:///tmp/test",
    "https://user@example.invalid",
    "javascript:void(0)",
  ]) {
    const pending = window.open("", "_blank")!;
    expect(() => {
      pending.location.href = target;
    }).toThrow();
    expect(pending.closed).toBe(true);
  }
  vi.stubGlobal("navigator", { userActivation: { isActive: false } });
  expect(window.open("", "_blank")).toBeNull();
  expect(open).not.toHaveBeenCalled();
});

it("allows T3 alerts in the background and limits copying to recent focused guest input", async () => {
  const { EventEmitter } = await import("node:events");
  const setPermissionRequestHandler =
    vi.fn<WebContents["session"]["setPermissionRequestHandler"]>();
  const setPermissionCheckHandler = vi.fn<WebContents["session"]["setPermissionCheckHandler"]>();
  const frame = Object.assign(new EventEmitter(), {
    session: { setPermissionRequestHandler, setPermissionCheckHandler },
    isDestroyed: () => false,
    isFocused: vi.fn(() => true),
    getURL: () => origin + "/welcome",
  });
  const contents = frame as unknown as WebContents;
  configureGuestWrites(contents, origin);
  const request = setPermissionRequestHandler.mock.calls[0]![0]!;
  const check = setPermissionCheckHandler.mock.calls[0]![0]!;
  const details = { isMainFrame: true, requestingUrl: frame.getURL() };
  const write = "clipboard-sanitized-write";
  const input = () => frame.emit("before-mouse-event", {}, { type: "mouseUp", button: "left" });
  function attempt(permission: Parameters<typeof request>[1] = write, frameDetails = details) {
    const answer = vi.fn();
    request(contents, permission, answer, frameDetails);
    return answer.mock.calls[0]![0];
  }
  const alerts = "notifications";
  frame.isFocused.mockReturnValue(false);
  expect(check(contents, alerts, origin, details)).toBe(true);
  expect(attempt(alerts)).toBe(true);
  expect(check(null, alerts, origin, details)).toBe(false);
  expect(check(contents, alerts, url, details)).toBe(false);
  expect(attempt(alerts, { ...details, isMainFrame: false })).toBe(false);
  expect(attempt(alerts, { ...details, requestingUrl: url })).toBe(false);
  frame.isFocused.mockReturnValue(true);
  expect(attempt()).toBe(false);
  input();
  expect(check(contents, "clipboard-read", origin, details)).toBe(false);
  expect(check(null, write, origin, details)).toBe(false);
  expect(check(contents, write, url, details)).toBe(false);
  expect(check(contents, write, origin, { ...details, isMainFrame: false })).toBe(false);
  expect(check(contents, write, origin, { ...details, requestingUrl: url })).toBe(false);
  expect(check(contents, write, origin, details)).toBe(true);
  frame.isFocused.mockReturnValueOnce(false);
  expect(attempt()).toBe(false);
  expect(attempt()).toBe(true);
  expect(attempt()).toBe(false);
  for (const event of ["blur", "did-start-navigation"]) {
    input();
    frame.emit(event);
    expect(attempt()).toBe(false);
  }
  input();
  vi.spyOn(performance, "now").mockReturnValueOnce(performance.now() + 1100);
  expect(attempt()).toBe(false);
  frame.emit("before-input-event", {}, { type: "keyDown", key: "Enter" });
  expect(attempt()).toBe(true);
});

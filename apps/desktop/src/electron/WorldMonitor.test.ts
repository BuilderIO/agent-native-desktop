import { expect, it, vi } from "vite-plus/test";
import { createLocalTab, worldMonitorRequest, worldMonitorUrl } from "./LocalTab.ts";

vi.mock("electron", () => ({}));

it("keeps the hosted dashboard out of loopback guests and limits its requests", () => {
  expect(() => createLocalTab("https://www.worldmonitor.app")).toThrow("loopback");
  expect(worldMonitorUrl).toBe("https://www.worldmonitor.app/dashboard");
  const api = "https://api.worldmonitor.app";
  expect(worldMonitorRequest(new URL(worldMonitorUrl), "GET")).toBe(true);
  expect(worldMonitorRequest(new URL(api + "/api/wm-session"), "POST")).toBe(true);
  expect(worldMonitorRequest(new URL(api + "/other"), "POST")).toBe(false);
  for (const target of [
    "http://127.0.0.1:3000",
    "file:///tmp",
    "https://www.worldmonitor.app.invalid/",
    "https://invalid@www.worldmonitor.app/",
    "blob:https://example.com/id",
  ]) {
    expect(worldMonitorRequest(new URL(target), "GET")).toBe(false);
  }
});

import { expect, it, vi } from "vite-plus/test";
import {
  allowDrawDBExport,
  drawDBRequest,
  drawDBUrl,
  createLocalTab,
  worldMonitorRequest,
  worldMonitorUrl,
} from "./LocalTab.ts";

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

it("keeps drawDB documents in their own editor and limits requests to static assets", () => {
  expect(drawDBUrl).toBe("https://www.drawdb.app/editor");
  expect(drawDBRequest(new URL(drawDBUrl), "GET")).toBe(true);
  expect(drawDBRequest(new URL("/assets/editor.js", drawDBUrl), "GET")).toBe(true);
  expect(drawDBRequest(new URL(drawDBUrl), "POST")).toBe(false);
  for (const target of [
    "https://www.drawdb.app.invalid/",
    "https://invalid@www.drawdb.app/",
    "https://api.drawdb.app/",
    "blob:https://example.com/id",
    "http://127.0.0.1:3000/",
  ]) {
    expect(drawDBRequest(new URL(target), "GET")).toBe(false);
  }
});

it("only offers file saves for drawDB exports produced in its own tab", () => {
  const blob = "blob:https://www.drawdb.app/diagram";
  expect(allowDrawDBExport(blob, "Library.sql")).toBe(true);
  expect(allowDrawDBExport(blob, "Library.json")).toBe(true);
  expect(allowDrawDBExport(blob, "Library.svg")).toBe(true);
  expect(allowDrawDBExport(blob, "Library.pdf")).toBe(true);
  expect(allowDrawDBExport(blob, "Library.md")).toBe(true);
  expect(allowDrawDBExport("blob:https://example.org/diagram", "Library.svg")).toBe(false);
  expect(allowDrawDBExport(blob, "Library.pdf.app")).toBe(false);
  expect(allowDrawDBExport(blob, "Library.sql.app")).toBe(false);
  expect(allowDrawDBExport("blob:https://example.org/diagram", "Library.json")).toBe(false);
  expect(allowDrawDBExport(drawDBUrl, "Library.sql")).toBe(false);
});

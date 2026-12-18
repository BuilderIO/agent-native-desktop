import { expect, it, vi } from "vite-plus/test";
import { registerAppCaptureTarget, resetAppCaptureTargets } from "@agent-native/shell";
import { captureVisibleApp } from "./captureVisibleApp";

const state = vi.hoisted(() => ({ editor: null as string | null, panel: true, capture: vi.fn() }));
vi.mock("../launcher/library", () => ({ visibleChatEditor: () => state.editor }));
vi.mock("@agent-native/shell", async (original) => ({
  ...(await original<typeof import("@agent-native/shell")>()),
  effectiveWorkspaceAppMode: () => (state.panel ? "panel" : "fullPage"),
  selectedWorkspaceAppKey: () => "workspace:docs",
}));
const data =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const reply = {
  ok: true,
  width: 1,
  height: 1,
  dataUrl: "data:image/png;base64," + data,
  mimeType: "image/png",
  byteLength: 68,
  capturedAt: 1,
};
function setup() {
  vi.stubGlobal("desktopBridge", { captureAppView: state.capture.mockResolvedValue(reply) });
  mount();
  return {
    [Symbol.dispose]() {
      vi.unstubAllGlobals();
      resetAppCaptureTargets();
      state.editor = null;
      state.panel = true;
      state.capture.mockReset();
    },
  };
}
function mount() {
  registerAppCaptureTarget({
    key: "workspace:docs",
    token: "a",
    appId: "content",
    appName: "Docs",
    kind: "workspace-webview",
    getGuestWebContentsId: () => 37,
  });
}
it("captures only on demand and returns pixels without app metadata", async () => {
  using _fixture = setup();
  expect(state.capture).not.toHaveBeenCalled();
  expect(await captureVisibleApp(() => true)).toEqual({ data, width: 1, height: 1 });
  expect(state.capture).toHaveBeenCalledExactlyOnceWith({
    kind: "workspace-webview",
    id: "content",
    guestWebContentsId: 37,
  });
});
it("rejects an inactive thread, a hidden pane and sign-in surfaces before capture", async () => {
  using _fixture = setup();
  expect(await captureVisibleApp(() => false)).toEqual({});
  state.panel = false;
  expect(await captureVisibleApp(() => true)).toEqual({});
  state.panel = true;
  registerAppCaptureTarget({
    key: "workspace:docs",
    token: "b",
    appId: "content",
    appName: "Docs",
    kind: "unsupported",
  });
  expect(await captureVisibleApp(() => true)).toEqual({});
  expect(state.capture).not.toHaveBeenCalled();
});
it("uses the editor beside chat even if a workspace app remains mounted", async () => {
  using _fixture = setup();
  state.editor = "drawdb";
  registerAppCaptureTarget({
    key: "editor:drawdb",
    token: "b",
    appId: "drawdb",
    appName: "drawDB",
    kind: "app-tab",
  });
  expect(await captureVisibleApp(() => true)).toEqual({ data, width: 1, height: 1 });
  expect(state.capture).toHaveBeenCalledExactlyOnceWith({ kind: "app-tab", id: "drawdb" });
});
it.each(["thread", "pane"])("drops a reply after a %s change", async (change) => {
  using _fixture = setup();
  let visible = true;
  state.capture.mockImplementationOnce(async () => {
    if (change === "thread") visible = false;
    if (change === "pane") state.panel = false;
    return reply;
  });
  expect(await captureVisibleApp(() => visible)).toEqual({});
  expect(state.capture).toHaveBeenCalledOnce();
});
it("recaptures the editor after it reloads mid-capture", async () => {
  using _fixture = setup();
  state.editor = "excalidraw";
  const editor = (token: string) =>
    registerAppCaptureTarget({
      key: "editor:excalidraw",
      token,
      appId: "excalidraw",
      appName: "Excalidraw",
      kind: "app-tab",
    });
  editor("0");
  state.capture.mockImplementationOnce(async () => {
    editor("1");
    return reply;
  });
  expect(await captureVisibleApp(() => true)).toEqual({ data, width: 1, height: 1 });
  expect(state.capture).toHaveBeenCalledTimes(2);
});
it("gives up when the editor keeps reloading", async () => {
  using _fixture = setup();
  state.editor = "excalidraw";
  let token = 0;
  const reload = async () => {
    registerAppCaptureTarget({
      key: "editor:excalidraw",
      token: String(++token),
      appId: "excalidraw",
      appName: "Excalidraw",
      kind: "app-tab",
    });
    return reply;
  };
  await reload();
  state.capture.mockImplementation(reload);
  expect(await captureVisibleApp(() => true)).toEqual({});
  expect(state.capture).toHaveBeenCalledTimes(3);
});
it("returns nothing when another app takes the pane during a delayed remount", async () => {
  using _fixture = setup();
  state.editor = "excalidraw";
  registerAppCaptureTarget({
    key: "editor:excalidraw",
    token: "0",
    appId: "excalidraw",
    appName: "Excalidraw",
    kind: "app-tab",
  });
  state.capture.mockImplementationOnce(async () => {
    state.editor = "drawdb";
    registerAppCaptureTarget({
      key: "editor:drawdb",
      token: "0",
      appId: "drawdb",
      appName: "drawDB",
      kind: "app-tab",
    });
    return reply;
  });
  expect(await captureVisibleApp(() => true)).toEqual({});
  expect(state.capture).toHaveBeenCalledOnce();
});
function editor(id: string, token = "0") {
  registerAppCaptureTarget({
    key: "editor:" + id,
    token,
    appId: id,
    appName: id,
    kind: "app-tab",
  });
}
it("returns the bound app's pixels when nothing switched", async () => {
  using _fixture = setup();
  state.editor = "A";
  editor("A");
  expect(await captureVisibleApp(() => true, { app: "A", owns: () => true })).toEqual({
    data,
    width: 1,
    height: 1,
  });
});
it("returns nothing when the visible app was already switched before capture", async () => {
  using _fixture = setup();
  state.editor = "B";
  editor("B");
  expect(await captureVisibleApp(() => true, { app: "A", owns: () => true })).toEqual({});
  expect(state.capture).not.toHaveBeenCalled();
});
it("returns nothing when another checkout owns the editor", async () => {
  using _fixture = setup();
  state.editor = "A";
  editor("A");
  expect(await captureVisibleApp(() => true, { app: "A", owns: () => false })).toEqual({});
  expect(state.capture).not.toHaveBeenCalled();
});
it("drops pixels when the app switches away and back is not assumed during capture", async () => {
  using _fixture = setup();
  state.editor = "A";
  editor("A");
  let owns = true;
  state.capture.mockImplementationOnce(async () => {
    owns = false;
    return reply;
  });
  expect(await captureVisibleApp(() => true, { app: "A", owns: () => owns })).toEqual({});
});

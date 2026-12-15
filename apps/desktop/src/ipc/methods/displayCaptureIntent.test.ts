import * as Effect from "effect/Effect";
import { it } from "@effect/vitest";
import { afterEach, beforeEach, describe, expect, vi } from "vite-plus/test";
import { registerAppSession } from "@agent-native/shell/authPolicy";
const { fromFrame, primary } = vi.hoisted(() => ({ fromFrame: vi.fn(), primary: vi.fn() }));
vi.mock("electron", () => ({ webContents: { fromFrame }, screen: { getPrimaryDisplay: primary } }));
import { prepareDisplayCaptureIntentMethod } from "./displayCaptureIntent.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import {
  consumeDisplayCaptureIntent,
  registerDisplayCaptureSession,
} from "../../native/DisplayCaptureIntent.ts";

import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
} from "@agent-native/shell/appProfile";

const registeredCapture = Effect.gen(function* () {
  const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
  const ipc = DesktopIpc.make(
    {
      handle: (channel, listener) => void handlers.set(channel, listener),
      removeHandler: (channel) => void handlers.delete(channel),
      on: vi.fn(),
      removeAllListeners: vi.fn(),
    },
    // The Clips guest is never the shell's main window.
    () => Effect.succeed(false),
  );
  yield* ipc.handle(prepareDisplayCaptureIntentMethod);
  return handlers.get("desktop:prepare-display-capture")!;
});

function fixture() {
  const session = {};
  registerAppSession(session, "https://labs.agent-native.com");
  const clips = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
    (entry) => entry.appId === "clips",
  )!;
  registerDisplayCaptureSession(session, JSON.stringify(["qa-env", clips.profileId]));
  const frame = {
    url: "https://labs.agent-native.com/clips/record",
    isDestroyed: () => false,
    top: undefined as unknown,
  };
  frame.top = frame;
  const contents = {
    id: 7,
    mainFrame: frame,
    session,
    isDestroyed: () => false,
    getType: () => "webview",
    on: vi.fn(),
    off: vi.fn(),
  };
  fromFrame.mockReturnValue(contents);
  return { frame, contents, event: { sender: { id: 7 }, senderFrame: frame } };
}
describe("display intent IPC owner boundary", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    primary.mockReturnValue({ id: 12, bounds: { width: 1728, height: 1117 }, scaleFactor: 2 });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it.effect("prepares one physical primary-display intent for the owned app main frame", () =>
    Effect.gen(function* () {
      const f = fixture();
      const invoke = yield* registeredCapture;
      const result = yield* Effect.promise(async () => invoke(f.event, "monitor"));
      expect(result).toEqual({ width: 3456, height: 2234 });
      expect(consumeDisplayCaptureIntent(f.frame as never)).toMatchObject({
        surface: "monitor",
        displayId: "12",
        width: 3456,
        height: 2234,
      });
      expect(consumeDisplayCaptureIntent(f.frame as never)).toBeUndefined();
      expect(yield* Effect.promise(async () => invoke(f.event, "window"))).toEqual({});
      expect(consumeDisplayCaptureIntent(f.frame as never)).toMatchObject({ surface: "window" });
      expect(primary).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect.each([
    "foreign sender",
    "iframe",
    "destroyed frame",
    "replaced main frame",
    "destroyed contents",
    "wrong session",
    "other same-origin app session",
    "foreign app",
    "root window",
    "invalid surface",
  ] as const)("rejects %s before creating an intent", (scenario) =>
    Effect.gen(function* () {
      const f = fixture();
      let raw: unknown = "monitor";
      if (scenario === "foreign sender") f.event.sender.id = 9;
      if (scenario === "iframe") f.frame.top = {};
      if (scenario === "destroyed frame") f.frame.isDestroyed = () => true;
      if (scenario === "replaced main frame") f.contents.mainFrame = { ...f.frame };
      if (scenario === "destroyed contents") f.contents.isDestroyed = () => true;
      if (scenario === "wrong session") f.contents.session = {};
      if (scenario === "other same-origin app session") {
        f.contents.session = {};
        registerAppSession(f.contents.session, "https://labs.agent-native.com");
      }
      if (scenario === "foreign app") f.frame.url = "https://labs.agent-native.com/mail-2/record";
      if (scenario === "root window") f.contents.getType = () => "window";
      if (scenario === "invalid surface") raw = "all-displays";
      const invoke = yield* registeredCapture;
      yield* Effect.promise(async () => {
        await expect(invoke(f.event, raw)).rejects.toThrow("Display capture intent was rejected");
      });
      expect(consumeDisplayCaptureIntent(f.frame as never)).toBeUndefined();
      expect(primary).not.toHaveBeenCalled();
    }),
  );
});

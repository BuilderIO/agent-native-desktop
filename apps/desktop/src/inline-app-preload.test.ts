import {
  INLINE_APP_HEIGHT_MESSAGE,
  INLINE_APP_THEME_MESSAGE,
  inlineAppThemeUpdate,
} from "@t3tools/shared/inlineApp";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

type IpcListener = (event: unknown, ...args: ReadonlyArray<unknown>) => void;
type WindowMessageListener = (event: { readonly source: unknown; readonly data: unknown }) => void;

const ipcState = vi.hoisted(() => ({
  listeners: new Map<string, Array<IpcListener>>(),
  sendToHost: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcRenderer: {
    on: (channel: string, listener: IpcListener) => {
      ipcState.listeners.set(channel, [...(ipcState.listeners.get(channel) ?? []), listener]);
    },
    sendToHost: ipcState.sendToHost,
  },
}));

describe("inline-app-preload", () => {
  afterEach(() => {
    ipcState.listeners.clear();
    ipcState.sendToHost.mockClear();
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it("relays height messages to host and theme IPC updates to the guest origin", async () => {
    const windowListeners = new Map<string, Array<WindowMessageListener>>();
    const postMessage = vi.fn();
    const fakeWindow = {
      location: { origin: "https://labs.agent-native.com" },
      postMessage,
      addEventListener: (type: string, listener: WindowMessageListener) => {
        windowListeners.set(type, [...(windowListeners.get(type) ?? []), listener]);
      },
    };
    vi.stubGlobal("window", fakeWindow);

    await import("./inline-app-preload.ts");

    for (const listener of windowListeners.get("message") ?? []) {
      listener({ source: fakeWindow, data: { type: INLINE_APP_HEIGHT_MESSAGE, height: 320 } });
      listener({ source: {}, data: { type: INLINE_APP_HEIGHT_MESSAGE, height: 100 } });
    }
    expect(ipcState.sendToHost).toHaveBeenCalledTimes(1);
    expect(ipcState.sendToHost).toHaveBeenCalledWith(INLINE_APP_HEIGHT_MESSAGE, {
      type: INLINE_APP_HEIGHT_MESSAGE,
      height: 320,
    });

    const themeListeners = ipcState.listeners.get(INLINE_APP_THEME_MESSAGE) ?? [];
    expect(themeListeners).toHaveLength(1);
    const darkUpdate = inlineAppThemeUpdate("dark");
    themeListeners[0]!({}, darkUpdate);
    themeListeners[0]!({}, { type: INLINE_APP_THEME_MESSAGE, theme: "dark", isDark: false });
    themeListeners[0]!({}, { type: "other", theme: "light", isDark: false });

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(darkUpdate, "https://labs.agent-native.com");
  });

  it("falls back to wildcard targetOrigin only for opaque guest origins", async () => {
    const postMessage = vi.fn();
    vi.stubGlobal("window", {
      location: { origin: "null" },
      postMessage,
      addEventListener: vi.fn(),
    });

    await import("./inline-app-preload.ts");

    const themeListeners = ipcState.listeners.get(INLINE_APP_THEME_MESSAGE) ?? [];
    const lightUpdate = inlineAppThemeUpdate("light");
    themeListeners[0]!({}, lightUpdate);

    expect(postMessage).toHaveBeenCalledWith(lightUpdate, "*");
  });
});

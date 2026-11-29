import { afterEach, expect, it } from "vite-plus/test";

import {
  getAppSurfaceChromeCollapsed,
  publishAppSurface,
  setAppSurfaceChromeCollapsed,
  setAppSurfaceOverlayOpen,
  type AppSurface,
} from "./appViewSurface";

const browser: AppSurface = {
  key: "agent-native:thread-1",
  baseUrl: "agent-native://browser",
  name: "Browser",
  interactive: true,
  drawerMode: true,
  latestReply: null,
  onBack: () => {},
  onReload: () => {},
  onChat: () => {},
};

afterEach(() => {
  setAppSurfaceOverlayOpen(false);
  setAppSurfaceChromeCollapsed(false);
  publishAppSurface(null);
});

it("keeps collapsed chrome across republishes of the same interactive app", () => {
  publishAppSurface(browser);
  setAppSurfaceChromeCollapsed(true);
  publishAppSurface({ ...browser, latestReply: "Done" });
  expect(getAppSurfaceChromeCollapsed()).toBe(true);
});

it("restores the chrome on app switch, chat drawer open, overlay open, and surface withdrawal", () => {
  publishAppSurface(browser);
  setAppSurfaceChromeCollapsed(true);
  publishAppSurface({ ...browser, baseUrl: "https://labs.agent-native.com/mail-2" });
  expect(getAppSurfaceChromeCollapsed()).toBe(false);

  publishAppSurface(browser);
  setAppSurfaceChromeCollapsed(true);
  publishAppSurface({ ...browser, interactive: false });
  expect(getAppSurfaceChromeCollapsed()).toBe(false);

  publishAppSurface(browser);
  setAppSurfaceChromeCollapsed(true);
  setAppSurfaceOverlayOpen(true);
  expect(getAppSurfaceChromeCollapsed()).toBe(false);
  setAppSurfaceOverlayOpen(false);

  setAppSurfaceChromeCollapsed(true);
  publishAppSurface(null);
  expect(getAppSurfaceChromeCollapsed()).toBe(false);
});

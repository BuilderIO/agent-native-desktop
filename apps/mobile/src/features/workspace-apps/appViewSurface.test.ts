import { afterEach, expect, it } from "vite-plus/test";

import {
  getAppSurfaceChromeCollapsed,
  getAppBackgroundColor,
  publishAppSurface,
  setAppBackgroundColor,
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

it("keeps the prior app surface until sampling completes and caches settled colors per appearance", () => {
  const baseUrl = "https://labs.agent-native.com/mail-color-settle-test";
  setAppBackgroundColor(baseUrl, "rgb(33, 33, 33)", "dark");
  expect(getAppBackgroundColor(baseUrl, "dark")).toBe("rgb(33, 33, 33)");
  expect(getAppBackgroundColor(baseUrl, "light")).toBeNull();

  // The WebView sampler writes only after its stylesheet/frame settle promise resolves.
  // Until that call, the cached host surface stays available across another app open.
  setAppBackgroundColor(baseUrl, "rgb(10, 10, 10)", "dark");
  expect(getAppBackgroundColor(baseUrl, "dark")).toBe("rgb(10, 10, 10)");
  expect(getAppBackgroundColor(baseUrl, "light")).toBeNull();
});

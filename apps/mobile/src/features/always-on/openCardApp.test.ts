import type { ProactiveCard } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const catalog = vi.hoisted(() => ({
  apps: new Map<string, { readonly ready: boolean; readonly baseUrl: string }>(),
}));
const openBrowserAsync = vi.hoisted(() => vi.fn(async (_url: string) => undefined));

vi.mock("expo-web-browser", () => ({ openBrowserAsync }));
vi.mock("../workspace-apps/mobileApps", () => ({
  findCatalogAppById: (appId: string) => catalog.apps.get(appId),
}));

import { openCardApp, resolveCardAppUrl } from "./openCardApp";

function card(app: ProactiveCard["app"]): ProactiveCard {
  return { kind: "app_view", title: "Today", summary: "Three meetings", urgency: "normal", app };
}

beforeEach(() => {
  catalog.apps.clear();
  catalog.apps.set("calendar", { ready: true, baseUrl: "https://calendar.example.test" });
  catalog.apps.set("mail", { ready: false, baseUrl: "https://mail.example.test" });
  openBrowserAsync.mockClear();
});

describe("resolveCardAppUrl", () => {
  it("resolves a card path against the app's own address", () => {
    expect(resolveCardAppUrl(card({ appId: "calendar", path: "/week?date=2026-11-29" }))).toBe(
      "https://calendar.example.test/week?date=2026-11-29",
    );
  });

  it("has no address for a card without an app", () => {
    expect(resolveCardAppUrl(card(undefined))).toBeNull();
  });

  it("refuses a path that could leave the app's origin", () => {
    expect(
      resolveCardAppUrl(card({ appId: "calendar", path: "//evil.example.test/week" })),
    ).toBeNull();
    expect(
      resolveCardAppUrl(card({ appId: "calendar", path: "https://evil.example.test/week" })),
    ).toBeNull();
  });

  it("has no address for an app this build does not list or has not finished setting up", () => {
    expect(resolveCardAppUrl(card({ appId: "notes", path: "/" }))).toBeNull();
    expect(resolveCardAppUrl(card({ appId: "mail", path: "/inbox" }))).toBeNull();
  });
});

describe("openCardApp", () => {
  it("opens the resolved address in the in-app browser", async () => {
    await openCardApp(card({ appId: "calendar", path: "/week" }));
    expect(openBrowserAsync).toHaveBeenCalledExactlyOnceWith("https://calendar.example.test/week");
  });

  it("opens nothing when the card has no safe address", async () => {
    await openCardApp(card({ appId: "calendar", path: "//evil.example.test" }));
    expect(openBrowserAsync).not.toHaveBeenCalled();
  });
});

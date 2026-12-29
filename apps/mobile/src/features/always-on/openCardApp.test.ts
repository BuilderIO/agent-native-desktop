import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ProactiveCard } from "@t3tools/contracts/alwaysOn";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const catalog = vi.hoisted(() => ({
  apps: new Map<
    string,
    {
      readonly app: string;
      readonly name: string;
      readonly ready: boolean;
      readonly baseUrl: string;
    }
  >(),
}));

vi.mock("../workspace-apps/mobileApps", () => ({
  findCatalogAppById: (appId: string) => catalog.apps.get(appId),
}));

import { openCardApp, resolveCardAppUrl } from "./openCardApp";
import { closeCompanion, companionKey, getCompanion } from "../workspace-apps/companionStore";

const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("agent"));
const key = companionKey(thread.environmentId, thread.threadId);

function card(app: ProactiveCard["app"]): ProactiveCard {
  return { kind: "app_view", title: "Today", summary: "Three meetings", urgency: "normal", app };
}

beforeEach(() => {
  catalog.apps.clear();
  catalog.apps.set("calendar", {
    app: "calendar",
    name: "Calendar",
    ready: true,
    baseUrl: "https://calendar.example.test",
  });
  catalog.apps.set("mail", {
    app: "mail",
    name: "Mail",
    ready: false,
    baseUrl: "https://mail.example.test",
  });
  closeCompanion(key);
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
  it("opens the resolved address in the originating chat's app pane", () => {
    openCardApp(card({ appId: "calendar", path: "/week" }), thread);
    expect(getCompanion(key)).toMatchObject({
      app: "calendar",
      url: "https://calendar.example.test/week",
      mode: "app",
    });
  });

  it("opens nothing when the card has no safe address", () => {
    openCardApp(card({ appId: "calendar", path: "//example.test" }), thread);
    expect(getCompanion(key)).toBeNull();
  });
});

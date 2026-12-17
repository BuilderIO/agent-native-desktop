import { expect, it } from "vite-plus/test";
import { appLink, collectionLink, modLink, storeDestination } from "./storeLinks";

it("maps published aliases both ways without exposing private IDs or accepting gated apps", () => {
  const base = "https://www.agent-native.com/apps/";
  expect(appLink("content-2")).toBe(base + "store/docs/");
  expect(storeDestination({ tab: "apps", app: "docs" }).appId).toBe("content-2");
  expect(modLink("agent-inbox")).toBe(base + "?tab=mods&mod=inbox");
  expect(storeDestination({ tab: "mods", mod: "inbox" }).modId).toBe("agent-inbox");
  expect(storeDestination({ tab: "mods", mod: "dbeaver-assistant" })).toMatchObject({
    appId: "dbeaver",
    modId: "dbeaver:assistant",
  });
  expect(appLink("local:private")).toBeUndefined();
  expect(modLink("t3:custom")).toBeUndefined();
  expect(storeDestination({ tab: "apps", app: "skyline" }).appId).toBeUndefined();
  expect(collectionLink("installed", "personal", null)).toBe(base + "?tab=apps");
  expect(collectionLink("apps", "", "development")).toBe(base + "?tab=apps&category=develop");
  expect(collectionLink("mods", "", null, "mail-2")).toBe(base + "?tab=mods&app=mail");
  expect(collectionLink("mods", "", null, "private")).toBe(base + "?tab=mods");
});

it.each(["media", "creative"])("round-trips the %s category separately", (category) => {
  expect(collectionLink("apps", "", category)).toBe(
    "https://www.agent-native.com/apps/?tab=apps&category=" + category,
  );
  expect(storeDestination({ tab: "apps", filter: category, query: "" }).collection).toBe(category);
});

it("copies a global search without the previously selected category", () => {
  expect(collectionLink("apps", " photo & art ", "media")).toBe(
    "https://www.agent-native.com/apps/?tab=apps&q=photo+%26+art",
  );
});

it("opens link-only mods inside their workspace app, keeping shared mentions in Mods", () => {
  for (const [mod, appId] of [
    ["content-promise-checklist", "content-2"],
    ["merge-review-draft-tray", "merge-2"],
  ] as const) {
    expect(storeDestination({ tab: "mods", mod })).toMatchObject({ modId: mod, appId });
  }
  expect(storeDestination({ tab: "mods", mod: "local-assistant-mentions" }).appId).toBeUndefined();
});

it("round-trips the Meetings mod filter without adding an app detail page", () => {
  expect(collectionLink("mods", "tasks", null, "meeting-notes-2")).toBe(
    "https://www.agent-native.com/apps/?tab=mods&app=meetings&q=tasks",
  );
  expect(storeDestination({ tab: "mods", filter: "meetings", query: "tasks" })).toMatchObject({
    filter: "meeting-notes-2",
    query: "tasks",
  });
  expect(appLink("meeting-notes-2")).toBeUndefined();
});

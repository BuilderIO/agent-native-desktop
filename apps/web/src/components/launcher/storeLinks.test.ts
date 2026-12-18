import { expect, it } from "vite-plus/test";
import { STARTER_MODS } from "../onboarding/starterCatalog";
import { appLink, collectionLink, modLink, storeDestination } from "./storeLinks";

it("maps published aliases both ways without exposing private IDs or accepting gated apps", () => {
  const base = "https://www.agent-native.com/apps/";
  expect(appLink("excalidraw")).toBe(base + "store/excalidraw/");
  expect(storeDestination({ tab: "apps", app: "excalidraw" }).appId).toBe("excalidraw");
  expect(modLink("agent-inbox")).toBe(base + "?tab=mods&mod=inbox");
  expect(modLink("excalidraw-slides")).toBe(base + "?tab=mods&mod=excalidraw-slides");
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

it.each([
  ["mail-2", "mail"],
  ["calendar-2", "calendar"],
  ["design", "design"],
  ["clips", "clips"],
])("round-trips the public %s listing and filter", (id, slug) => {
  expect(appLink(id)).toBe("https://www.agent-native.com/apps/store/" + slug + "/");
  expect(storeDestination({ tab: "apps", app: slug }).appId).toBe(id);
  expect(collectionLink("mods", "", null, id)).toBe(
    "https://www.agent-native.com/apps/?tab=mods&app=" + slug,
  );
  expect(storeDestination({ tab: "mods", filter: slug, query: "" }).filter).toBe(id);
});

it.each([
  ["content-2", "docs"],
  ["merge-2", "merge"],
  ["slack-2", "chat"],
  ["tasks-2", "tasks"],
  ["forms-2", "forms"],
  ["meeting-notes-2", "meetings"],
  ["decks-2", "slides"],
  ["decks-2", "decks"],
  ["slides", "slides"],
  ["dispatch", "agent-native"],
  ["future-2", "future"],
])("drops %s from public details and filters, preserving search", (id, slug) => {
  expect(appLink(id)).toBeUndefined();
  expect(storeDestination({ tab: "apps", app: slug }).appId).toBeUndefined();
  expect(collectionLink("mods", "tasks", null, id)).toBe(
    "https://www.agent-native.com/apps/?tab=mods&q=tasks",
  );
  const destination = storeDestination({ tab: "mods", filter: slug, query: "tasks" });
  expect(destination.filter).toBeUndefined();
  expect(destination.query).toBe("tasks");
});

it("only publishes starter mods for the Store's Mail and Calendar listings", () => {
  for (const { id, appCatalogId } of STARTER_MODS) {
    const destination = storeDestination({ tab: "mods", mod: id });
    if (appCatalogId === "mail-2" || appCatalogId === "calendar-2") {
      expect(modLink(id)).toBe("https://www.agent-native.com/apps/?tab=mods&mod=" + id);
      expect(destination.modId).toBe(id);
    } else {
      expect(modLink(id)).toBeUndefined();
      expect(destination.modId).toBeUndefined();
      expect(destination.appId).toBeUndefined();
    }
  }
});

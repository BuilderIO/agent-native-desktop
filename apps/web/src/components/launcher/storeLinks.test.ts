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

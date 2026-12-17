import { expect, it } from "vite-plus/test";
import { readStoreLink } from "./storeLink.ts";

it("accepts only Store detail and browsing links", () => {
  expect(readStoreLink("agentnative-app://store/")).toEqual({ tab: "discover" });
  expect(readStoreLink("agentnative-app://store/app/mail/")).toEqual({ tab: "apps", app: "mail" });
  expect(readStoreLink("agentnative-app://store/mod/simple-sidebar")).toEqual({
    tab: "mods",
    mod: "simple-sidebar",
  });
  expect(readStoreLink("agentnative-app://store/?tab=mods&app=t3&q=side+bar")).toEqual({
    tab: "mods",
    filter: "t3",
    query: "side bar",
  });
  for (const url of [
    "https://store/app/mail",
    "agentnative-app://user@store/app/mail",
    "agentnative-app://store:8080/app/mail",
    "agentnative-app://store/app/mail?install=1",
    "agentnative-app://store/app/mail#run",
    "agentnative-app://store/../app/mail",
    "agentnative-app://store/mod/foo%2Fbar",
    "agentnative-app://store/?tab=mods&tab=apps",
    "agentnative-app://store/?tab=apps&install=true",
    "agentnative-app://store/?tab=mods&app=file%3A%2F%2Fprivate",
    "agentnative-app://store/?tab=apps&q=%0A",
  ])
    expect(readStoreLink(url)).toBeNull();
});

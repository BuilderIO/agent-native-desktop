import { expect, it } from "vite-plus/test";
import {
  appShortcutArgument,
  editorShortcutHref,
  readEditorShortcutHref,
  appShortcutLink,
  readAppShortcutArgument,
  readAppShortcutLink,
} from "./appShortcutLink.ts";

it("round-trips an app URL through the launch argument and the in-app link", () => {
  const href = "https://labs.agent-native.com/mail-2?x=1&y=2";
  expect(readAppShortcutArgument(appShortcutArgument(href))).toBe(href);
  expect(readAppShortcutLink(appShortcutLink(href))).toBe(href);
});

it("ignores anything that is not a web URL for the app", () => {
  expect(readAppShortcutArgument("--launcher-open-app=file:///etc/passwd")).toBeNull();
  expect(readAppShortcutArgument("--launcher-open-t3")).toBeNull();
  expect(readAppShortcutLink("agent-native-shortcut:open?href=javascript%3Aalert(1)")).toBeNull();
  expect(readAppShortcutLink("https://example.com")).toBeNull();
});

it("carries a local Store app by its catalog ID", () => {
  const href = editorShortcutHref("figcraft");
  expect(href).toBe("agentnative-app://open/figcraft");
  expect(readEditorShortcutHref(href)).toBe("figcraft");
  expect(readAppShortcutArgument(appShortcutArgument(href))).toBe(href);
  expect(readAppShortcutLink(appShortcutLink(href))).toBe(href);
  expect(readEditorShortcutHref("https://labs.agent-native.com/mail-2")).toBeNull();
});

it("rejects editor hrefs that are not a plain catalog ID", () => {
  for (const id of ["", "../etc", "Fig Craft", "a/b", "-x", "x".repeat(81)]) {
    expect(readAppShortcutArgument(appShortcutArgument("agentnative-app://open/" + id))).toBeNull();
  }
});

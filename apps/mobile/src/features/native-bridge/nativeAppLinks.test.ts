import { expect, it } from "vite-plus/test";
import { parseNativeAppLink } from "./nativeAppLinks";

it("restores only catalog apps from activity links targeting an environment and thread", () => {
  const link = (target: string, path = "/threads/env-1/thread-1") =>
    `${path}?nativeApp=${encodeURIComponent(target)}`;
  expect(
    parseNativeAppLink(link("https://labs.agent-native.com/meeting-notes-2/recordings/1")),
  ).toMatchObject({
    key: "env-1\u0000thread-1",
    url: "https://labs.agent-native.com/meeting-notes-2/recordings/1",
  });
  for (const target of [
    "https://evil.test/meeting-notes-2",
    "https://labs.agent-native.com/meeting-notes-2-evil",
    "https://labs.agent-native.com/unknown-app",
  ]) {
    expect(parseNativeAppLink(link(target))).toBeNull();
  }
  expect(
    parseNativeAppLink(link("https://labs.agent-native.com/meeting-notes-2", "/settings")),
  ).toBeNull();
  expect(parseNativeAppLink("/threads/env/thread")).toBeNull();
});

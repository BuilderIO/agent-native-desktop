import { expect, it } from "vite-plus/test";
import { labsProxyTarget } from "./localPreviewProxy.ts";

it.each([
  [
    "/mail-2/_agent-native/actions/list",
    "https://labs.agent-native.com/mail-2/_agent-native/actions/list",
  ],
  [
    "/mail-2/api/messages?cursor=next",
    "https://labs.agent-native.com/mail-2/api/messages?cursor=next",
  ],
  ["https://evil.test/mail-2", null],
  ["//evil.test/mail-2", null],
  ["/mail-2/../../evil", null],
  ["/mail-2/%2e%2e/social", null],
  ["/social/_agent-native/actions/send", null],
  ["/mail-2\\evil", null],
])("allows only this app on Labs: %s", (path, expected) => {
  expect(labsProxyTarget(path, "mail-2")).toBe(expected);
});

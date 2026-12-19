import { expect, it } from "vite-plus/test";
import { isLocalPreviewAsset } from "@t3tools/shared/preview";
import { labsProxyTarget, labsProxyRedirect } from "./localPreviewProxy.ts";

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

it.each([
  "/_agent-native/actions/get-mod-data?modId=pin&collection=items&itemId=logo.png",
  "/api/messages/attachment.svg?inline=1",
  "/mcp/files/notes.js",
  "/api/files/demo.wasm",
  "/_agent-native/files/model.tflite",
  "/inbox?search=avatar.png",
])("keeps a hosted request on Labs even when it looks like a client asset: %s", (path) => {
  expect(isLocalPreviewAsset(path)).toBe(false);
});

it.each([
  "/@vite/client",
  "/app/routes/inbox.tsx?t=1",
  "/theme.css?direct",
  "/icons/mail.svg",
  "/mediapipe/wasm/vision_wasm_internal.js",
  "/mediapipe/wasm/vision_wasm_internal.wasm",
  "/mediapipe/selfie_segmenter.tflite",
])("loads the edited frontend locally: %s", (path) => {
  expect(isLocalPreviewAsset(path)).toBe(true);
});

it.each([
  ["/sign-in?c=return", "https://labs.agent-native.com/decks-2/sign-in?c=return"],
  ["/decks-2/sign-in", "https://labs.agent-native.com/decks-2/sign-in"],
  ["./next", "/decks-2/next"],
  ["/decks-2/editor?q=1#slide", "/decks-2/editor?q=1#slide"],
  ["/mail-2/inbox", null],
  ["//example.org/sign-in", null],
  ["https://user@labs.agent-native.com/sign-in", null],
  ["https://[", null],
])("keeps sign-in on Labs and edited pages on this app: %s", (location, expected) => {
  expect(
    labsProxyRedirect(location!, "https://labs.agent-native.com/decks-2/start", "decks-2"),
  ).toBe(expected);
});

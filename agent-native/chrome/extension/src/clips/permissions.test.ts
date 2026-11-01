import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { requestAccessFromGesture } from "./permissions.ts";

NodeTest.test(
  "requests capture and hosts, registers persistent script, injects current tab",
  async () => {
    const calls: unknown[] = [];
    (globalThis as any).chrome = {
      permissions: {
        request: async (value: unknown) => {
          calls.push(value);
          return true;
        },
      },
      scripting: {
        getRegisteredContentScripts: async () => [],
        registerContentScripts: async (value: unknown) => calls.push(value),
        executeScript: async (value: unknown) => calls.push(value),
      },
    };
    await requestAccessFromGesture(["http://*/*", "https://*/*"], "clips.js", 12);
    NodeAssert.deepEqual(calls[0], {
      permissions: ["tabCapture"],
      origins: ["http://*/*", "https://*/*"],
    });
    NodeAssert.deepEqual(calls[1], [
      {
        id: "clips-recorder",
        matches: ["http://*/*", "https://*/*"],
        js: ["clips.js"],
        persistAcrossSessions: true,
        runAt: "document_start",
      },
    ]);
    NodeAssert.deepEqual(calls[2], { target: { tabId: 12 }, files: ["clips.js"] });
  },
);

NodeTest.test("denied permission never registers or injects a recorder", async () => {
  let injected = false;
  (globalThis as any).chrome = {
    permissions: { request: async () => false },
    scripting: {
      registerContentScripts: async () => {
        injected = true;
      },
    },
  };
  await NodeAssert.rejects(
    requestAccessFromGesture(["https://workspace.example/*"], "clips-content.js", 1),
    /denied/,
  );
  NodeAssert.equal(injected, false);
});

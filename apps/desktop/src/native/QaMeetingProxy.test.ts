import * as NodeAssert from "node:assert/strict";
import { it } from "vite-plus/test";
import type { Session } from "electron";
import { createQaMeetingProxy, qaMeetingOrigin } from "./QaMeetingProxy.ts";

const profile = "--agent-native-proof-profile=qa-local-meetings";
const flag = "--agent-native-qa-meeting-origin=";
const local = "http://127.0.0.1:18103";
const hosted = "https://labs.agent-native.com/meeting-notes-2";

it("only an unpackaged QA proof profile can select the loopback origin", () => {
  NodeAssert.equal(qaMeetingOrigin([profile, flag + local], true), undefined);
  NodeAssert.equal(qaMeetingOrigin([flag + local], false), undefined);
  NodeAssert.equal(qaMeetingOrigin([profile], false), undefined);
  NodeAssert.equal(qaMeetingOrigin([profile, flag + local], false)?.origin, local);
});

it("QA origin rejects remote destinations and URL credentials", () => {
  for (const url of [
    "http://example.com:18103",
    "http://secret@127.0.0.1:18103",
    local + "/path",
  ]) {
    NodeAssert.throws(() => qaMeetingOrigin([profile, flag + url], false), /loopback/);
  }
});

it("only hosted Meeting Notes requests reach loopback and session ownership is unchanged", async () => {
  let handler: ((request: Request) => Promise<Response>) | undefined;
  let removed = false;
  let forwarded = 0;
  const session = {
    protocol: {
      handle(scheme: string, callback: typeof handler) {
        NodeAssert.equal(scheme, "https");
        NodeAssert.equal(handler, undefined);
        handler = callback;
      },
      unhandle(scheme: string) {
        NodeAssert.equal(scheme, "https");
        removed = true;
      },
    },
  } as unknown as Session;
  const proxy = createQaMeetingProxy(hosted, new URL(local), async (url, init) => {
    forwarded++;
    NodeAssert.equal(url, local + "/meeting-notes-2/_agent-native/auth/session");
    NodeAssert.equal(init.redirect, "manual");
    NodeAssert.equal(new Headers(init.headers).get("cookie"), "qa=test");
    NodeAssert.equal(new Headers(init.headers).get("origin"), local);
    NodeAssert.equal(new TextDecoder().decode(init.body as ArrayBuffer), "payload");
    return new Response(null, { status: 302, headers: { location: "/meeting-notes-2/home" } });
  });
  proxy.attach(session);
  proxy.attach(session);
  NodeAssert.ok(handler);
  NodeAssert.equal(
    (await handler(new Request("https://labs.agent-native.com/calendar-2"))).status,
    403,
  );
  const response = await handler(
    new Request(hosted + "/_agent-native/auth/session", {
      method: "POST",
      headers: { cookie: "qa=test", origin: new URL(hosted).origin },
      body: "payload",
    }),
  );
  NodeAssert.equal(response.headers.get("location"), hosted + "/home");
  NodeAssert.equal(forwarded, 1);
  proxy.dispose();
  NodeAssert.equal(removed, true);
});

it("prefixed assets stay under the Meeting Notes base and external redirects fail closed", async () => {
  let handler: ((request: Request) => Promise<Response>) | undefined;
  const session = {
    protocol: {
      handle(_scheme: string, callback: typeof handler) {
        handler = callback;
      },
    },
  } as unknown as Session;
  const proxy = createQaMeetingProxy(hosted, new URL(local), async (url, init) => {
    NodeAssert.equal(url, local + "/meeting-notes-2/assets/client.js");
    NodeAssert.equal(new Headers(init.headers).get("referer"), local + "/meeting-notes-2/home");
    return new Response(null, {
      status: 302,
      headers: { location: "https://example.com/asset" },
    });
  });
  proxy.attach(session);
  NodeAssert.ok(handler);
  NodeAssert.equal(
    (await handler(new Request("https://labs.agent-native.com/assets/client.js"))).status,
    403,
  );
  NodeAssert.equal(
    (
      await handler(
        new Request(hosted + "/assets/client.js", {
          headers: { referer: hosted + "/home" },
        }),
      )
    ).status,
    502,
  );
});

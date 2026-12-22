// oxlint-disable effecttsgo/node-builtin-import -- Create temporary macOS bundle fixtures for the real plist reader.

import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodePath from "node:path";
import * as NodeAssert from "node:assert/strict";
import { it } from "vite-plus/test";
import type { CookiesSetDetails, Session } from "electron";
import { createQaMeetingProxy, isNativeProofBundle, qaMeetingOrigin } from "./QaMeetingProxy.ts";

const profile = "--agent-native-proof-profile=qa-local-meetings";
const flag = "--agent-native-qa-meeting-origin=";
const local = "http://127.0.0.1:18103";
const hosted = "https://labs.agent-native.com/meeting-notes-2";

it("only an unpackaged app or native proof bundle with a QA profile can select loopback", () => {
  NodeAssert.equal(qaMeetingOrigin([profile, flag + local], true, false), undefined);
  NodeAssert.equal(qaMeetingOrigin([profile, flag + local], true, true)?.origin, local);
  NodeAssert.equal(qaMeetingOrigin([flag + local], true, true), undefined);
  NodeAssert.equal(qaMeetingOrigin([profile], true, true), undefined);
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
  const saved: CookiesSetDetails[] = [];
  const session = {
    cookies: {
      async get(filter: { url: string }) {
        NodeAssert.equal(filter.url, hosted + "/_agent-native/auth/session");
        return [
          { name: "qa", value: "old" },
          { name: "meeting", value: "local" },
        ];
      },
      async set(cookie: CookiesSetDetails) {
        saved.push(cookie);
      },
    },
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
    NodeAssert.equal(new Headers(init.headers).get("cookie"), "qa=test; meeting=local");
    NodeAssert.equal(new Headers(init.headers).get("origin"), local);
    NodeAssert.equal(new TextDecoder().decode(init.body as ArrayBuffer), "payload");
    const headers = new Headers({ location: "/meeting-notes-2/home" });
    headers.append("set-cookie", "meeting=next; Path=/; Domain=127.0.0.1; HttpOnly; SameSite=None");
    headers.append("set-cookie", "old=; Path=/meeting-notes-2; Max-Age=0");
    return new Response(null, { status: 302, headers });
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
  NodeAssert.equal(response.headers.getSetCookie().length, 0);
  NodeAssert.deepEqual(saved, [
    {
      url: new URL(hosted).origin,
      name: "meeting",
      value: "next",
      path: "/meeting-notes-2",
      secure: true,
      httpOnly: true,
      sameSite: "no_restriction",
    },
    {
      url: new URL(hosted).origin,
      name: "old",
      value: "",
      path: "/meeting-notes-2",
      secure: true,
      httpOnly: false,
      expirationDate: 0,
    },
  ]);
  const backToNotes = await handler(new Request(hosted + "?from=note"));
  NodeAssert.equal(backToNotes.status, 308);
  NodeAssert.equal(backToNotes.headers.get("location"), hosted + "/?from=note");
  const root = new URL("/", hosted);
  const cachedNoteBack = await handler(new Request(new URL("/?from=cached-note", hosted)));
  NodeAssert.equal(cachedNoteBack.status, 308);
  NodeAssert.equal(cachedNoteBack.headers.get("location"), hosted + "/?from=cached-note");
  NodeAssert.equal((await handler(new Request(root, { method: "POST" }))).status, 403);
  NodeAssert.equal((await handler(new Request("https://other.invalid/"))).status, 403);
  NodeAssert.equal(forwarded, 1);
  proxy.dispose();
  NodeAssert.equal(removed, true);
});

it("prefixed assets stay under the Meeting Notes base and external redirects fail closed", async () => {
  let handler: ((request: Request) => Promise<Response>) | undefined;
  const session = {
    cookies: { get: async () => [] },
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

it("the notes list data request reaches loopback with the app session cookies", async () => {
  let handler: ((request: Request) => Promise<Response>) | undefined;
  const session = {
    cookies: {
      // Chromium path-matching: a cookie scoped to the app base never matches "<base>.data".
      get: async ({ url }: { url: string }) =>
        new URL(url).pathname.startsWith("/meeting-notes-2/")
          ? [{ name: "meeting", value: "local" }]
          : [],
    },
    protocol: {
      handle(_scheme: string, callback: typeof handler) {
        handler = callback;
      },
    },
  } as unknown as Session;
  const proxy = createQaMeetingProxy(hosted, new URL(local), async (url, init) => {
    NodeAssert.equal(url, local + "/meeting-notes-2.data?_routes=root");
    NodeAssert.equal(new Headers(init.headers).get("cookie"), "meeting=local");
    return new Response("list");
  });
  proxy.attach(session);
  NodeAssert.ok(handler);
  // React Router fetches this for <Link to="/"> (Back to notes) under the app basename.
  const list = await handler(new Request(hosted + ".data?_routes=root"));
  NodeAssert.equal(list.status, 200);
  NodeAssert.equal(await list.text(), "list");
  NodeAssert.equal((await handler(new Request(hosted + ".database"))).status, 403);
});

it.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "recognizes only the native proof bundle identifier",
  async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "qa-meeting-bundle-"));
    const contents = NodePath.join(root, "Agent-Native.app", "Contents");
    const executable = NodePath.join(contents, "MacOS", "Agent-Native");
    const plist = NodePath.join(contents, "Info.plist");
    try {
      await NodeFSP.mkdir(NodePath.dirname(executable), { recursive: true });
      NodeAssert.equal(await isNativeProofBundle("darwin", executable), false);
      await NodeFSP.writeFile(plist, "invalid plist");
      NodeAssert.equal(await isNativeProofBundle("darwin", executable), false);
      for (const [id, expected] of [
        ["com.agentnative.app", false],
        ["com.agentnative.nativeproof", true],
      ] as const) {
        await NodeFSP.writeFile(
          plist,
          `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`,
        );
        NodeAssert.equal(await isNativeProofBundle("darwin", executable), expected);
      }
      NodeAssert.equal(await isNativeProofBundle("linux", executable), false);
    } finally {
      await NodeFSP.rm(root, { recursive: true });
    }
  },
);

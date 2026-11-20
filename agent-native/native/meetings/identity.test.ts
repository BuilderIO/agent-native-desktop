import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import {
  readMeetingIdentity,
  MeetingIdentityRevokedError,
  MeetingIdentityUnavailableError,
} from "./identity.ts";
const origin = "https://example.invalid";
NodeTest.test("authenticated identity and explicit signout", async () => {
  let init: RequestInit | undefined;
  const signed = {
    fetch: async (_url: string, options?: RequestInit) => {
      init = options;
      return Response.json({ email: "a@example.invalid", userId: "user", orgId: "org" });
    },
  };
  NodeAssert.equal(await readMeetingIdentity(signed, origin), JSON.stringify(["user", "org"]));
  NodeAssert.equal(init?.credentials, "include");
  NodeAssert.equal(init?.redirect, "error");
  NodeAssert.equal(init?.cache, "no-store");
  for (const response of [
    new Response(null, { status: 401 }),
    new Response(null, { status: 403 }),
    Response.json(null),
    Response.json({ email: null }),
  ])
    await NodeAssert.rejects(
      readMeetingIdentity({ fetch: async () => response }, origin),
      MeetingIdentityRevokedError,
    );
});
NodeTest.test("service failure and malformed response are unavailable", async () => {
  for (const fetch of [
    async () => new Response(null, { status: 503 }),
    async () => {
      throw new Error("network");
    },
    async () => new Response("{", { status: 200 }),
    async () => Response.json("bad"),
  ])
    await NodeAssert.rejects(
      readMeetingIdentity({ fetch }, origin),
      MeetingIdentityUnavailableError,
    );
});
NodeTest.test("explicit abort is revoked", async () => {
  const controller = new AbortController();
  controller.abort();
  await NodeAssert.rejects(
    readMeetingIdentity(
      {
        fetch: async () => {
          throw new Error("abort");
        },
      },
      origin,
      controller.signal,
    ),
    MeetingIdentityRevokedError,
  );
});
NodeTest.test("timeout abort is unavailable rather than revoked", async () => {
  const controller = new AbortController();
  controller.abort(new DOMException("Timed out", "TimeoutError"));
  await NodeAssert.rejects(
    readMeetingIdentity(
      {
        fetch: async () => {
          throw new Error("abort");
        },
      },
      origin,
      controller.signal,
    ),
    MeetingIdentityUnavailableError,
  );
});

import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createCalendarSessionFetch } from "./session.ts";
import type { VoiceSession } from "../dictation/flow.ts";

NodeTest.test(
  "session fetch pins account and organization and invalidates changed sessions",
  async () => {
    for (const changed of ["account", "org", "session", "signed-out"]) {
      let account = "one@example.test";
      let org = "org-one";
      let invalidations = 0;
      const paths: string[] = [];
      let signedIn = true;
      const session: VoiceSession = {
        fetch: async (url) => {
          paths.push(new URL(url).pathname);
          return new URL(url).pathname === "/_agent-native/auth/session"
            ? Response.json(signedIn ? { email: account, orgId: org } : {}, {
                status: signedIn ? 200 : 401,
              })
            : Response.json({ events: [] });
        },
      };
      let current = session;
      const fetch = createCalendarSessionFetch({
        session: () => current,
        origin: "https://calendar.example",
        invalidate: () => {
          invalidations++;
        },
      });
      await fetch("/_agent-native/actions/list-events?from=2026-01-01&to=2026-01-02");
      NodeAssert.deepEqual(paths, [
        "/_agent-native/auth/session",
        "/_agent-native/actions/list-events",
        "/_agent-native/auth/session",
      ]);
      if (changed === "account") account = "two@example.test";
      if (changed === "org") org = "org-two";
      if (changed === "session") current = { fetch: session.fetch };
      if (changed === "signed-out") signedIn = false;
      await NodeAssert.rejects(
        fetch("/_agent-native/actions/list-events"),
        /session changed or expired/,
      );
      NodeAssert.equal(invalidations, 1);
      await NodeAssert.rejects(fetch("/_agent-native/actions/list-events"));
      NodeAssert.equal(invalidations, 1);
    }
  },
);

NodeTest.test("session change during event read discards its response", async () => {
  let org = "one";
  let invalidations = 0;
  const session: VoiceSession = {
    fetch: async (url) => {
      if (new URL(url).pathname === "/_agent-native/auth/session")
        return Response.json({ email: "one@example.test", orgId: org });
      org = "two";
      return Response.json({ events: [{ id: "private" }] });
    },
  };
  const fetch = createCalendarSessionFetch({
    session: () => session,
    origin: "https://calendar.example",
    invalidate: () => {
      invalidations++;
    },
  });
  await NodeAssert.rejects(
    fetch("/_agent-native/actions/list-events"),
    /session changed or expired/,
  );
  NodeAssert.equal(invalidations, 1);
});

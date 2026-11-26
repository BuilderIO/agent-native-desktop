import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { meetingAppJoinLink, openMeetingJoinLink } from "./join-link.ts";

// The reference builds the client's own join URL from a Zoom address before handing anything to the system
// (main index.js 158542-158549): `zoommtg://zoom.us/join?confno=<id>&pwd=<pwd>`, other fields passed through.
NodeTest.test("a Zoom address becomes the installed client's join link", () => {
  NodeAssert.equal(
    meetingAppJoinLink("https://us02web.zoom.us/j/1234567890?pwd=secret"),
    "zoommtg://zoom.us/join?confno=1234567890&pwd=secret",
  );
  NodeAssert.equal(
    meetingAppJoinLink("https://zoom.us/j/123456789?pwd=a%20b&uname=Steve&x=1"),
    "zoommtg://zoom.us/join?confno=123456789&pwd=a+b&x=1",
  );
  NodeAssert.equal(
    meetingAppJoinLink("https://acme.zoom.us/w/12345678901"),
    "zoommtg://zoom.us/join?confno=12345678901",
  );
});

NodeTest.test("anything that is not a Zoom meeting address is left to the system", () => {
  for (const url of [
    "https://meet.google.com/abc-defg-hij",
    "https://teams.microsoft.com/l/meetup-join/xyz",
    "https://us02web.zoom.us/rec/1234567890",
    "https://us02web.zoom.us/j/not-a-number",
    "https://zoom.us.evil.example/j/1234567890",
    "https://user:pass@zoom.us/j/1234567890",
    "http://zoom.us/j/1234567890",
    "javascript:alert(1)",
    "not a url",
  ])
    NodeAssert.equal(meetingAppJoinLink(url), undefined, url);
});

// The reference only hands over the client's own URL when the client is installed; otherwise it opens the
// plain address (main index.js 158766-158774).
NodeTest.test("the client's link is only used when the client is installed", async (t) => {
  const { meetingAppInstalled, resetMeetingAppInstalled } = await import("./join-link.ts");
  resetMeetingAppInstalled();
  const asked: string[][] = [];
  const probe = async (command: string, args: string[]) => {
    asked.push([command, ...args]);
    return false;
  };
  NodeAssert.equal(await meetingAppInstalled(probe), false);
  NodeAssert.deepEqual(asked, [["/usr/bin/open", "-Ra", "Zoom"]]);
  // A second ask within the window is answered from the cache, not by another process.
  NodeAssert.equal(await meetingAppInstalled(probe), false);
  NodeAssert.equal(asked.length, 1);
  resetMeetingAppInstalled();
  t.diagnostic("installed probe cached");
});

NodeTest.test(
  "native launch checks the offer and capture after the installed client probe",
  async () => {
    const url = new URL("https://us02web.zoom.us/j/1234567890");
    for (const invalidation of ["account", "capture", undefined]) {
      const installed = Promise.withResolvers<boolean>();
      let authorized = true;
      let canLaunch = true;
      const opened: string[] = [];
      const launch = openMeetingJoinLink(url, {
        installed: () => installed.promise,
        authorize: async () => {
          if (!authorized) throw new Error("Account changed");
        },
        canLaunch: () => canLaunch,
        open: (href) => {
          opened.push(href);
        },
      });
      if (invalidation === "account") authorized = false;
      if (invalidation === "capture") canLaunch = false;
      installed.resolve(true);
      if (invalidation) {
        await NodeAssert.rejects(launch, /Account changed|Meeting notice expired/);
        NodeAssert.deepEqual(opened, []);
      } else {
        await launch;
        NodeAssert.deepEqual(opened, ["zoommtg://zoom.us/join?confno=1234567890"]);
      }
    }
  },
);

NodeTest.test(
  "falls back to HTTPS after installed launch fails and propagates final failure",
  async () => {
    const url = new URL("https://us02web.zoom.us/j/1234567890");
    const client = meetingAppJoinLink(url.href)!;
    const offline = new Error("Web launcher unavailable");
    for (const outcome of ["fallback", "failed", "stale"]) {
      const requests: string[] = [];
      let current = true;
      const launch = openMeetingJoinLink(url, {
        installed: async () => true,
        authorize: async () => {},
        canLaunch: () => current,
        open: async (href) => {
          requests.push(href);
          if (href === client) {
            current = outcome !== "stale";
            throw new Error("Installed client unavailable");
          }
          if (outcome === "failed") throw offline;
        },
      });
      if (outcome === "failed") await NodeAssert.rejects(launch, (error) => error === offline);
      else if (outcome === "stale") await NodeAssert.rejects(launch, /notice expired/);
      else await launch;
      NodeAssert.deepEqual(requests, outcome === "stale" ? [client] : [client, url.href]);
    }
  },
);

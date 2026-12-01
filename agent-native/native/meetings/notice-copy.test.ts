import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { renderMeetingSurface } from "./surface-components.ts";

const base = {
  kind: "notice" as const,
  title: "Meeting detected",
  links: [
    ["start", "Join Meeting"],
    ["dismiss", "Dismiss notification"],
  ] as [string, string][],
  canSubmit: false,
  prompt: "",
  failed: false,
  version: 1,
  expanded: false,
  recording: false,
  pendingFinish: false,
  noticePhase: "started" as const,
  noticeJoinApp: "Meeting",
  noticeCanJoin: true,
  noticeCalendar: true,
};
NodeTest.test("join notice uses compact Join X with & take notes subtitle", () => {
  const html = renderMeetingSurface(base);
  NodeAssert.match(html, />Join Meeting</);
  NodeAssert.match(html, />&amp; take notes</);
  NodeAssert.doesNotMatch(html, />Take notes</);
});
NodeTest.test("detected call with join link uses compact Join Zoom with Zoom badge", () => {
  const html = renderMeetingSurface({
    ...base,
    noticeCalendar: false,
    links: [
      ["start", "Join Zoom"],
      ["dismiss", "Dismiss notification"],
    ],
  });
  NodeAssert.match(html, />Join Zoom</);
  NodeAssert.match(html, />&amp; take notes</);
  NodeAssert.match(html, /notice-app-badge zoom/);
});
NodeTest.test("no link keeps the take-notes action and no & take notes subtitle", () => {
  const html = renderMeetingSurface({
    ...base,
    noticeJoinApp: undefined,
    noticeCanJoin: false,
    links: [
      ["start", "Take notes"],
      ["dismiss", "Dismiss notification"],
    ],
  });
  NodeAssert.match(html, />Take notes</);
  NodeAssert.doesNotMatch(html, /&amp; take notes/);
});
NodeTest.test("runtime PNG is displayed; external and non-image input never loads", () => {
  const html = renderMeetingSurface({ ...base, noticeAppIcon: "data:image/png;base64,AAAA" });
  NodeAssert.match(html, /<img[^>]+src="data:image\/png;base64,AAAA"/);
  NodeAssert.match(html, /img-src data:/);
  for (const value of [
    "https://invalid.example/icon.png",
    "file:///private/icon",
    "data:image/svg+xml,test",
  ]) {
    NodeAssert.doesNotMatch(renderMeetingSurface({ ...base, noticeAppIcon: value }), /<img/);
  }
});

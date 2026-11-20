import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { renderMeetingSurface } from "./surface-components.ts";

const base = {
  kind: "notice" as const,
  title: "Meeting detected",
  links: [
    ["start", "Launch Meeting and take notes"],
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
NodeTest.test("join notice uses Launch X and take notes without redundant subtitle", () => {
  const html = renderMeetingSurface(base);
  NodeAssert.match(html, />Launch Meeting and take notes</);
  NodeAssert.doesNotMatch(html, /&amp; open Meeting Notes/);
  NodeAssert.doesNotMatch(html, />Take notes</);
});
NodeTest.test("detected call with join link uses Launch X and take notes", () => {
  const html = renderMeetingSurface({
    ...base,
    noticeCalendar: false,
    links: [
      ["start", "Launch Zoom and take notes"],
      ["dismiss", "Dismiss notification"],
    ],
  });
  NodeAssert.match(html, />Launch Zoom and take notes</);
  NodeAssert.doesNotMatch(html, /open Meeting Notes/);
});
NodeTest.test("no link keeps the take-notes action and no open subtitle", () => {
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
  NodeAssert.doesNotMatch(html, /open Meeting Notes/);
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

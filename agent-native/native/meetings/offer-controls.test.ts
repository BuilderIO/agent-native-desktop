import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { renderMeetingSurface } from "./surface-components.ts";

const base = {
  kind: "offer" as const,
  title: "",
  links: [
    ["start", "Take notes"],
    ["dismiss", "Not now"],
  ] as [string, string][],
  canSubmit: false,
  prompt: "",
  failed: false,
  version: 7,
  expanded: false,
  recording: false,
  pendingFinish: false,
  noticePhase: "started" as const,
};
for (const [title, actionLabel, expectedLabel] of [
  ["", "Take notes", "Start"],
  ["QA test meeting", "Take notes", "Take notes"],
  ["QA Zoom call", "Launch Zoom and take notes", "Launch Zoom and take notes"],
] as const) {
  NodeTest.test(`compact offer exposes native buttons with visible names: ${expectedLabel}`, () => {
    const html = renderMeetingSurface({
      ...base,
      title,
      links: [
        ["start", actionLabel],
        ["dismiss", "Not now"],
      ],
    });
    NodeAssert.match(
      html,
      new RegExp(
        `<button[^>]*type="submit"[^>]*class="offer-start"[^>]*>${expectedLabel}</button>`,
      ),
    );
    NodeAssert.match(
      html,
      /<button[^>]*type="submit"[^>]*class="offer-dismiss"[^>]*>Not now<\/button>/,
    );
    NodeAssert.match(
      html,
      /<form[^>]*action="meeting-action:\/\/offer\/7\/start"[^>]*method="get"/,
    );
    NodeAssert.match(
      html,
      /<form[^>]*action="meeting-action:\/\/offer\/7\/dismiss"[^>]*method="get"/,
    );
    NodeAssert.doesNotMatch(html, /<a\b/);
    NodeAssert.doesNotMatch(html, /<button[^>]*aria-label=/);
  });
}

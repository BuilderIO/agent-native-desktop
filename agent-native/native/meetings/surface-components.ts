import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  IconNotes,
  IconX,
  IconChevronRight,
  IconPlayerStop,
  IconRotateClockwise,
  IconMessageCircle,
  IconArrowUp,
} from "@tabler/icons-react";
import type { LiveMeetingNote } from "./live-note.ts";
import { surfaceStyles } from "./surface-styles.ts";

export type SurfaceKind = "dock" | "notice" | "quick" | "corner" | "transcript" | "offer";
type Action = [string, string];
type Props = {
  kind: SurfaceKind;
  title: string;
  links: Action[];
  canSubmit: boolean;
  prompt: string;
  failed: boolean;
  version: number;
  liveNote?: LiveMeetingNote | undefined;
  expanded: boolean;
  recording: boolean;
  pendingFinish: boolean;
  offerConsent?: boolean;
  noticePhase: "upcoming" | "started" | "ended";
  noticeBody?: string | undefined;
  noticeCalendar?: boolean | undefined;
};
function ActionLink({
  action,
  prefix,
  children,
  className = "",
}: {
  action: Action;
  prefix: string;
  children?: ReactNode;
  className?: string;
}) {
  return h(
    "a",
    { href: prefix + action[0], className, title: action[1], "aria-label": action[1] },
    children ?? action[1],
  );
}
function Transcript({
  note,
  pendingFinish,
}: {
  note?: LiveMeetingNote | undefined;
  pendingFinish: boolean;
}) {
  const message =
    note?.phase === "unavailable"
      ? "Transcript unavailable. Open the note or wait for retry."
      : note?.phase === "loading"
        ? "Loading transcript…"
        : pendingFinish
          ? "Recording stopped. Retry finishing to save the note."
          : "Transcript will appear here";
  return h(
    "div",
    { className: "transcript", role: "log", "aria-label": "Live transcript" },
    note?.phase === "ready" && note.segments.length
      ? note.segments.map((segment, index) =>
          h(
            "p",
            { className: "segment", key: index },
            segment.speaker ? h("b", null, segment.speaker) : null,
            segment.content,
          ),
        )
      : h("p", { className: "empty", role: "status" }, message),
  );
}
function TranscriptBubbles({ note }: { note?: LiveMeetingNote | undefined }) {
  return h(
    "div",
    { className: "bubble-viewport", role: "log", "aria-label": "Live transcript" },
    note?.phase === "ready" && note.segments.length
      ? note.segments.map((segment, index) =>
          h(
            "div",
            {
              className: `bubble-row ${segment.source === "microphone" ? "self" : "other"}`,
              key: index,
            },
            segment.speaker ? h("span", { className: "bubble-speaker" }, segment.speaker) : null,
            h("p", { className: "speech-bubble" }, segment.content),
          ),
        )
      : h(
          "div",
          { className: "bubble-empty", role: "status" },
          h(
            "p",
            null,
            note?.phase === "unavailable"
              ? "Transcript unavailable. Open the note or wait for retry."
              : note?.phase === "loading"
                ? "Transcript starting…"
                : "Transcript on…",
          ),
          note?.phase === "ready"
            ? h("p", { className: "sample" }, "Try saying “Hello Meeting Notes”")
            : null,
        ),
  );
}
function MeetingOffer(props: Props & { prefix: string }) {
  const title = props.title.trim();
  const start = props.links.find(([id]) => id === "start");
  const dismiss = props.links.find(([id]) => id === "dismiss");
  const label = title ? "Take notes" : "Start";
  return h(
    "section",
    {
      className: `offer-card${title ? " titled" : ""}${props.offerConsent ? " consenting" : ""}`,
      "aria-label": title || "Take notes",
    },
    h(
      "div",
      { className: "offer-mark", "aria-hidden": true },
      h(IconNotes, { size: 16, stroke: 1.7 }),
    ),
    h(
      "div",
      { className: "offer-details" },
      h("p", { className: "offer-title", title: title || undefined }, title || "Take notes"),
      h(
        "div",
        { className: "offer-actions" },
        start
          ? h(ActionLink, { action: start, prefix: props.prefix, className: "offer-start" }, label)
          : h("span", { className: "offer-start" }, label),
        dismiss
          ? h(
              ActionLink,
              { action: dismiss, prefix: props.prefix, className: "offer-dismiss" },
              "Not now",
            )
          : h("span", { className: "offer-dismiss" }, "Not now"),
      ),
    ),
    props.offerConsent
      ? h(
          "div",
          { className: "offer-consent", role: "status" },
          h("span", { className: "recording-bars", "aria-hidden": true }, h("i"), h("i"), h("i")),
          h("p", null, "Always get consent when transcribing others"),
        )
      : null,
  );
}
function MeetingNotice(props: Props & { prefix: string }) {
  const phase = { upcoming: "Starting soon", started: "Meeting detected", ended: "Meeting ended" }[
    props.noticePhase
  ];
  // The original's notice body is the meeting's time range, not a status word:
  // notification chunk main:157803/162782/163102 use `timeOnly(start) - timeOnly(end)`.
  // The phase stays for the timer and label; the body is the caller's range when known.
  const body = props.noticeBody ?? phase;
  // The original shows the calendar colour rail for a calendar event and a dashed
  // hairline rail otherwise (notification chunk 1130-1139).
  const mark = props.noticeCalendar === false ? "notice-mark dashed" : "notice-mark";
  const primaryAction = props.links[0]!;
  const label =
    primaryAction[0] === "start"
      ? "Take notes"
      : primaryAction[0] === "notes"
        ? "Open note"
        : "Finish";
  // The original's primary is a two-line action: the verb and "& open <app>"
  // (notification chunk main:1124-1145). Ours opens the note; a finish has no second line.
  // The original hides the second line for a mic-app (impromptu) notice:
  // `M && !e?.isTriggeredFromMicApps` (notification chunk 1183).
  const sublabel =
    primaryAction[0] === "stop" || props.noticeCalendar === false ? null : "& open note";
  return h(
    "section",
    { className: "notice-card", "aria-label": phase },
    // The original's notice card leads with a thin calendar-colour rail, not a logo tile
    // (notification chunk main:1088: `mr-2.5 h-9 w-1 rounded-full`, dashed when no calendar).
    h("span", { className: mark, "aria-hidden": true }),
    h("div", { className: "notice-copy" }, h("strong", null, props.title), h("p", null, body)),
    h(
      ActionLink,
      { action: primaryAction, prefix: props.prefix, className: "primary" },
      h(IconNotes, { size: 24, stroke: 1.7 }),
      h(
        "span",
        { className: "primary-copy" },
        h("span", null, label),
        sublabel ? h("span", { className: "primary-sub" }, sublabel) : null,
      ),
    ),
    h(
      ActionLink,
      { action: props.links[1]!, prefix: props.prefix, className: "dismiss" },
      h(IconX, { size: 14 }),
    ),
  );
}
function RecordingPill(props: Props & { prefix: string }) {
  const toggle = props.links.find(([id]) => id === "transcript");
  const openNote = props.links.find(([id]) => id === "notes");
  const finish = props.links.find(([id]) => id === "stop");
  const status = props.pendingFinish
    ? "Finishing needs a retry"
    : props.recording
      ? "Recording"
      : "Meeting Notes";
  if (props.kind === "dock" && !props.pendingFinish)
    return h(
      "nav",
      { className: "recording-pill", "aria-label": status },
      openNote
        ? h(
            ActionLink,
            { action: openNote, prefix: props.prefix, className: "pill-note" },
            h(IconNotes, { size: 16, stroke: 1.5 }),
          )
        : null,
      openNote
        ? h(
            ActionLink,
            { action: openNote, prefix: props.prefix, className: "pill-transcript" },
            h("span", { className: "recording-bars", "aria-hidden": true }, h("i"), h("i"), h("i")),
          )
        : null,
    );
  if (props.kind === "dock")
    return h(
      "nav",
      { className: "recording-pill recovery", "aria-label": status },
      toggle
        ? h(
            "div",
            { className: "pill-open" },
            openNote
              ? h(
                  ActionLink,
                  { action: openNote, prefix: props.prefix, className: "pill-note" },
                  h(IconNotes, { size: 16, stroke: 1.5 }),
                )
              : null,
            h(
              ActionLink,
              { action: toggle, prefix: props.prefix, className: "pill-transcript" },
              props.pendingFinish
                ? h(IconRotateClockwise, { size: 13 })
                : h("span", { className: "recording-dot", "aria-hidden": true }),
            ),
          )
        : h(
            ActionLink,
            { action: props.links[0]!, prefix: props.prefix, className: "pill-open" },
            h(props.pendingFinish ? IconRotateClockwise : IconNotes, { size: 17 }),
          ),
      h(
        ActionLink,
        { action: finish ?? props.links[1]!, prefix: props.prefix, className: "pill-action" },
        h(
          finish
            ? props.pendingFinish
              ? IconRotateClockwise
              : IconPlayerStop
            : (finish ?? props.links[1]!)[0] === "notes"
              ? IconNotes
              : IconMessageCircle,
          { size: 13 },
        ),
      ),
    );
  if (!props.pendingFinish)
    return h(
      "section",
      { className: "recording-panel bubble-panel", "aria-label": "Live transcript" },
      h(TranscriptBubbles, { note: props.liveNote }),
    );
  return h(
    "section",
    { className: "recording-panel", "aria-label": "Live transcript" },
    h(
      "header",
      null,
      props.pendingFinish
        ? h(IconRotateClockwise, { size: 13 })
        : h("span", { className: "recording-dot", "aria-hidden": true }),
      h("strong", null, props.title),
      toggle
        ? h(
            ActionLink,
            { action: toggle, prefix: props.prefix, className: "collapse" },
            h(IconChevronRight, { size: 16 }),
          )
        : null,
    ),
    h(Transcript, { note: props.liveNote, pendingFinish: props.pendingFinish }),
    h(
      "footer",
      null,
      ...props.links
        .filter(([id]) => id !== "transcript")
        .map((action) =>
          h(ActionLink, {
            key: action[0],
            action,
            prefix: props.prefix,
            className: action[0] === "stop" ? "primary" : "secondary",
          }),
        ),
    ),
  );
}
function QuickChat(props: Props & { prefix: string }) {
  return h(
    "section",
    { className: "quick-panel" },
    props.canSubmit
      ? h(
          "form",
          { className: "quick-form", method: "get", action: props.prefix + "chat" },
          // The original quick chat is a dark pill: a logo circle, a transparent
          // input ("Ask anything...") and a round send icon button (quick-chat chunk 130-137).
          h("div", { className: "quick-mark", "aria-hidden": true }, h(IconNotes, { size: 18 })),
          h(
            "div",
            { className: "quick-content" },
            h("input", {
              name: "prompt",
              "aria-label": "Quick chat",
              placeholder: "Ask anything...",
              maxLength: 4000,
              defaultValue: props.prompt,
              required: true,
            }),
            props.failed ? h("p", { role: "alert" }, "Could not send. Please try again.") : null,
          ),
          h(
            "button",
            { className: "quick-send", type: "submit", "aria-label": "Send quick chat message" },
            h(IconArrowUp, { size: 16 }),
          ),
        )
      : h(ActionLink, { action: props.links[0]!, prefix: props.prefix }),
  );
}
export function renderMeetingSurface(props: Props): string {
  const full = { ...props, prefix: `meeting-action://${props.kind}/${props.version}/` };
  const component =
    props.kind === "offer"
      ? h(MeetingOffer, full)
      : props.kind === "notice"
        ? h(MeetingNotice, full)
        : props.kind === "dock" || props.kind === "transcript"
          ? h(RecordingPill, full)
          : props.kind === "quick"
            ? h(QuickChat, full)
            : h(
                "section",
                { className: "corner-panel" },
                // The original hot corner is a 220x220 panel anchored bottom-left with a
                // 64px mark over a pill action (hot-corner chunk 43-71).
                h(
                  "div",
                  { className: "corner-body" },
                  h("div", { className: "corner-mark" }, h(IconNotes, { size: 64, stroke: 1.4 })),
                  h(
                    ActionLink,
                    { action: props.links[0]!, prefix: full.prefix, className: "corner-action" },
                    props.links[0]![1],
                  ),
                ),
              );
  return (
    "<!doctype html>" +
    renderToStaticMarkup(
      h(
        "html",
        { lang: "en" },
        h(
          "head",
          null,
          h("meta", { charSet: "utf-8" }),
          h("meta", {
            httpEquiv: "Content-Security-Policy",
            content: "default-src 'none'; style-src 'unsafe-inline'; form-action meeting-action:",
          }),
          h("style", null, surfaceStyles),
        ),
        h("body", { className: `${props.kind}${props.expanded ? " expanded" : ""}` }, component),
      ),
    )
  );
}

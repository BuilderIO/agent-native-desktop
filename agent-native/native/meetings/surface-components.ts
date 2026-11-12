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
      {
        className: "offer-details",
        inert: props.offerConsent,
        "aria-hidden": !!props.offerConsent,
      },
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
    h(
      "div",
      {
        className: "offer-consent",
        role: "status",
        inert: !props.offerConsent,
        "aria-hidden": !props.offerConsent,
      },
      h(
        "span",
        { className: "consent-bars", "aria-hidden": true },
        ...[0, 1].map((half) =>
          h(
            "span",
            { className: "consent-half", key: half },
            ...[0, 1, 2].map((bar) => h("i", { "data-consent-bar": "", key: bar })),
          ),
        ),
      ),
      h("p", null, "Always get consent when transcribing others"),
    ),
  );
}
function MeetingNotice(props: Props & { prefix: string }) {
  // Look the dismiss link up by id: the note-only action sits between the primary and the X, so an
  // index would point the X at the wrong action.
  const dismissAction = props.links.find(([id]) => id === "dismiss");
  const noteOnly = props.links.find(([id]) => id === "note");
  const phase = { upcoming: "Starting soon", started: "Meeting detected", ended: "Meeting ended" }[
    props.noticePhase
  ];
  const body = props.noticeBody ?? phase;
  const mark = props.noticeCalendar === false ? "notice-mark dashed" : "notice-mark";
  const primaryAction = props.links[0]!;
  const label =
    primaryAction[0] === "start"
      ? "Take notes"
      : primaryAction[0] === "notes"
        ? "Open note"
        : "Finish";
  const sublabel =
    primaryAction[0] === "stop" || props.noticeCalendar === false ? null : "& open note";
  return h(
    "section",
    { className: "notice-card", "aria-label": phase },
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
    noteOnly
      ? h(
          ActionLink,
          { action: noteOnly, prefix: props.prefix, className: "note-only" },
          "Take notes",
        )
      : null,
    dismissAction
      ? h(
          ActionLink,
          { action: dismissAction, prefix: props.prefix, className: "dismiss" },
          h(IconX, { size: 14 }),
        )
      : null,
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
            h(
              "span",
              { className: "live-meter", "aria-hidden": true },
              ...[0, 1].map((half) =>
                h(
                  "span",
                  { className: "meter-half", key: half },
                  ...[0, 1, 2].map((bar) => h("i", { "data-meter-bar": "", key: bar })),
                ),
              ),
            ),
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
        h(
          "body",
          {
            className: `${props.kind}${props.expanded ? " expanded" : ""}`,
            "data-meter-version": `${props.kind}:${props.version}`,
          },
          component,
        ),
      ),
    )
  );
}

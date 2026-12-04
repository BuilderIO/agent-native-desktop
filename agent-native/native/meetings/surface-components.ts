import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  IconNotes,
  IconX,
  IconChevronDown,
  IconChevronRight,
  IconRotateClockwise,
  IconArrowUp,
  IconVideo,
} from "@tabler/icons-react";
import type { LiveMeetingNote, LiveMeetingSegment } from "./live-note.ts";
import { surfaceStyles } from "./surface-styles.ts";

export type SurfaceKind = "dock" | "notice" | "quick" | "corner" | "transcript" | "offer";
export type SurfaceMenuEntry = { id: string; label: string } | { separator: true };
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
  /** The pill is up because Start was pressed and the note/capture are still being created. */
  starting?: boolean | undefined;
  stopping?: boolean | undefined;
  pendingFinish: boolean;
  offerConsent?: boolean;
  offerAutoStart?: boolean;
  offerElapsedMs?: number;
  transcriptionNotice?: boolean;
  completionNotice?: boolean;
  policyNotice?: boolean;
  offerStartDisabled?: boolean;
  noticePhase: "upcoming" | "started" | "ended";
  noticeBody?: string | undefined;
  noticeCalendar?: boolean | undefined;
  noticeCanJoin?: boolean | undefined;
  noticeAppIcon?: string | undefined;
  /** The disclosure menu's rows, in the original's order (notification chunk 1208-1265). */
  noticeMenu?: SurfaceMenuEntry[] | undefined;
  noticeMenuOpen?: boolean | undefined;
  /** A `!` badge on the pill while transcription is in an error state (nub 6025-6033). */
  transcriptionWarning?: string | undefined;
};
function ActionLink({
  action,
  prefix,
  children,
  className = "",
  offerStartDisabled,
  draggable,
}: {
  action: Action;
  prefix: string;
  children?: ReactNode;
  className?: string;
  offerStartDisabled?: boolean | undefined;
  draggable?: boolean | undefined;
}) {
  const href = prefix + action[0];
  return h(
    "a",
    {
      href: offerStartDisabled ? undefined : href,
      "data-offer-start": offerStartDisabled === undefined ? undefined : href,
      "aria-disabled": offerStartDisabled || undefined,
      draggable,
      className,
      title: action[1],
      "aria-label": action[1],
    },
    children ?? action[1],
  );
}
function MenuItem({ action, prefix, label }: { action: Action; prefix: string; label: string }) {
  return h(
    "form",
    { className: "notice-menu-item", method: "get", action: prefix + action[0] },
    h("button", { type: "submit" }, label),
  );
}
function OfferButton({
  action,
  prefix,
  label,
  className,
  offerStartDisabled,
}: {
  action: Action;
  prefix: string;
  label: string;
  className: string;
  offerStartDisabled?: boolean | undefined;
}) {
  return h(
    "form",
    { method: "get", action: prefix + action[0] },
    h(
      "button",
      {
        type: "submit",
        className,
        "data-offer-start": offerStartDisabled === undefined ? undefined : "",
        disabled: offerStartDisabled,
      },
      label,
    ),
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
    note?.segments.length
      ? note.segments.map((segment, index) =>
          h(
            "p",
            { className: segment.interim ? "segment interim" : "segment", key: index },
            segment.speaker ? h("b", null, segment.speaker) : null,
            segment.content,
            segment.tentative ? h("span", { className: "tentative" }, segment.tentative) : null,
          ),
        )
      : h("p", { className: "empty", role: "status" }, message),
  );
}
/** A named speaker's label tint, picked by the same name hash as the original (6 tints, unnamed stay grey). */
function speakerTone(speaker: string) {
  let hash = 0;
  for (const char of speaker.trim().toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 6;
}
function TranscriptBubbles({ note }: { note?: LiveMeetingNote | undefined }) {
  return h(
    "div",
    { className: "bubble-viewport", role: "log", "aria-label": "Live transcript" },
    note?.segments.length
      ? note.segments.map((segment, index) => {
          const self = segment.source === "microphone";
          // Consecutive bubbles from one speaker share a single label, as in the original. Unattributed
          // system audio that is still being transcribed carries no label until it is final.
          const labelOf = (s: LiveMeetingSegment | undefined) =>
            s?.interim && s.source === "system" && s.speaker === "System audio" ? null : s?.speaker;
          const label = labelOf(segment);
          const turn = !!label && index > 0 && label !== labelOf(note.segments[index - 1]);
          const tone =
            segment.source === "system" && segment.speaker && segment.speaker !== "System audio"
              ? speakerTone(segment.speaker)
              : undefined;
          return h(
            "div",
            {
              className: `bubble-row ${self ? "self" : "other"}${turn ? " turn" : ""}${segment.interim ? " interim" : ""}`,
              key: index,
            },
            label && (index === 0 || turn)
              ? h(
                  "span",
                  {
                    className: "bubble-speaker",
                    ...(tone === undefined ? {} : { "data-tone": tone }),
                  },
                  label,
                )
              : null,
            h(
              "p",
              { className: "speech-bubble" },
              segment.content,
              segment.tentative ? h("span", { className: "tentative" }, segment.tentative) : null,
              segment.interim
                ? h("span", { className: "typing", "aria-hidden": true }, h("i"), h("i"), h("i"))
                : null,
            ),
          );
        })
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
function OfferCountdown({ offerElapsedMs = 0 }: Props) {
  return h("div", {
    className: "offer-countdown",
    "aria-hidden": true,
    style: { animationDelay: `-${Math.max(0, offerElapsedMs)}ms` },
  });
}
function MeetingOffer(props: Props & { prefix: string }) {
  const title = props.title.trim();
  const start = props.links.find(([id]) => id === "start");
  const dismiss = props.links.find(([id]) => id === "dismiss");
  const mute = props.noticeMenu?.find((entry) => "id" in entry && entry.id === "mute");
  const label = start?.[1] && start[1] !== "Take notes" ? start[1] : title ? "Take notes" : "Start";
  return h(
    "section",
    {
      className: `offer-card${title ? " titled" : ""}${props.offerConsent ? " consenting" : ""}${props.noticeMenuOpen ? " menu-open" : ""}`,
      "aria-label": title || "Take notes",
    },
    mute &&
      h(
        "form",
        { className: "offer-toggle", method: "get", action: props.prefix + "menu" },
        h(
          "button",
          { type: "submit", "aria-label": "More actions", "aria-expanded": !!props.noticeMenuOpen },
          h(IconChevronDown, { size: 14 }),
        ),
      ),
    h(
      "div",
      { className: "offer-mark", "aria-hidden": true },
      h(IconNotes, { size: 24, stroke: 1.7 }),
    ),
    h(
      "div",
      {
        className: "offer-details",
        inert: props.offerConsent,
        "aria-hidden": !!props.offerConsent,
      },
      h("p", { className: "offer-title", title: title || undefined }, title || "Take notes"),
      props.offerAutoStart
        ? h("p", { className: "offer-subtitle" }, "Auto-starting...")
        : props.noticeBody &&
            h("p", { className: "offer-subtitle", title: props.noticeBody }, props.noticeBody),
      h(
        "div",
        { className: "offer-actions" },
        start
          ? h(OfferButton, {
              action: start,
              prefix: props.prefix,
              className: "offer-start",
              label,
              offerStartDisabled: props.offerStartDisabled,
            })
          : h("span", { className: "offer-start" }, label),
        dismiss
          ? h(OfferButton, {
              action: dismiss,
              prefix: props.prefix,
              className: "offer-dismiss",
              label: dismiss[1],
            })
          : h("span", { className: "offer-dismiss" }, "Not now"),
        mute &&
          "id" in mute &&
          props.noticeMenuOpen &&
          h(OfferButton, {
            action: [mute.id, mute.label],
            prefix: props.prefix,
            className: "offer-dismiss",
            label: mute.label,
          }),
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
    props.offerAutoStart && h(OfferCountdown, props),
  );
}
function TranscriptionNotice(props: Props & { prefix: string }) {
  return h(
    "section",
    {
      className: props.policyNotice
        ? "notice-card inactivity-notice policy-notice"
        : props.completionNotice
          ? "notice-card inactivity-notice completion-notice"
          : "notice-card inactivity-notice",
      "aria-label": props.title,
    },
    h(
      "div",
      { className: "notice-copy" },
      h("strong", null, props.title),
      props.noticeBody ? h("p", null, props.noticeBody) : null,
    ),
    h(
      "div",
      { className: "inactivity-actions" },
      ...props.links.map((action) =>
        h(
          ActionLink,
          {
            key: action[0],
            action,
            prefix: props.prefix,
            className:
              (action[0] === "policy-decline" && props.links.length > 1) ||
              action[0] === "dismiss" ||
              action[0] === "inactivity-dismiss" ||
              action[0] === "inactivity-stop" ||
              action[0] === "off-record-keep" ||
              action[0] === "off-record-dismiss"
                ? ""
                : "primary",
          },
          action[0] === "off-record-dismiss" ? h(IconX, { size: 16 }) : undefined,
        ),
      ),
    ),
  );
}
function MeetingNotice(props: Props & { prefix: string }) {
  const phase = { upcoming: "Starting soon", started: "Meeting detected", ended: "Meeting ended" }[
    props.noticePhase
  ];
  const body = props.noticeBody ?? phase;
  const mark = props.noticeCalendar === false ? "notice-mark dashed" : "notice-mark";
  const primaryAction = props.links[0]!;
  const label =
    primaryAction[0] === "start"
      ? primaryAction[1]
      : primaryAction[0] === "notes"
        ? "Open note"
        : "Finish";
  const copy = [h("strong", { key: "title" }, props.title), h("p", { key: "body" }, body)];
  const sublabel = props.offerAutoStart
    ? "Auto-starting..."
    : primaryAction[0] === "start" && props.noticeCanJoin
      ? "& take notes"
      : undefined;
  const isZoom = props.noticeCanJoin && /\bzoom\b/i.test(label);
  const menu = props.noticeMenu ?? [];
  return h(
    "div",
    { className: "notice-stack", "data-menu": props.noticeMenuOpen ? "open" : "closed" },
    h(
      "section",
      {
        className: "notice-card",
        "aria-label": props.noticeCalendar && props.noticeBody ? props.title : phase,
      },
      h("span", { className: mark, "aria-hidden": true }),
      props.noticeCalendar === true && primaryAction[0] === "start"
        ? h(ActionLink, {
            action: primaryAction,
            prefix: props.prefix,
            className: "notice-copy",
            offerStartDisabled: props.offerStartDisabled,
            children: copy,
          })
        : h("div", { className: "notice-copy" }, copy),
      // The original's action is a segmented control: the primary segment plus a disclosure chevron that
      // opens the menu (notification chunk 1154-1210: `flex shrink-0 rounded-xl shadow-xs`, primary
      // `rounded-r-none`, disclosure `h-12 rounded-l-none border-l-0 p-1.5`).
      h(
        "div",
        { className: "notice-action-group" },
        h(
          ActionLink,
          {
            action: primaryAction,
            prefix: props.prefix,
            className: "primary",
            offerStartDisabled: primaryAction[0] === "start" ? props.offerStartDisabled : undefined,
          },
          h(
            "span",
            { "data-notice-icon": "", style: { display: "contents" } },
            props.noticeCanJoin &&
              props.noticeAppIcon &&
              /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(props.noticeAppIcon)
              ? h("img", {
                  src: props.noticeAppIcon,
                  width: 26,
                  height: 26,
                  alt: "",
                  style: { borderRadius: 7 },
                })
              : props.noticeCanJoin
                ? h(
                    "span",
                    {
                      className: isZoom ? "notice-app-badge zoom" : "notice-app-badge",
                      "aria-hidden": true,
                    },
                    h(IconVideo, { size: 15, stroke: 2 }),
                  )
                : h(IconNotes, { size: 24, stroke: 1.7 }),
          ),
          h(
            "span",
            { className: "primary-copy" },
            h("span", null, label),
            sublabel ? h("span", { className: "primary-sub" }, sublabel) : null,
          ),
        ),
        h(
          "form",
          { className: "notice-toggle", method: "get", action: props.prefix + "menu" },
          h(
            "button",
            {
              type: "submit",
              "aria-label": "More actions",
              "aria-expanded": props.noticeMenuOpen ? "true" : "false",
            },
            h(IconChevronDown, { size: 14 }),
          ),
        ),
      ),
      h(
        ActionLink,
        {
          action: props.links[1]!,
          prefix: props.prefix,
          className: props.offerAutoStart ? "offer-cancel" : "dismiss",
        },
        props.offerAutoStart ? "Cancel" : h(IconX, { size: 14 }),
      ),
      props.offerAutoStart && h(OfferCountdown, props),
      h("a", {
        className: "notice-backdrop",
        href: props.prefix + "menu",
        "aria-label": "Close the menu",
        tabIndex: -1,
      }),
    ),
    h(
      "div",
      { className: "notice-menu" },
      ...menu.map((entry, index) =>
        "separator" in entry
          ? h("span", { className: "notice-menu-separator", key: `s${index}` })
          : h(MenuItem, {
              action: [entry.id, entry.label],
              prefix: props.prefix,
              label: entry.label,
              key: entry.id,
            }),
      ),
    ),
  );
}
function RecordingPill(props: Props & { prefix: string }) {
  const toggle = props.links.find(([id]) => id === "transcript");
  const openNote = props.links.find(([id]) => id === "notes");
  const status = props.pendingFinish
    ? "Finishing needs a retry"
    : props.stopping
      ? "Finishing…"
      : props.starting
        ? "Starting…"
        : props.recording
          ? "Transcribing"
          : "Meeting Notes";
  if (props.kind === "dock")
    return h(
      "nav",
      {
        className: "recording-pill",
        "aria-label": status,
      },
      props.transcriptionWarning
        ? h(
            "span",
            {
              className: "transcription-warning",
              role: "img",
              "aria-label": props.transcriptionWarning,
              title: props.transcriptionWarning,
            },
            "!",
          )
        : null,
      openNote
        ? h(
            ActionLink,
            {
              action: openNote,
              prefix: props.prefix,
              className: "pill-target",
              draggable: false,
            },
            h("span", { className: "pill-note" }, h(IconNotes, { size: 16, stroke: 1.5 })),
            h(
              "span",
              { className: "pill-audio" },
              // Starting, finishing, pendingFinish, or warning states show a subtle 12px spinner
              // in the bottom slot instead of extra buttons on the pill.
              props.starting || props.stopping || props.pendingFinish || props.transcriptionWarning
                ? h("span", { className: "pill-spinner", "aria-hidden": true })
                : h(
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
            ),
          )
        : null,
    );
  if (!props.pendingFinish)
    return h(
      "section",
      { className: "recording-panel bubble-panel", "aria-label": "Live transcript" },
      props.links.some(([id]) => id === "enable-speaker-tags")
        ? h(
            "aside",
            { className: "speaker-tags-permission" },
            h("strong", null, "Required permissions"),
            h(
              "p",
              null,
              "Meeting Notes needs accessibility permission to identify speakers by name.",
            ),
            ...props.links.map((action) =>
              h(
                ActionLink,
                { key: action[0], action, prefix: props.prefix, className: action[0] },
                action[0] === "dismiss-speaker-tags" ? h(IconX, { size: 16 }) : undefined,
              ),
            ),
          )
        : null,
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
function surfaceComponent(props: Props) {
  const full = { ...props, prefix: `meeting-action://${props.kind}/${props.version}/` };
  return props.kind === "offer"
    ? h(MeetingOffer, full)
    : props.kind === "notice"
      ? h(props.transcriptionNotice ? TranscriptionNotice : MeetingNotice, full)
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
}
const surfaceBodyClass = (props: Props) => `${props.kind}${props.expanded ? " expanded" : ""}`;
const surfaceVersion = (props: Props) => `${props.kind}:${props.version}`;
export function renderMeetingSurface(props: Props): string {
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
            content:
              "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action meeting-action:",
          }),
          h("style", null, surfaceStyles),
        ),
        h(
          "body",
          { className: surfaceBodyClass(props), "data-meter-version": surfaceVersion(props) },
          surfaceComponent(props),
        ),
      ),
    )
  );
}
/** The body `renderMeetingSurface` loads, as data, for patching a page that is already showing. */
export function renderMeetingSurfaceBody(props: Props) {
  return {
    className: surfaceBodyClass(props),
    version: surfaceVersion(props),
    html: renderToStaticMarkup(surfaceComponent(props)),
  };
}
/**
 * Page script: reconciles `document.body` with `next` only while the page still carries `previous`.
 * Returns false when it is another document, so the caller loads a fresh one. Nodes match by position
 * and tag; `style` is never removed, because the host's level meter writes inline styles.
 */
export function surfaceMorphScript(
  previous: string,
  next: { className: string; version: string; html: string },
  preserveScroll = false,
) {
  return `(() => { /* data-surface-morph */
    const previous = ${JSON.stringify(previous)}, next = ${JSON.stringify(next)};
    const preserveScroll = ${JSON.stringify(preserveScroll)};
    const body = document.body;
    if (!body || body.dataset.meterVersion !== previous) return false;
    const prevVp = preserveScroll ? document.querySelector('.bubble-viewport') : null;
    const wasAtBottom = !prevVp || (prevVp.scrollHeight - prevVp.scrollTop - prevVp.clientHeight <= 48);
    const prevScrollTop = prevVp ? prevVp.scrollTop : 0;
    const template = document.createElement('template');
    template.innerHTML = next.html;
    const syncAttributes = (from, to) => {
      for (const { name, value } of Array.from(to.attributes))
        if (from.getAttribute(name) !== value) from.setAttribute(name, value);
      for (const { name } of Array.from(from.attributes))
        if (name !== 'style' && !to.hasAttribute(name)) from.removeAttribute(name);
    };
    const reconcile = (parent, source) => {
      const have = Array.from(parent.childNodes), want = Array.from(source.childNodes);
      want.forEach((node, i) => {
        const old = have[i];
        if (!old) return void parent.appendChild(node.cloneNode(true));
        if (old.nodeType !== node.nodeType || old.nodeName !== node.nodeName)
          return void parent.replaceChild(node.cloneNode(true), old);
        if (node.nodeType === 3) {
          if (old.nodeValue !== node.nodeValue) old.nodeValue = node.nodeValue;
          return;
        }
        if (node.nodeType !== 1) return;
        syncAttributes(old, node);
        reconcile(old, node);
      });
      for (let i = have.length - 1; i >= want.length; i--) parent.removeChild(have[i]);
    };
    reconcile(body, template.content);
    body.className = next.className;
    body.dataset.meterVersion = next.version;
    if (preserveScroll) {
      const nextVp = document.querySelector('.bubble-viewport');
      if (nextVp) nextVp.scrollTop = wasAtBottom ? nextVp.scrollHeight : prevScrollTop;
    }
    return true;
  })()`;
}

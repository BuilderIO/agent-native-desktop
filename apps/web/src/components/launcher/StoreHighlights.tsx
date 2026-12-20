import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { msg, useMessages, type Msg } from "gt-react";
import { bulletsFor, noteFor } from "./storeDescriptions";
import {
  CalendarPlusIcon,
  CheckIcon,
  FileTextIcon,
  ListChecksIcon,
  MailCheckIcon,
  MessageSquareTextIcon,
  PresentationIcon,
  BotIcon,
  type LucideIcon,
} from "lucide-react";

type Workflow = { readonly icon: LucideIcon; readonly ask: string; readonly done: string };
const modFeatures: Readonly<Record<string, readonly (string | Msg)[]>> = {
  inbox: [
    msg("The badge counts questions and approvals across all your projects."),
    msg("Dismiss hides a request. The chat keeps waiting for your answer."),
  ],
  sidebar: [
    msg("Approval and Question labels tell you what each thread needs."),
    msg("Dismiss a row to hide it, or choose Show to bring it back."),
  ],
  "mail-priority-inbox": [
    msg("Threads in the same priority group stay together as you scan the list."),
    msg("Changing the sort order leaves the messages in your inbox."),
  ],
  "mail-split-pane": [
    msg("Keep your place in the list while you read a longer thread."),
    msg("The reading pane adjusts to the space available in the window."),
  ],
  "mail-compose-dock": [
    msg("Check the list behind your draft without closing the composer."),
    msg("You choose when to send the message."),
  ],
  "slack-priority-feed": [
    msg("Check the unread count beside each priority group."),
    msg("Switch between conversations from the feed as you catch up."),
  ],
  "local-assistant-mentions": [
    msg("The posted mention gives the assistant the surrounding discussion for context."),
    msg("Review the suggested response before sharing it with the thread."),
  ],
  "calendar-conflict-preview": [
    msg("The preview checks your calendar only. Guests may still be busy."),
    msg("Save the new time or undo the preview to keep the original."),
  ],
  "mail-unanswered-questions": [
    msg("Select a question to highlight it in the original message."),
    msg("Insert a starting point for your answer, then edit it or undo the insertion."),
  ],
  "merge-review-draft-tray": [
    msg("Select a line number to jump to the change."),
    msg("Discard a draft or undo the deletion without submitting your review."),
  ],
  "calendar-focus-blocks": [
    msg("Suggestions use your availability to find an uninterrupted stretch of time."),
    msg("Adjust the time or close the editor to skip the suggestion."),
  ],
  "calendar-meeting-briefs": [
    msg("Start with a specific meeting so the brief stays relevant."),
    msg("The brief is private to you, even when other people are invited."),
  ],
  "meetings-to-tasks": [
    msg("Start from a saved note so the proposals reflect what you recorded."),
    msg("Review each follow-up before adding it to Tasks."),
  ],
  "tasks-meeting-follow-ups": [
    msg("Check the wording of a suggested task before accepting it."),
    msg("Reject an edit to leave the existing task unchanged."),
  ],
  rows: [msg("Scan more threads at once while keeping your folder order.")],
  stay: [
    msg("Follow progress through the status on each thread."),
    msg("Pinned threads and project folders keep their usual order."),
  ],
  titles: [
    msg("Project names appear when identical titles would otherwise look the same."),
    msg("Existing thread titles are preserved."),
  ],
  corners: [
    msg("Compare the shape of buttons and inputs in the preview."),
    msg`The change applies wherever ${{ appName: T3_APP_NAME }} uses its shared control radius.`,
  ],
  scrollbar: [
    msg("Try dragging the handle in a long conversation."),
    msg`The width applies across views that use ${{ appName: T3_APP_NAME }}’s shared scrollbar style.`,
  ],
  "openpencil-agent-mentions": [
    msg(
      "Type @Claude in a canvas comment to send the thread and selected frame to your local agent.",
    ),
    msg("Review every reply in this workspace and turn the mod off at any time."),
  ],
  "opendesign-comments": [
    msg(
      "Type @Claude in a design comment to send the thread and pinned element to your local agent.",
    ),
    msg("Review every reply in this workspace and turn the mod off at any time."),
  ],
  "presenton-comments": [
    msg(
      "Use Ask @Claude on a slide to review the exact slide text before sending it to your local agent.",
    ),
    msg("Review every reply on the same slide and turn the mod off at any time."),
  ],
};

// A real request to the agent and what it leaves behind, shown with the app description.
const workflows: Readonly<Record<string, readonly [Workflow, Workflow]>> = {
  "calendar-2": [
    {
      icon: CalendarPlusIcon,
      ask: msg("Add a design review with Maya on Thursday at 2 PM"),
      done: msg("Added to Calendar for Thursday at 2:00 PM"),
    },
    {
      icon: CalendarPlusIcon,
      ask: msg("Find two hours of focus time tomorrow morning"),
      done: msg("Focus block added from 9:00 to 11:00 AM"),
    },
  ],
  "mail-2": [
    {
      icon: MailCheckIcon,
      ask: msg("Reply to the vendor and remind me Friday if they don’t answer"),
      done: msg("Draft ready and a reminder set for Friday"),
    },
    {
      icon: MailCheckIcon,
      ask: msg("Show unanswered questions from this week"),
      done: msg("Four threads are waiting on you"),
    },
  ],
  "content-2": [
    {
      icon: FileTextIcon,
      ask: msg("Turn today’s meeting notes into a project brief"),
      done: msg("Brief created and shared with the team"),
    },
    {
      icon: ListChecksIcon,
      ask: msg("List the open follow-ups from the launch plan"),
      done: msg("Five tasks added with due dates"),
    },
  ],
  "slack-2": [
    {
      icon: MessageSquareTextIcon,
      ask: msg("Catch me up on what I missed in the launch channel"),
      done: msg("Three decisions and two questions for you"),
    },
    {
      icon: MessageSquareTextIcon,
      ask: msg("Draft a reply in the thread about the release date"),
      done: msg("Reply drafted for you to review"),
    },
  ],
  deckcraft: [
    {
      icon: PresentationIcon,
      ask: msg("Build a five-slide pitch from this brief"),
      done: msg("Deck created with a title, story and closing slide"),
    },
    {
      icon: PresentationIcon,
      ask: msg("Add speaker notes to every slide"),
      done: msg("Notes added to all five slides"),
    },
  ],
};

function CheckList({ points }: { readonly points: readonly string[] }) {
  return (
    <ul className="mt-3 space-y-2 text-sm leading-relaxed text-foreground/85">
      {points.map((point) => (
        <li key={point} className="flex gap-2">
          <CheckIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>{point}</span>
        </li>
      ))}
    </ul>
  );
}

export function StoreHighlights({ id }: { id: string }) {
  const m = useMessages();
  const points = modFeatures[id];
  if (points && Object.hasOwn(modFeatures, id)) {
    return <CheckList points={points.map((point) => m(point))} />;
  }
  const features = bulletsFor(id);
  const note = noteFor(id);
  const asks = Object.hasOwn(workflows, id) ? workflows[id] : undefined;
  if (!features && !asks && !note) return null;
  return (
    <div className="@container space-y-4">
      {features ? <CheckList points={features} /> : null}
      {asks ? (
        <dl className="grid gap-x-6 gap-y-3 text-sm leading-relaxed @2xl:grid-cols-2">
          {asks.map(({ icon: Icon, ask, done }) => (
            <div key={ask} className="space-y-1">
              <dt className="flex items-start gap-2 font-medium">
                <BotIcon
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
                <span>{m(ask)}</span>
              </dt>
              <dd className="flex items-start gap-2 text-muted-foreground">
                <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>{m(done)}</span>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {note ? (
        <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">{note}</p>
      ) : null}
    </div>
  );
}

/* oxlint-disable t3code/no-untranslated-copy -- Static sample app content inside an aria-hidden preview. */
import {
  ArrowDownWideNarrowIcon,
  ChevronDownIcon,
  HashIcon,
  InboxIcon,
  MessageSquareIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

const mail = [
  { sender: "Maya", subject: "Launch checklist" },
  { sender: "Alex", subject: "Design handoff" },
  { sender: "Jamie", subject: "Research notes" },
];

function PreviewBar({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-7 shrink-0 items-center gap-1.5 border-b border-border/50 px-3 font-semibold [&_svg]:size-3 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}

function PriorityGroup({
  high,
  count,
  children,
}: {
  readonly high: boolean;
  readonly count: number;
  readonly children: ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center gap-1.5 px-2 py-1">
        <ChevronDownIcon className="size-2.5 shrink-0 text-muted-foreground" />
        <span className={cn("size-1.5 shrink-0 rounded-full", high ? "bg-error" : "bg-warning")} />
        <span className="font-semibold">{high ? "High" : "Medium"}</span>
        <span className="ml-auto text-muted-foreground">{count}</span>
      </div>
      {children}
    </div>
  );
}

const priorityMail = [
  { sender: "Maya", subject: "Approval needed by 3 pm", time: "9:12" },
  { sender: "Alex", subject: "Customer launch is blocked", time: "8:48" },
];

function PriorityInbox() {
  return (
    <>
      <PreviewBar>
        <InboxIcon />
        Inbox
        <span className="ml-auto flex items-center gap-1 rounded-md bg-info/12 px-1.5 py-0.5 text-info-foreground">
          <ArrowDownWideNarrowIcon className="size-2.5" />
          Priority
        </span>
        <SearchIcon />
      </PreviewBar>
      <div className="divide-y divide-border/55 px-2 pt-0.5">
        <PriorityGroup high count={2}>
          {priorityMail.map(({ sender, subject, time }, index) => (
            <div
              key={subject}
              className={cn(
                "flex h-7 min-w-0 items-center gap-2 rounded-md px-2",
                index === 0 && "bg-info/9",
              )}
            >
              <span className="size-1.5 shrink-0 rounded-full bg-info" />
              <span className="w-8 shrink-0 font-medium">{sender}</span>
              <span className="min-w-0 flex-1 truncate font-semibold">{subject}</span>
              <span className="shrink-0 text-muted-foreground">{time}</span>
            </div>
          ))}
        </PriorityGroup>
        <PriorityGroup high={false} count={1}>
          <div className="flex h-6 min-w-0 items-center gap-2 px-2 text-muted-foreground">
            <span className="size-1.5 shrink-0" />
            <span className="w-8 shrink-0">Jamie</span>
            <span className="min-w-0 truncate">Weekly project notes</span>
          </div>
        </PriorityGroup>
      </div>
    </>
  );
}

function ReadingPane() {
  return (
    <>
      <PreviewBar>
        <InboxIcon />
        Inbox
      </PreviewBar>
      <div className="grid min-h-0 flex-1 grid-cols-3">
        <div className="space-y-1 px-1.5 py-2">
          {mail.map(({ sender, subject }, index) => (
            <div
              key={subject}
              className={cn("grid rounded-md px-1.5 py-1", index === 1 && "bg-guest/13")}
            >
              <span className="truncate font-semibold">{sender}</span>
              <span className="truncate text-muted-foreground">{subject}</span>
            </div>
          ))}
        </div>
        <div className="col-span-2 min-w-0 space-y-2 border-l border-guest/25 px-3 py-2.5">
          <div className="truncate text-sm leading-tight font-semibold">Design handoff</div>
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <span className="grid size-4 shrink-0 place-items-center rounded-full bg-muted font-semibold">
              A
            </span>
            Alex
          </div>
          <p className="text-muted-foreground">
            The latest screens are ready. Can you take a look before Thursday?
          </p>
        </div>
      </div>
    </>
  );
}

function DockedCompose() {
  return (
    <>
      <div className="opacity-45">
        <PreviewBar>
          <InboxIcon />
          Inbox
        </PreviewBar>
        <div className="space-y-3 px-3 py-2">
          {mail.map(({ sender, subject }) => (
            <div key={subject} className="grid">
              <span className="font-semibold">{sender}</span>
              <span className="text-muted-foreground">{subject}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="absolute right-3 bottom-0 flex w-2/3 flex-col overflow-hidden rounded-t-lg border border-border/65 bg-popover shadow-md">
        <PreviewBar className="h-6 bg-info/12">
          <span className="mr-auto truncate">New message</span>
          <XIcon />
        </PreviewBar>
        <div className="space-y-1.5 px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">To</span>
            <span className="rounded-full bg-muted px-1.5">Maya</span>
          </div>
          <div className="truncate font-medium">Launch checklist</div>
          <p className="truncate text-muted-foreground">Hi Maya, I’ve added the final dates.</p>
        </div>
        <div className="border-t border-border/50 px-3 py-1.5">
          <span className="inline-block rounded bg-muted px-2 py-0.5 font-semibold">Send</span>
        </div>
      </div>
    </>
  );
}

const priorityChannels = [
  { channel: "launch", preview: "Maya mentioned you", count: 2 },
  { channel: "design", preview: "Alex replied to your thread", count: 1 },
];

function PriorityFeed() {
  return (
    <>
      <PreviewBar>
        <MessageSquareIcon />
        Priority
        <span className="ml-auto rounded-md bg-guest/15 px-1.5 py-0.5 font-medium">Unreads</span>
      </PreviewBar>
      <div className="divide-y divide-border/55 px-2 pt-0.5">
        <PriorityGroup high count={2}>
          {priorityChannels.map(({ channel, preview, count }, index) => (
            <div
              key={channel}
              className={cn(
                "flex min-w-0 items-center gap-2 rounded-md px-2 py-1",
                index === 0 && "bg-guest/11",
              )}
            >
              <span className="grid size-6 shrink-0 place-items-center rounded-md bg-guest/12">
                <HashIcon className="size-3 text-guest" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">{channel}</div>
                <div className="truncate text-muted-foreground">{preview}</div>
              </div>
              <span className="shrink-0 rounded-full bg-guest/18 px-1.5 font-semibold">
                {count}
              </span>
            </div>
          ))}
        </PriorityGroup>
        <PriorityGroup high={false} count={1}>
          <div className="flex items-center gap-1.5 px-2 text-muted-foreground">
            <HashIcon className="size-2.5 shrink-0" />
            <span className="truncate">team · Weekly recap</span>
          </div>
        </PriorityGroup>
      </div>
    </>
  );
}

const meetingTasks = [
  { title: "Share launch checklist", owner: "Maya" },
  { title: "Confirm rollout dates", owner: "Alex" },
  { title: "Schedule design review", owner: "Jamie" },
];

function MeetingFollowUps() {
  return (
    <>
      <PreviewBar>
        <InboxIcon />
        My Tasks
      </PreviewBar>
      <div className="mx-3 mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-lg bg-success/12 px-2 py-1.5">
        <span className="font-semibold text-success-foreground">2 suggested changes</span>
        <span className="rounded-md bg-success/16 px-1.5 py-0.5 font-semibold text-success-foreground">
          Accept all
        </span>
      </div>
      <ul className="space-y-1.5 px-3 py-2">
        {meetingTasks.map(({ title }, index) => (
          <li key={title} className="flex items-center gap-1.5 pl-1">
            <span className="min-w-0 truncate font-medium">{title}</span>
            {index < 2 && (
              <span className="ml-auto flex shrink-0 items-center gap-0.5 rounded-full bg-success/12 px-1.5 py-0.5 font-medium text-success-foreground">
                <PlusIcon className="size-2 text-muted-foreground" /> Added
              </span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function previewContent(modId: string) {
  switch (modId) {
    case "mail-priority-inbox":
      return { content: <PriorityInbox />, wash: "bg-info/8" };
    case "mail-split-pane":
      return { content: <ReadingPane />, wash: "bg-guest/7" };
    case "mail-compose-dock":
      return { content: <DockedCompose />, wash: "bg-info/8" };
    case "slack-priority-feed":
      return { content: <PriorityFeed />, wash: "bg-guest/7" };
    case "tasks-meeting-follow-ups":
      return { content: <MeetingFollowUps />, wash: "bg-success/7" };
    default:
      return null;
  }
}

export function ModPreviewArt({
  modId,
  className,
}: {
  readonly modId: string;
  readonly className?: string;
}) {
  const preview = previewContent(modId);
  if (!preview) return null;

  return (
    <div
      aria-hidden="true"
      className={cn(
        "relative flex h-44 w-full flex-col overflow-hidden border-b border-border/60 pt-3 pl-3 text-2xs leading-tight text-foreground select-none",
        preview.wash,
        className,
      )}
    >
      <div className="relative -mr-1 flex min-h-0 flex-1 flex-col overflow-hidden rounded-tl-lg border-t border-l border-border/60 bg-background shadow-sm">
        {preview.content}
      </div>
    </div>
  );
}

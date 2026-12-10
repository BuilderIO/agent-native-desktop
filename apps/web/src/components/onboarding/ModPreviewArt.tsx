/* oxlint-disable t3code/no-untranslated-copy -- Static sample app content inside an aria-hidden preview. */
import {
  ArchiveIcon,
  ArrowLeftIcon,
  CalendarDaysIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleIcon,
  ClockIcon,
  EllipsisIcon,
  HashIcon,
  InboxIcon,
  Maximize2Icon,
  MenuIcon,
  MinusIcon,
  PaperclipIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

const mail = [
  { sender: "Maya", subject: "Launch checklist", snippet: "Ready for review", time: "9:42 AM" },
  {
    sender: "Alex",
    subject: "Design handoff",
    snippet: "The latest screens are ready",
    time: "9:18 AM",
  },
  { sender: "Jamie", subject: "Research notes", snippet: "A few highlights", time: "Yesterday" },
  { sender: "Sam", subject: "Team calendar", snippet: "Next week’s schedule", time: "Yesterday" },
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
        "flex h-8 shrink-0 items-center gap-2 border-b px-2.5 [&_svg]:size-3 [&_svg]:shrink-0",
        className,
      )}
    >
      {children}
    </div>
  );
}

function InboxList({
  priority = false,
  compact = false,
}: {
  readonly priority?: boolean;
  readonly compact?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <PreviewBar>
        <MenuIcon className="text-muted-foreground" />
        <span className="font-semibold">{priority ? "Priority" : "Inbox"}</span>
        {!compact && (
          <span className="text-muted-foreground">{priority ? "Inbox" : "Updates"}</span>
        )}
        <SearchIcon className="ml-auto text-muted-foreground" />
        {!compact && <SquarePenIcon className="text-muted-foreground" />}
      </PreviewBar>
      {mail.map(({ sender, subject, snippet, time }, index) => (
        <div key={subject}>
          {priority && (index === 0 || index === 2) && (
            <div className="flex h-5 items-center gap-1.5 border-b bg-muted/45 px-2.5 font-medium">
              <ChevronDownIcon className="size-2.5 text-muted-foreground" />
              {index === 0 ? "High" : "Medium"}
              <span className="text-muted-foreground">2</span>
            </div>
          )}
          <div
            className={cn(
              "flex min-w-0 items-center gap-1.5 border-b px-2.5",
              compact ? "h-8" : priority ? "h-6" : "h-8",
              compact && index === 1 && "bg-accent text-accent-foreground",
            )}
          >
            <span className="size-2.5 shrink-0 rounded-xs border border-muted-foreground/55" />
            {compact ? (
              <div className="grid min-w-0 leading-tight">
                <span className="truncate font-semibold">{sender}</span>
                <span className="truncate text-muted-foreground">{subject}</span>
              </div>
            ) : (
              <>
                <span className="w-9 shrink-0 truncate font-medium">{sender}</span>
                <span className="shrink-0 font-medium">{subject}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{snippet}</span>
                <span className="shrink-0 text-muted-foreground">{time}</span>
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function ReadingPane() {
  return (
    <div className="flex size-full">
      <InboxList compact />
      <div className="w-[63%] min-w-0 border-l">
        <PreviewBar className="text-muted-foreground">
          <ArrowLeftIcon />
          <ArchiveIcon />
          <ClockIcon />
          <EllipsisIcon className="ml-auto" />
        </PreviewBar>
        <div className="space-y-2 p-2.5">
          <div className="text-sm leading-tight font-semibold">Design handoff</div>
          <div className="flex items-center gap-1.5">
            <span className="grid size-4 shrink-0 place-items-center rounded-full bg-muted font-semibold">
              A
            </span>
            <span className="font-semibold">Alex</span>
            <span className="text-muted-foreground">to me</span>
          </div>
          <p>Hi! The latest screens are ready. Can you take a look before Thursday?</p>
          <span className="inline-block rounded border px-1.5 py-0.5">Reply</span>
        </div>
      </div>
    </div>
  );
}

function DockedCompose() {
  return (
    <>
      <InboxList />
      <div className="absolute right-2 bottom-0 flex h-32 w-[66%] flex-col overflow-hidden rounded-t-md border border-b-0 bg-background shadow-lg">
        <PreviewBar className="h-6 bg-muted/55 px-2">
          <span className="mr-auto truncate font-semibold">New message</span>
          <MinusIcon />
          <Maximize2Icon />
          <XIcon />
        </PreviewBar>
        <div className="flex h-5 shrink-0 items-center gap-2 border-b px-2">
          <span className="text-muted-foreground">To</span>
          <span className="rounded bg-accent px-1">Maya</span>
        </div>
        <div className="flex h-5 shrink-0 items-center gap-2 border-b px-2">
          <span className="text-muted-foreground">Subject</span>
          <span className="truncate">Launch checklist</span>
        </div>
        <p className="flex-1 px-2 pt-2">Hi Maya, I’ve added the final dates.</p>
        <div className="flex h-7 shrink-0 items-center gap-2 border-t px-2">
          <span className="rounded bg-foreground px-2 py-0.5 font-semibold text-background">
            Send
          </span>
          <PaperclipIcon className="size-3 text-muted-foreground" />
          <EllipsisIcon className="size-3 text-muted-foreground" />
        </div>
      </div>
    </>
  );
}

const chatGroups = [
  {
    label: "High",
    messages: [
      { channel: "launch", text: "Maya: Can you approve the checklist?", time: "9:42 AM" },
      { channel: "design", text: "Alex: The handoff is ready for review.", time: "9:18 AM" },
    ],
  },
  {
    label: "Medium",
    messages: [{ channel: "team", text: "Jamie: Notes from today’s sync.", time: "8:50 AM" }],
  },
];

function PriorityFeed() {
  return (
    <>
      <PreviewBar>
        <span className="mr-auto text-xs font-semibold">Priority</span>
        <span className="rounded bg-accent px-1.5 py-0.5 font-medium">All</span>
        <span className="text-muted-foreground">Unreads</span>
        <SlidersHorizontalIcon className="text-muted-foreground" />
      </PreviewBar>
      {chatGroups.map(({ label, messages }) => (
        <div key={label} className="px-2.5">
          <div className="flex h-5 items-center gap-1.5 font-medium">
            <ChevronDownIcon className="size-2.5" />
            <span
              className={cn(
                "size-1.5 rounded-full",
                label === "High" ? "bg-foreground" : "bg-muted-foreground/60",
              )}
            />
            {label}
            <span className="text-muted-foreground">{messages.length}</span>
          </div>
          {messages.map(({ channel, text, time }) => (
            <div key={channel} className="border-t px-1 py-0.5">
              <div className="flex items-center gap-0.5 font-semibold">
                <HashIcon className="size-2.5 text-muted-foreground" />
                {channel}
                <span className="ml-auto font-normal text-muted-foreground">{time}</span>
              </div>
              <div className="truncate pl-3 text-muted-foreground">{text}</div>
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

const week = [
  { label: "Mon 8", first: "Standup", second: "Focus" },
  { label: "Tue 9", first: "Focus", second: "" },
  { label: "Wed 10", first: "Planning", second: "Focus" },
  { label: "Thu 11", first: "Focus", second: "" },
  { label: "Fri 12", first: "Sync", second: "Focus" },
];

function CalendarEvent({ title }: { readonly title: string }) {
  const focus = title === "Focus";
  return (
    <div
      className={cn(
        "mx-0.5 truncate rounded-sm border-l-2 px-0.5 py-0.5 font-medium",
        focus ? "h-14 border-foreground/65 bg-accent" : "h-5 border-muted-foreground/55 bg-muted",
      )}
    >
      {title}
      {focus && <div className="truncate font-normal text-muted-foreground">2 hours</div>}
    </div>
  );
}

function CalendarWeek({ brief = false }: { readonly brief?: boolean }) {
  return (
    <>
      <PreviewBar>
        <span className="mr-auto text-xs font-semibold">June 2026</span>
        <span className="flex items-center gap-0.5 rounded border px-1.5 py-0.5">
          Week <ChevronDownIcon />
        </span>
        <span className="rounded border px-1.5 py-0.5">Today</span>
        <ChevronLeftIcon />
        <ChevronRightIcon />
      </PreviewBar>
      <div className="grid flex-1 grid-cols-[2.5rem_repeat(5,minmax(0,1fr))]">
        <div className="text-center text-muted-foreground">
          <div className="grid h-6 place-items-center border-b">GMT</div>
          {["9 AM", "10 AM", "11 AM"].map((time) => (
            <div key={time} className="h-8 pt-0.5">
              {time}
            </div>
          ))}
        </div>
        {week.map(({ label, first, second }, index) => (
          <div key={label} className="min-w-0 border-l">
            <div className="grid h-6 place-items-center border-b font-medium">{label}</div>
            <div className="relative h-8 border-b pt-0.5">
              <CalendarEvent title={brief && index === 1 ? "Roadmap review" : first} />
            </div>
            <div className="h-8 border-b pt-0.5">{second && <CalendarEvent title={second} />}</div>
            <div className="h-8 border-b" />
          </div>
        ))}
      </div>
      {brief && (
        <div className="absolute right-2 bottom-2 w-[65%] rounded-md border bg-background shadow-lg">
          <PreviewBar className="h-6">
            <span className="mr-auto truncate font-semibold">Roadmap review</span>
            <EllipsisIcon />
            <XIcon />
          </PreviewBar>
          <div className="space-y-1 px-2.5 py-1.5">
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <ClockIcon className="size-2.5" /> Tue, Jun 9 · 9:00–9:30 AM
            </div>
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <UsersIcon className="size-2.5" /> Maya, Alex, Jamie
            </div>
            <div className="border-t pt-1">
              <div className="font-semibold">Pre-meeting brief</div>
              <ul className="list-disc pl-3">
                <li>Scope agreed in last week’s review</li>
                <li>Design is ready for handoff</li>
                <li>Decide who owns the rollout</li>
              </ul>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const meetingTasks = [
  { title: "Share launch checklist", owner: "Maya", due: "Jun 11" },
  { title: "Confirm rollout dates", owner: "Alex", due: "Jun 12" },
  { title: "Schedule design review", owner: "Jamie", due: "Jun 15" },
];

function MeetingsToTasks() {
  return (
    <>
      <PreviewBar>
        <ArrowLeftIcon className="text-muted-foreground" />
        <span className="mr-auto text-muted-foreground">My notes</span>
        <EllipsisIcon className="text-muted-foreground" />
      </PreviewBar>
      <div className="px-3 pt-1.5">
        <div className="text-sm font-semibold">Launch planning</div>
        <div className="mt-1 flex items-center gap-0.5 text-muted-foreground">
          <span className="px-1.5 py-0.5">My notes</span>
          <span className="rounded bg-accent px-1.5 py-0.5 font-medium text-accent-foreground">
            Enhanced
          </span>
          <span className="px-1.5 py-0.5">Transcript</span>
          <CalendarDaysIcon className="ml-auto size-2.5" /> Jun 9
        </div>
        <div className="mt-1 border-t pt-1 font-semibold">Action items</div>
        <ul className="mt-0.5 space-y-0.5">
          {meetingTasks.map(({ title, owner, due }) => (
            <li key={title} className="flex items-center gap-1.5">
              <span className="size-2.5 shrink-0 rounded-xs border border-muted-foreground/55" />
              <span className="min-w-0 truncate">{title}</span>
              <span className="ml-auto shrink-0 text-muted-foreground">
                {owner} · {due}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

function MeetingFollowUps() {
  return (
    <>
      <PreviewBar>
        <InboxIcon className="text-muted-foreground" />
        <span className="mr-auto text-xs font-semibold">My Tasks</span>
        <span className="text-muted-foreground">List</span>
        <SlidersHorizontalIcon className="text-muted-foreground" />
      </PreviewBar>
      <div className="flex h-7 items-center gap-1.5 border-b bg-muted/45 px-2.5">
        <span className="min-w-0 flex-1 truncate">
          <span className="font-semibold">Launch sync</span>
          <span className="text-muted-foreground"> · 2 suggested changes</span>
        </span>
        <span className="shrink-0 text-muted-foreground">Reject all</span>
        <span className="shrink-0 rounded bg-foreground px-1.5 py-0.5 font-medium text-background">
          Accept all
        </span>
      </div>
      <div className="flex h-6 items-center gap-1.5 border-b px-2.5 font-medium">
        <CircleIcon className="size-2.5 text-muted-foreground" /> Todo
        <span className="text-muted-foreground">3</span>
      </div>
      {meetingTasks.map(({ title, owner, due }, index) => (
        <div key={title} className="flex h-6 items-center gap-1.5 border-b px-2.5">
          {index < 2 ? (
            <span className="flex shrink-0 items-center gap-0.5 rounded bg-accent px-1 py-0.5 font-medium">
              <PlusIcon className="size-2" /> Added
            </span>
          ) : (
            <CircleIcon className="size-2.5 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
          <span className="shrink-0 text-muted-foreground">
            {owner} · {due}
          </span>
          {index < 2 && <CheckIcon className="size-2.5 shrink-0 text-muted-foreground" />}
        </div>
      ))}
    </>
  );
}

function previewContent(modId: string) {
  switch (modId) {
    case "mail-priority-inbox":
      return <InboxList priority />;
    case "mail-split-pane":
      return <ReadingPane />;
    case "mail-compose-dock":
      return <DockedCompose />;
    case "slack-priority-feed":
      return <PriorityFeed />;
    case "calendar-focus-blocks":
      return <CalendarWeek />;
    case "calendar-meeting-briefs":
      return <CalendarWeek brief />;
    case "meetings-to-tasks":
      return <MeetingsToTasks />;
    case "tasks-meeting-follow-ups":
      return <MeetingFollowUps />;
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
        "relative flex h-44 w-full flex-col overflow-hidden border-b bg-background text-2xs leading-tight text-foreground select-none",
        className,
      )}
    >
      {preview}
    </div>
  );
}

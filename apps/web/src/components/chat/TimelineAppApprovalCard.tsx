import { isPreClearedAppReview, isWorkspaceAppApprovalUrl } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  appActionApprovalMessage,
  describeAppActionApproval,
  hasUnzonedEventTime,
  hidesSentText,
  isMailSend,
  mailSendSchedule,
  needsReviewNotice,
  reachesPeople,
  readMailNotice,
  unlistedEvents,
  visibleText,
  type MailNotice,
} from "@t3tools/client-runtime/app-action-approval";
import type { EnvironmentId, PendingAppActionApproval, ScopedThreadRef } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  approveShownWorkspaceAppReview,
  decideWorkspaceAppApproval,
  readWorkspaceAppReview,
  useWorkspaceAppEntries,
  useWorkspaceAppApprovalAvailable,
  type WorkspaceAppApprovalOutcome,
  type WorkspaceAppReviewRead,
  type ShellAppEntry,
} from "@agent-native/shell";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { ShieldIcon } from "lucide-react";
import { memo, use, useEffect, useId, useState } from "react";

import { resolveOriginAppLabel } from "../../lib/originAppLabel";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ApprovalActionButton } from "./ComposerPendingApprovalActions";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { toastManager } from "../ui/toast";
import { TimelineApprovalSecondary, TimelineApprovalTitle } from "./TimelineApproval";
import { TimelineRowCtx } from "./timelineRowContext";
import { useWorkspaceAppLauncher } from "./workspaceAppLauncher";

const OUTCOME_TEXT = {
  approved: msg("Approved"),
  denied: msg("Denied"),
  expired: msg("This request expired. Ask the agent to try again."),
  already_decided: msg("This request was already decided or used."),
  unavailable: msg(
    "The app needs to be open and signed in. Open it beside the chat, then press Approve or Deny again once it has loaded.",
  ),
} satisfies Record<WorkspaceAppApprovalOutcome, string>;

const MAIL_LABELS = {
  From: msg("From", { $context: "email sender" }),
  To: msg("To", { $context: "email recipients" }),
  Cc: msg("Cc"),
  Bcc: msg("Bcc"),
  Subject: msg("Subject", { $context: "email subject" }),
  Attachments: msg("Attachments"),
  Message: msg("Message", { $context: "email body" }),
} satisfies Record<MailNotice["headers"][number]["name"] | "Message", string>;

/** Labels `describeAppActionApproval` gives in English, which the server shares. */
const DETAIL_LABELS: Readonly<Record<string, string>> = {
  ...MAIL_LABELS,
  Guests: msg("Guests", { $context: "people invited to an event" }),
  Channel: msg("Channel", { $context: "chat channel" }),
  Title: msg("Title", { $context: "title of an event or item" }),
  When: msg("When", { $context: "event start and end" }),
  "Notify guests": msg("Notify guests"),
  "Item (id)": msg("Item (id)"),
};

/** An app that takes longer than this to show a review, or to take a denial, has not answered. */
const READ_LIMIT_MS = 15_000;
const DENY_LIMIT_MS = 10_000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const within = <A, B>(ms: number, work: Promise<A>, late: B): Promise<A | B> =>
  Promise.race([work, wait(ms).then(() => late)]);

/** Why a request cannot be approved here: the person has not been shown what it will do. */
const BLOCKED_TEXT = {
  details: msg(
    "The app did not provide this request's details, so it can't be approved here. Open the app and do it there.",
  ),
  unasked: msg(
    "Mail only shows the email after this step, so it can't be approved here. Deny it, then open Mail and send it there.",
  ),
  absent: msg(
    "Mail did not provide this email's text, so it can't be approved here. It may be too long. Open it in Mail and send it there.",
  ),
  unreadable: msg(
    "Mail's copy of this email could not be read as an email, so it can't be approved here. Open it in Mail and send it there.",
  ),
  incomplete: msg(
    "Mail did not provide every part of this email, so it can't be approved here. Open it in Mail and send it there.",
  ),
};

type ReviewRead = WorkspaceAppReviewRead | { readonly status: "timed_out" };

/** What the app says it will do. `review` is null until it has been read. */
interface HeldReview {
  readonly available: boolean;
  readonly review: ReviewRead | null;
  readonly reload: () => void;
}

function useHeldReview(
  url: string | undefined,
  environmentId: EnvironmentId | undefined,
  app: string,
): HeldReview {
  const available = useWorkspaceAppApprovalAvailable(url, environmentId);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; review: ReviewRead } | null>(null);
  const key = JSON.stringify([url, environmentId, app, attempt]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the review lives in the app's signed-in page and is read again when that page or the request changes
  useEffect(() => {
    if (url === undefined || !available) return;
    let live = true;
    // A page that just opened can still be navigating, so give it a few seconds to answer.
    const read = async (retries: number): Promise<WorkspaceAppReviewRead> => {
      const review = await readWorkspaceAppReview(url, environmentId, app).catch(() => ({
        status: "unavailable" as const,
      }));
      if (!live || review.status !== "unavailable" || retries === 0) return review;
      await wait(1000);
      return live ? read(retries - 1) : review;
    };
    void within(READ_LIMIT_MS, read(3), { status: "timed_out" as const }).then((review) => {
      if (live) setLoaded({ key, review });
      live = false;
    });
    return () => {
      live = false;
    };
  }, [url, environmentId, app, available, key]);
  return {
    available,
    review: loaded?.key === key ? loaded.review : null,
    reload: () => setAttempt((count) => count + 1),
  };
}

export const TimelineAppApprovalCard = memo(function TimelineAppApprovalCard({
  request,
  onSendAppMessage,
  threadRef,
  onRefresh,
  now,
}: {
  request: PendingAppActionApproval;
  onSendAppMessage?: ((text: string, target?: ScopedThreadRef) => Promise<void>) | undefined;
  threadRef?: ScopedThreadRef | undefined;
  onRefresh: () => void;
  now?: number | undefined;
}) {
  const entries = useWorkspaceAppEntries();
  const app = resolveOriginAppLabel(entries, request.app);
  const timeline = use(TimelineRowCtx);
  const send = onSendAppMessage ?? timeline?.onSendAppMessage;
  const target = threadRef ?? timeline?.threadRef ?? undefined;
  const [openedAt] = useState(Date.now);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const gt = useGT();
  const m = useMessages();
  const preCleared = isPreClearedAppReview(request);
  const held = useHeldReview(
    request.kind === "app_review" && target !== undefined && !preCleared ? request.url : undefined,
    target?.environmentId,
    request.app,
  );
  if (preCleared) return null;
  const described = describeAppActionApproval(request);
  const mailSend = isMailSend(request);
  const schedule = mailSend ? mailSendSchedule(request) : null;
  const review = held.review?.status === "pending" ? held.review : null;
  const notice = review?.notice ?? null;
  const email = mailSend && notice !== null ? readMailNotice(notice) : null;
  const noticeOnly = needsReviewNotice(request);
  // Once the app has answered, only its own account of the call is shown.
  const details =
    noticeOnly || notice !== null
      ? []
      : review
        ? [
            ...(review.recipients.length > 0
              ? [
                  {
                    label: gt("Reaches", { $context: "label before the people a request reaches" }),
                    value: visibleText(review.recipients.join(", ")),
                  },
                ]
              : []),
            ...(review.fields ?? []).map(({ label, value, at }) => ({
              label: visibleText(label),
              value: at === undefined ? visibleText(value) : formatReviewTime(at),
            })),
          ]
        : described.details.map(({ label, value }) => ({
            label: m(DETAIL_LABELS[label] ?? label),
            value,
          }));
  const unlisted = noticeOnly && !mailSend && notice !== null ? unlistedEvents(notice) : null;
  const headline = !mailSend
    ? described.headline
    : schedule
      ? gt("Schedule this email")
      : gt("Send this email");
  let blocked: keyof typeof BLOCKED_TEXT | null = null;
  if (review || request.kind === "desktop_action") {
    if (mailSend) {
      if (notice === null) blocked = review ? "absent" : "unasked";
      else if (email === null) blocked = "unreadable";
      else if (email.missing.length > 0 || schedule?.at === "") blocked = "incomplete";
    } else if (
      notice === null &&
      (noticeOnly ||
        (review &&
          (review.fields === null ||
            (reachesPeople(request, review.recipients) && hidesSentText(review.stored)))))
    )
      blocked = "details";
  }
  const minutes = Math.max(0, Math.ceil((request.expiresAt - (now ?? openedAt)) / 60_000));
  const decision =
    target === undefined ? (
      <span>
        <T>Open this request in its thread to decide.</T>
      </span>
    ) : (
      <ActionDecision
        request={request}
        target={target}
        onRefresh={onRefresh}
        send={send}
        app={app}
        held={held}
        blocked={blocked}
      />
    );
  return (
    <Alert
      variant="default"
      controlAlignment="first-line"
      role="group"
      aria-label={headline}
      data-app-approval={request.kind}
    >
      <ShieldIcon aria-hidden />
      <AlertTitle>
        <TimelineApprovalTitle>{headline}</TimelineApprovalTitle>
      </AlertTitle>
      <AlertDescription>
        <TimelineApprovalSecondary>
          {app?.displayName ?? described.appName}
        </TimelineApprovalSecondary>
        {details.length > 0 ? <DetailRows rows={details} /> : null}
        {email ? (
          <MailPreview email={email} schedule={schedule} />
        ) : notice ? (
          <NoticeText label={gt("Review")}>{visibleText(notice)}</NoticeText>
        ) : null}
        {unlisted ? (
          <span className="text-warning">
            {unlisted.count === null ? (
              <T>Calendar's list is cut short, so some changes are not shown.</T>
            ) : (
              <T>
                Events not listed above: <Var>{unlisted.count}</Var>. Approving includes them.
              </T>
            )}
          </span>
        ) : null}
        {notice !== null && hasUnzonedEventTime(request) ? (
          <span className="text-warning">
            <T>Some times were given without a time zone, so the new times may be wrong.</T>
          </span>
        ) : null}
        <TimelineApprovalSecondary>
          {minutes > 0 ? (
            <T>
              Expires in <Var>{minutes}</Var> min
            </T>
          ) : (
            <T>Expired</T>
          )}
        </TimelineApprovalSecondary>
        <div className="flex items-center justify-between gap-2">
          {decision}
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={detailsOpen}
            aria-controls={detailsId}
            onClick={() => setDetailsOpen(!detailsOpen)}
          >
            <T>Details</T>
          </Button>
        </div>
        {detailsOpen ? (
          <div
            id={detailsId}
            className="flex max-h-64 flex-col gap-1 overflow-auto py-1 select-text"
          >
            <span className="text-muted-foreground">
              <T>Tool</T>
            </span>
            <code className="whitespace-pre-wrap wrap-anywhere">{described.technical.tool}</code>
            <span className="text-muted-foreground">
              <T>Arguments</T>
            </span>
            <pre className="whitespace-pre-wrap wrap-anywhere">{described.technical.arguments}</pre>
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
});

const formatReviewTime = (at: number) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(at);

function DetailRows({
  rows,
}: {
  rows: ReadonlyArray<{ readonly label: string; readonly value: string | null }>;
}) {
  const gt = useGT();
  return (
    <ScrollArea scrollFade viewportTabIndex={0} className="h-auto max-h-64">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 select-text">
        {rows.map(({ label, value }, index) => (
          // An app may give two fields one label.
          // oxlint-disable-next-line react/no-array-index-key
          <div key={`${index}:${label}`} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd dir="auto" className="min-w-0 whitespace-pre-wrap text-foreground wrap-anywhere">
              {value === null ? (
                <span className="text-warning">{gt("Not provided by Mail")}</span>
              ) : value.length > 200 || value.includes("\n") ? (
                <div className="rounded-md border border-border/70">
                  <LongText label={label}>{value}</LongText>
                </div>
              ) : (
                value
              )}
            </dd>
          </div>
        ))}
      </dl>
    </ScrollArea>
  );
}

function NoticeText({ label, children }: { label: string; children: string }) {
  return (
    <div className="rounded-md border border-border/70">
      <ScrollArea scrollFade viewportTabIndex={0} className="h-auto max-h-56">
        <LongText label={label}>{children}</LongText>
      </ScrollArea>
    </div>
  );
}

function LongText({ label, children }: { label: string; children: string }) {
  return (
    <div
      role="region"
      aria-label={label}
      dir="auto"
      className="px-2.5 py-2 whitespace-pre-wrap text-foreground select-text wrap-anywhere"
    >
      {children}
    </div>
  );
}

function MailPreview({
  email,
  schedule,
}: {
  email: MailNotice;
  schedule: { readonly at: string } | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const rows = [
    ...email.headers.map(({ name, value }) => ({ label: m(MAIL_LABELS[name]), value })),
    ...email.missing.map((name) => ({ label: m(MAIL_LABELS[name]), value: null })),
    ...(schedule ? [{ label: gt("Sends at"), value: schedule.at || null }] : []),
  ];
  return (
    <>
      <DetailRows rows={rows} />
      {email.body ? (
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground">{m(MAIL_LABELS.Message)}</span>
          <NoticeText label={m(MAIL_LABELS.Message)}>{email.body}</NoticeText>
        </div>
      ) : null}
      {schedule ? (
        <span className="text-warning">
          <T>Mail sends the saved draft as it reads at that time, including later edits.</T>
        </span>
      ) : null}
    </>
  );
}

function ActionDecision({
  request,
  target,
  onRefresh,
  send,
  app,
  held,
  blocked,
}: {
  request: PendingAppActionApproval;
  target: ScopedThreadRef;
  onRefresh: () => void;
  send: ((text: string, target?: ScopedThreadRef) => Promise<void>) | undefined;
  app: ShellAppEntry | null;
  held: HeldReview;
  blocked: keyof typeof BLOCKED_TEXT | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const launcher = useWorkspaceAppLauncher();
  const decide = useAtomCommand(serverEnvironment.decideAppActionApproval, {
    reportFailure: false,
    reportDefect: false,
  });
  const allowed = useAtomValue(
    serverEnvironment.decideAppActionApproval.permissionAtom(target.environmentId),
  );
  const [state, setState] = useState<WorkspaceAppApprovalOutcome | "sending" | "changed" | null>(
    null,
  );
  const review = request.kind === "app_review" ? held.review : undefined;
  const refused =
    request.kind === "app_review" && (!app || !isWorkspaceAppApprovalUrl(app.url, request.url));
  const unavailable =
    state === "unavailable" || !held.available || review?.status === "unavailable";
  const settled = review?.status === "expired" || review?.status === "already_decided";
  const approvable = blocked === null && (review === undefined || review?.status === "pending");
  const [error, setError] = useState<string | null>(null);
  const appName = app?.displayName ?? describeAppActionApproval(request).appName;
  const complete = async (
    outcome: WorkspaceAppApprovalOutcome,
    decision: "approve" | "deny",
    appTold = true,
  ) => {
    const result = await decide({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        id: request.id,
        app: request.app,
        tool: request.tool,
        arguments: request.arguments,
        decision,
        ...(request.kind === "app_review" ? { reviewOutcome: outcome } : {}),
      },
    });
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : gt("Could not decide this request."));
      setState(null);
      onRefresh();
      return;
    }
    setState(outcome);
    // The refresh drops every copy of the decided card, so this has to be said outside it.
    if (!appTold)
      toastManager.add({
        type: "warning",
        title: gt("Denied here, but {app} could not be told", { app: appName }),
        description: gt("Its review page can still approve this until it expires."),
      });
    onRefresh();
    if (
      (outcome === "approved" && decision === "approve") ||
      (outcome === "denied" && decision === "deny")
    )
      void send?.(appActionApprovalMessage(decision, request.tool, request.app), target).catch(() =>
        setError(gt("Could not tell the agent. Send it a message to continue.")),
      );
  };
  const submit = async (decision: "approve" | "deny") => {
    if (
      refused ||
      !allowed ||
      state === "sending" ||
      (decision === "approve" && !approvable) ||
      request.expiresAt <= Date.now()
    ) {
      onRefresh();
      return;
    }
    setState("sending");
    setError(null);
    const report = complete;
    try {
      if (decision === "approve" && request.kind === "app_review") {
        if (review?.status !== "pending") return;
        const outcome = await approveShownWorkspaceAppReview(
          request.url,
          target.environmentId,
          request.app,
          review,
        );
        if (outcome === "changed") {
          setState("changed");
          held.reload();
        } else await report(outcome, decision);
        return;
      }
      const outcome =
        request.kind === "app_review"
          ? await within(
              DENY_LIMIT_MS,
              decideWorkspaceAppApproval(request.url, "deny", target.environmentId, request.app),
              "unavailable" as const,
            )
          : decision === "approve"
            ? "approved"
            : "denied";
      // Nothing runs without an approval, so a denial stands even when the app's page can't take it.
      if (decision === "deny" && outcome === "unavailable") await report("denied", decision, false);
      else await report(outcome, decision);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt("Could not decide this request."));
      setState(null);
    }
  };
  const deny = (
    <ApprovalActionButton
      disabled={!allowed || state === "sending"}
      onClick={() => void submit("deny")}
      aria-label={gt("Deny {tool} in {app}", { tool: request.tool, app: request.app })}
    >
      <T>Deny</T>
    </ApprovalActionButton>
  );
  const openApp = (
    <ApprovalActionButton
      disabled={!app || !launcher}
      onClick={() => {
        if (!app || !launcher) return;
        launcher.openApp(app);
        setState(null);
        held.reload();
      }}
    >
      <T>
        Open <Var>{appName}</Var>
      </T>
    </ApprovalActionButton>
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      {refused ? (
        <span role="alert" className="text-destructive">
          <T>
            Refused to open this review: its URL does not match the configured app approval
            endpoint.
          </T>
        </span>
      ) : state === "approved" ||
        state === "denied" ||
        state === "expired" ||
        state === "already_decided" ? (
        <span>{m(OUTCOME_TEXT[state])}</span>
      ) : settled ? (
        <>
          <span>{m(OUTCOME_TEXT[review.status])}</span>
          {deny}
        </>
      ) : unavailable ? (
        <>
          <span role="alert" className="text-warning">
            {m(OUTCOME_TEXT.unavailable)}
          </span>
          {deny}
          {openApp}
        </>
      ) : blocked !== null ? (
        <>
          <span role="alert" className="text-warning">
            {m(BLOCKED_TEXT[blocked])}
          </span>
          {deny}
          {openApp}
        </>
      ) : review?.status === "unreadable" || review?.status === "timed_out" ? (
        <>
          <span role="alert" className="text-warning">
            {review.status === "timed_out" ? (
              <T>
                <Var>{appName}</Var> did not answer in time, so this can't be approved yet.
              </T>
            ) : (
              <T>
                <Var>{appName}</Var> returned a review that could not be read, so it can't be
                approved here.
              </T>
            )}
          </span>
          {deny}
          <ApprovalActionButton onClick={held.reload}>
            <T>Try again</T>
          </ApprovalActionButton>
        </>
      ) : (
        <>
          {state === "changed" ? (
            <span role="alert" className="text-warning">
              <T>This request changed after it was shown. Read it again before approving.</T>
            </span>
          ) : null}
          {deny}
          <ApprovalActionButton
            primary
            disabled={!allowed || state === "sending" || !approvable}
            onClick={() => void submit("approve")}
            aria-label={gt("Approve {tool} in {app}", { tool: request.tool, app: request.app })}
          >
            <T>Approve</T>
          </ApprovalActionButton>
          {review === null ? (
            <span role="status">
              <T>Loading the review…</T>
            </span>
          ) : null}
        </>
      )}
      {error !== null ? (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      ) : null}
    </div>
  );
}

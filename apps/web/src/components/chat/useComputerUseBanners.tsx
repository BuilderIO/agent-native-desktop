import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { MonitorCogIcon, MonitorIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useComposerDraftStore, type ComposerThreadTarget } from "~/composerDraftStore";
import {
  useComputerUsePendingRequest,
  useComputerUsePhase,
  useComputerUseSession,
} from "~/state/computerUse";
import { Button } from "../ui/button";
import {
  dismissComputerUseCard,
  useComputerUseCardDismissed,
} from "../computerUse/computerUseCardDismissals";
import { ComputerUseSetupDialog } from "../computerUse/ComputerUseSetupDialog";
import { useComputerUseActions } from "../computerUse/useComputerUseActions";
import { useComputerUsePermissions } from "../computerUse/useComputerUsePermissions";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { detectComputerUseIntent } from "./computerUseIntent.logic";

function PendingTitle({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const pending = useComputerUseSession(environmentId, threadId)?.pending;
  if (!pending) return null;
  return pending.kind === "arm" ? gt("Allow computer use in this thread") : pending.summary;
}

function PendingDescription({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const pending = useComputerUseSession(environmentId, threadId)?.pending;
  return pending?.kind === "arm" && pending.summary ? pending.summary : null;
}

function PendingActions({
  environmentId,
  threadId,
  threadKey,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadKey: string;
}) {
  const gt = useGT();
  const pending = useComputerUseSession(environmentId, threadId)?.pending;
  const actions = useComputerUseActions(environmentId);
  const [answering, setAnswering] = useState(false);
  if (!pending) return null;
  const answer = async (decision: "allow" | "deny") => {
    setAnswering(true);
    const answered = await actions.respond(threadId, pending.requestId, decision);
    if (answered && decision === "allow") dismissComputerUseCard(threadKey);
    setAnswering(false);
  };
  return (
    <>
      <Button size="xs" variant="outline" disabled={answering} onClick={() => void answer("deny")}>
        {gt("Deny")}
      </Button>
      <Button size="xs" disabled={answering} onClick={() => void answer("allow")}>
        {pending.kind === "arm" ? gt("Allow") : gt("Allow once")}
      </Button>
    </>
  );
}

/**
 * The agent's blocked question, plus a suggestion to set up or allow computer use when the
 * conversation reads like a task for it.
 */
export function useComputerUseBanners(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly threadKey: string;
  readonly draftTarget: ComposerThreadTarget;
  readonly lastUserMessageText: string | null;
  /** False for a draft, which has no thread on the server to arm. */
  readonly enabled: boolean;
  /**
   * True when the chat sits beside an embedded app. The agent screenshots that pane directly, so
   * "on my screen" there is not a request for the whole computer.
   */
  readonly besideEmbeddedApp?: boolean;
}): { readonly items: ComposerBannerStackItem[]; readonly dialog: ReactNode } {
  const {
    environmentId,
    threadId,
    threadKey,
    draftTarget,
    lastUserMessageText,
    enabled,
    besideEmbeddedApp,
  } = input;
  const gt = useGT();
  const phase = useComputerUsePhase(environmentId, threadId);
  const pendingRequestId = useComputerUsePendingRequest(environmentId, threadId);
  const dismissed = useComputerUseCardDismissed(threadKey);
  const draftWantsComputer = useComposerDraftStore((store) =>
    detectComputerUseIntent(store.getComposerDraft(draftTarget)?.prompt),
  );
  const [setupOpen, setSetupOpen] = useState(false);
  const suggest =
    enabled &&
    !besideEmbeddedApp &&
    phase === "ready" &&
    pendingRequestId === null &&
    !dismissed &&
    (draftWantsComputer || detectComputerUseIntent(lastUserMessageText));
  const permissions = useComputerUsePermissions(environmentId, suggest);
  const actions = useComputerUseActions(environmentId);
  const items: ComposerBannerStackItem[] = [];

  if (enabled && pendingRequestId !== null) {
    items.push({
      id: "computer-use-approval",
      variant: "warning",
      icon: <MonitorIcon />,
      title: <PendingTitle environmentId={environmentId} threadId={threadId} />,
      description: <PendingDescription environmentId={environmentId} threadId={threadId} />,
      actions: (
        <PendingActions environmentId={environmentId} threadId={threadId} threadKey={threadKey} />
      ),
    });
  } else if (suggest) {
    const dismiss = () => dismissComputerUseCard(threadKey);
    items.push(
      permissions.ready
        ? {
            id: "computer-use-allow",
            variant: "info",
            icon: <MonitorCogIcon />,
            title: gt("Allow this thread to use your computer"),
            dismissLabel: gt("Not now"),
            onDismiss: dismiss,
            actions: (
              <Button
                size="xs"
                onClick={() =>
                  void actions.arm(threadId).then((armed) => {
                    if (armed) dismiss();
                  })
                }
              >
                {gt("Allow")}
              </Button>
            ),
          }
        : {
            id: "computer-use-setup",
            variant: "info",
            icon: <MonitorCogIcon />,
            title: gt("Agents can use your computer"),
            description: gt("Allow Accessibility and Screen Recording to start."),
            dismissLabel: gt("Not now"),
            onDismiss: dismiss,
            actions: (
              <Button size="xs" onClick={() => setSetupOpen(true)}>
                {gt("Set up computer use")}
              </Button>
            ),
          },
    );
  }

  return {
    items,
    dialog: (
      <ComputerUseSetupDialog
        environmentId={environmentId}
        open={setupOpen}
        onOpenChange={setSetupOpen}
      />
    ),
  };
}

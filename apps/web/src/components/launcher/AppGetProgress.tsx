import { useRouter, type AnyRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useSyncExternalStore, type ComponentProps } from "react";
import { MessageCircleIcon } from "lucide-react";
import { Button } from "../ui/button";
import {
  pendingAppInstall,
  pendingInstallThread,
  resolveAppInstallThread,
  subscribeInstalls,
} from "./installSession";
import { openModChat } from "./modAppChat";
import { ReviewedProgress, useWaitingOnYou } from "./ReviewedProgress";

export function usePendingAppInstall(id: string | undefined, includeSetup = false) {
  return useSyncExternalStore(subscribeInstalls, () =>
    id ? pendingAppInstall(id, includeSetup) : undefined,
  );
}

export async function viewAppInstall(router: AnyRouter, appId: string, signal?: AbortSignal) {
  // The chat cannot open until AI is connected again, so ask for that first.
  const item = pendingAppInstall(appId);
  if (item?.state === "connecting" && item.proceed) return item.proceed();
  const location = router.state.location;
  const ref = await resolveAppInstallThread(appId);
  if (ref && !signal?.aborted && router.state.location === location) await openModChat(router, ref);
}

export function AppGetProgress({
  appId,
  prominent,
  ...props
}: ComponentProps<typeof ReviewedProgress> & { appId: string; prominent?: boolean }) {
  const gt = useGT();
  const router = useRouter();
  const item = usePendingAppInstall(appId);
  const asked = useWaitingOnYou(
    useSyncExternalStore(subscribeInstalls, () => pendingInstallThread(appId)),
  );
  const waiting = item?.state === "connecting" ? gt`Connect AI` : asked?.label;
  const label = waiting ?? gt`View progress`;
  return (
    <span
      data-get-progress=""
      className={
        prominent
          ? "inline-flex items-center gap-1"
          : "inline-flex flex-row-reverse items-center gap-1"
      }
    >
      <ReviewedProgress {...props} label={waiting ?? props.label} />
      {item && (
        <Button
          variant="ghost-muted"
          size="compact"
          data-view-progress=""
          aria-label={label}
          title={label}
          onClick={() => void viewAppInstall(router, appId, item.signal)}
        >
          <MessageCircleIcon className="hidden" />
          <span>{label}</span>
        </Button>
      )}
    </span>
  );
}

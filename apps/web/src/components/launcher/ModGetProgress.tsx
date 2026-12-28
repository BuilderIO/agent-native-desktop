import { useGT } from "gt-react";
import { useSyncExternalStore, type ComponentProps } from "react";
import { XIcon } from "lucide-react";
import { Button } from "../ui/button";
import { modInstallNeedingAI, subscribeInstalls } from "./installSession";
import { ReviewedProgress } from "./ReviewedProgress";
import { StoreActionButton } from "./StoreActionButton";

export function useModNeedingAI(appId: string | undefined, modId: string | undefined) {
  return useSyncExternalStore(subscribeInstalls, () =>
    appId && modId ? modInstallNeedingAI(appId, modId) : undefined,
  );
}

/** A mod's progress, or the same Connect AI step its chat shows while the Get waits for one. */
export function ModGetProgress({
  appId,
  modId,
  ...props
}: ComponentProps<typeof ReviewedProgress> & {
  appId?: string | undefined;
  modId?: string | undefined;
}) {
  const gt = useGT();
  const item = useModNeedingAI(appId, modId);
  if (!item) return <ReviewedProgress {...props} />;
  const reason = gt`Connect AI to finish installing ${{ name: props.name }}`;
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <StoreActionButton
        installed={false}
        aria-label={reason}
        title={reason}
        onClick={item.proceed}
      >
        {gt`Connect AI`}
      </StoreActionButton>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={gt`Cancel ${{ name: props.name }}`}
        onClick={props.onCancel ?? item.cancel}
      >
        <XIcon />
      </Button>
    </span>
  );
}

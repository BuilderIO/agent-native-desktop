import { Dialog } from "@base-ui/react/dialog";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";
import type { OnboardingPlanId } from "../../onboarding/simpleOnboarding.logic";
import { SimpleOnboardingPage } from "../onboarding/SimpleOnboardingPage";
import { Button } from "../ui/button";

// Navigating to /welcome tears down the launcher, including unsaved documents in its editor frames.
export function WelcomeSettingsDialog({
  environmentId,
  onConnect,
}: {
  environmentId: EnvironmentId;
  onConnect?: (plan?: OnboardingPlanId) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <Dialog.Root
      open={!!onConnect || open}
      onOpenChange={(next) => {
        if (!onConnect) setOpen(next);
        else if (!next) onConnect();
      }}
      disablePointerDismissal
    >
      {!onConnect && (
        <Dialog.Trigger render={<Button size="sm" variant="outline" />}>
          <T context="verb, opens a page">Open</T>
        </Dialog.Trigger>
      )}
      <Dialog.Portal>
        <Dialog.Popup
          aria-label={gt("Welcome page")}
          className="fixed inset-0 z-50 flex overflow-hidden bg-background text-foreground outline-none [-webkit-app-region:no-drag]"
        >
          <SimpleOnboardingPage
            environmentId={environmentId}
            directToStore={!!onConnect}
            onDone={onConnect ?? close}
            onExit={onConnect ? undefined : close}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

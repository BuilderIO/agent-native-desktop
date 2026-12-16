import { Dialog } from "@base-ui/react/dialog";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { SimpleOnboardingPage } from "../onboarding/SimpleOnboardingPage";
import { Button } from "../ui/button";

// Navigating to /welcome tears down the launcher, including unsaved documents in its editor frames.
export function WelcomeSettingsDialog({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen} disablePointerDismissal>
      <Dialog.Trigger render={<Button size="sm" variant="outline" />}>
        <T context="verb, opens a page">Open</T>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Popup
          aria-label={gt("Welcome page")}
          className="fixed inset-0 z-50 flex overflow-hidden bg-background text-foreground outline-none [-webkit-app-region:no-drag]"
        >
          <SimpleOnboardingPage environmentId={environmentId} onDone={close} onExit={close} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

import { Dialog } from "@base-ui/react/dialog";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { setExploringWithoutAI } from "../../lib/appLauncher";
import type { OnboardingChoice } from "../../onboarding/simpleOnboarding.logic";
import { getDefaultProviderInstanceModel } from "../../providerInstances";
import { EMPTY_SERVER_PROVIDERS, providersIgnoringCheckedAtAtom } from "../../state/server";
import { SimpleOnboardingPage } from "../onboarding/SimpleOnboardingPage";
import { Button } from "../ui/button";

// Navigating to /welcome tears down the launcher, including unsaved documents in its editor frames.
export function WelcomeSettingsDialog({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const providers =
    useAtomValue(providersIgnoringCheckedAtAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const updateEnvironmentSettings = useUpdateEnvironmentSettings(environmentId);
  const close = () => setOpen(false);
  const handleDone = (choice?: OnboardingChoice) => {
    if (choice) {
      setExploringWithoutAI(false);
      const fallbackModel = choice.selection
        ? undefined
        : getDefaultProviderInstanceModel(providers, choice.instanceId);
      const selection =
        choice.selection ??
        (fallbackModel ? { instanceId: choice.instanceId, model: fallbackModel } : null);
      if (selection) {
        updateEnvironmentSettings({ defaultModelSelection: selection });
        useComposerDraftStore.getState().setStickyModelSelection(selection);
      }
    }
    close();
  };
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
          <SimpleOnboardingPage environmentId={environmentId} onDone={handleDone} onExit={close} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

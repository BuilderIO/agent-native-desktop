import { rememberModelChoice } from "../modelPreference";
import { useGT } from "gt-react";
import { useSyncExternalStore } from "react";

import {
  closeConnectAi,
  completeConnectAi,
  readConnectAi,
  subscribeConnectAi,
} from "../lib/connectAi";
import { usePrimaryEnvironmentId } from "../state/environments";
import { SimpleOnboardingPage } from "./onboarding/SimpleOnboardingPage";
import { Dialog, DialogPopup, DialogTitle } from "./ui/dialog";

/** The one Connect AI surface: composer, in-app chats, and mod installs all open it. */
export function ConnectAiDialogHost() {
  const gt = useGT();
  const request = useSyncExternalStore(subscribeConnectAi, readConnectAi, readConnectAi);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = request?.environmentId ?? primaryEnvironmentId;
  return (
    <Dialog
      open={request !== null && environmentId !== null}
      onOpenChange={(open) => {
        if (!open) closeConnectAi();
      }}
    >
      <DialogPopup showCloseButton aria-label={gt("Connect AI")} className="max-w-md">
        <DialogTitle className="sr-only">{gt("Connect AI")}</DialogTitle>
        {request && environmentId ? (
          <SimpleOnboardingPage
            key={request.id + ":" + environmentId}
            embedded
            environmentId={environmentId}
            context={request.context}
            onMoreProviders={request.onMoreProviders}
            onExit={closeConnectAi}
            onDone={(choice) => {
              if (!choice) {
                closeConnectAi();
                return;
              }
              if (choice.selection) {
                rememberModelChoice(choice.selection);
              }
              completeConnectAi(choice.plan, choice.selection, request, choice.instanceId);
              if (readConnectAi() === request) closeConnectAi();
            }}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

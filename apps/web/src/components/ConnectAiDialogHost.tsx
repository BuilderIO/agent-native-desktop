import { createPortal } from "react-dom";
import { XIcon } from "lucide-react";
import { Button } from "./ui/button";
import { rememberModelChoice } from "../modelPreference";
import { useGT } from "gt-react";
import { useSyncExternalStore } from "react";

import {
  closeConnectAi,
  completeConnectAi,
  readConnectAi,
  subscribeConnectAi,
  visibleConnectAi,
} from "../lib/connectAi";
import { usePrimaryEnvironmentId } from "../state/environments";
import { SimpleOnboardingPage } from "./onboarding/SimpleOnboardingPage";
import { Popover, PopoverPopup } from "./ui/popover";
import { Dialog, DialogPopup, DialogTitle } from "./ui/dialog";

/** The one Connect AI surface: composer, in-app chats, and mod installs all open it. */
export function ConnectAiDialogHost() {
  const gt = useGT();
  const request = useSyncExternalStore(subscribeConnectAi, visibleConnectAi, visibleConnectAi);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = request?.environmentId ?? primaryEnvironmentId;
  const setup =
    request && environmentId ? (
      <SimpleOnboardingPage
        key={request.id + ":" + environmentId}
        embedded
        environmentId={environmentId}
        reconnect={request.reconnect}
        context={request.context}
        description={request.description}
        popover={!!request.anchor}
        onMoreProviders={request.onMoreProviders}
        onExit={closeConnectAi}
        onDone={(choice) => {
          if (!choice) {
            closeConnectAi();
            return;
          }
          if (choice.selection && !request.reconnect) {
            rememberModelChoice(choice.selection);
          }
          completeConnectAi(choice.plan, choice.selection, request, choice.instanceId);
          if (readConnectAi() === request) closeConnectAi();
        }}
      />
    ) : null;
  if (request?.anchor && setup) {
    return (
      <Popover
        open
        onOpenChange={(open) => {
          if (!open && readConnectAi() === request) closeConnectAi();
        }}
      >
        <PopoverPopup
          aria-label={gt`Connect AI`}
          anchor={request.anchor}
          align="end"
          side="top"
          sideOffset={8}
          padding="none"
          width="md"
        >
          {setup}
        </PopoverPopup>
      </Popover>
    );
  }
  if (request?.pane && setup) {
    return createPortal(
      <section
        aria-label={gt`Connect AI`}
        className="relative flex min-h-0 flex-1 flex-col"
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.defaultPrevented) {
            e.stopPropagation();
            closeConnectAi();
          }
        }}
      >
        <Button
          size="icon-sm"
          variant="ghost-muted"
          className="absolute right-3 top-3 z-10"
          aria-label={gt`Close`}
          onClick={closeConnectAi}
        >
          <XIcon />
        </Button>
        {setup}
      </section>,
      request.pane,
    );
  }
  return (
    <Dialog
      open={request !== null && environmentId !== null}
      onOpenChange={(open) => {
        if (!open) closeConnectAi();
      }}
    >
      <DialogPopup showCloseButton aria-label={gt`Connect AI`} className="max-w-md">
        <DialogTitle className="sr-only">{gt`Connect AI`}</DialogTitle>
        {setup}
      </DialogPopup>
    </Dialog>
  );
}

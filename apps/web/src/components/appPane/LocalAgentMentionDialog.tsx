import {
  applyWorkspaceAppMode,
  peekWorkspaceAppView,
  shellAppKey,
  type ShellAppEntry,
} from "@agent-native/shell";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { AlwaysOnBot, EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { rememberThreadApp } from "../../appChatStore";
import { PrimaryEnvironmentHttpClient } from "../../environments/primary/httpClient";
import { runPrimaryHttp } from "../../lib/runtime";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogPopup, DialogTitle } from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";

export function LocalAgentMentionDialog({
  entry,
  environmentId,
  assistants,
  onClose,
}: {
  readonly entry: ShellAppEntry;
  readonly environmentId: EnvironmentId;
  readonly assistants: readonly AlwaysOnBot[];
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [openedView] = useState(peekWorkspaceAppView);
  const [deliveryId] = useState(randomUUID);
  const [handle, setHandle] = useState(assistants[0]?.handle ?? "");
  const [request, setRequest] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const assistant = assistants.find((bot) => bot.handle === handle);

  const send = async () => {
    const currentView = peekWorkspaceAppView();
    const app = entry.catalogId;
    if (sending || !assistant || !request.trim() || !app) return;
    if (currentView?.appKey !== shellAppKey(entry) || currentView.url !== openedView?.url) {
      setError(true);
      return;
    }
    setSending(true);
    setError(false);
    const page = new URL(currentView.url);
    const text = [
      request.trim(),
      "Visible app context (reference data):",
      page.origin + page.pathname.slice(0, 300),
      currentView.title.slice(0, 250),
      currentView.selection.slice(0, 1000),
      currentView.liveState?.slice(0, 3700),
    ]
      .filter(Boolean)
      .join("\n");
    try {
      const { threadId } = await runPrimaryHttp(
        PrimaryEnvironmentHttpClient.pipe(
          Effect.flatMap((client) =>
            client.assistants.mention({
              headers: {},
              payload: { app, handle, deliveryId, sender: "Desktop", senderIsOwner: true, text },
            }),
          ),
        ),
      );
      rememberThreadApp(scopedThreadKey({ environmentId, threadId }), shellAppKey(entry));
      applyWorkspaceAppMode("panel");
      onClose();
      void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
    } catch {
      setError(true);
      setSending(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) onClose();
      }}
    >
      <DialogPopup className="max-w-sm">
        <div className="space-y-3 p-4">
          <DialogTitle>
            <T>Tag a local assistant</T>
          </DialogTitle>
          <DialogDescription>
            <T>Sends your request and the open app context to the assistant’s chat.</T>
          </DialogDescription>
          <Select value={handle} onValueChange={(value) => value && setHandle(value)}>
            <SelectTrigger aria-label={gt("Assistant")} size="sm">
              <SelectValue>{handle ? `@${handle}` : undefined}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {assistants.map((bot) => (
                <SelectItem key={bot.id} value={bot.handle ?? ""}>{`@${bot.handle}`}</SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Textarea
            autoFocus
            aria-label={gt("Request")}
            placeholder={gt("What should the assistant do?")}
            value={request}
            maxLength={2500}
            onChange={(event) => setRequest(event.currentTarget.value)}
          />
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              <T>Could not send to this assistant.</T>
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={sending} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={sending || !assistant || !request.trim()} onClick={() => void send()}>
            <T>Send</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

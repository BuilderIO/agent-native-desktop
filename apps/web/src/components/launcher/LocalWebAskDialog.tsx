import type { LocalWebId } from "@t3tools/shared/localWebApps";
import { useGT } from "gt-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { localWebAsk } from "./localWebAsks";
import {
  deliverLocalWebMention,
  localWebAssistants,
  subscribeLocalWebAssistants,
  type LocalWebAssistant,
} from "./localWebMention";
import { onLocalWebSelection } from "./sourceClient";

const NONE: readonly LocalWebAssistant[] = [];

interface Pending {
  readonly id: LocalWebId;
  readonly app: string;
  readonly title: string;
  readonly prompt: string;
}

/**
 * The person chose an action on selected text in a local web app. This shows exactly what would be
 * sent and to whom, and nothing leaves until they press Send. Closing the dialog sends nothing.
 */
export function LocalWebAskDialog() {
  const gt = useGT();
  const [pending, setPending] = useState<Pending | null>(null);
  const [prompt, setPrompt] = useState("");
  const [handle, setHandle] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const assistants = useSyncExternalStore(
    subscribeLocalWebAssistants,
    () => localWebAssistants(),
    () => NONE,
  );
  const chosen = assistants.find((entry) => entry.handle === handle) ?? assistants[0];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to the desktop host's trusted selection events from local web apps.
  useEffect(
    () =>
      onLocalWebSelection(({ id, action, selection }) => {
        const ask = localWebAsk(id, action, selection);
        if (!ask) return;
        setPending({ id, app: ask.app, title: ask.title, prompt: ask.prompt });
        setPrompt(ask.prompt);
        setError("");
      }),
    [],
  );

  async function send() {
    if (!pending || !chosen || !prompt.trim() || sending) return;
    setSending(true);
    setError("");
    try {
      const ok = await deliverLocalWebMention(
        { id: pending.id, name: pending.app },
        chosen,
        prompt,
      );
      if (!ok) setError(gt("Could not send this to the assistant. Try again."));
      else setPending(null);
    } catch {
      setError(gt("Could not send this to the assistant. Try again."));
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{pending?.title}</DialogTitle>
          <DialogDescription>
            {assistants.length > 0
              ? gt("Review what will be sent. Nothing is sent until you press Send.")
              : gt("Turn on a local assistant to send this.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            {assistants.length > 1 && chosen ? (
              <Select
                value={chosen.handle}
                onValueChange={(value) => {
                  if (value) setHandle(value);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt("Assistant")}>
                  <SelectValue>{`@${chosen.name}`}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {assistants.map((entry) => (
                    <SelectItem key={entry.handle} value={entry.handle}>
                      {`@${entry.name}`}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
            <Textarea
              rows={8}
              value={prompt}
              aria-label={gt("Message to the assistant")}
              onChange={(event) => setPrompt(event.target.value)}
            />
            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => setPending(null)}>
            {gt("Cancel")}
          </Button>
          <Button
            size="sm"
            disabled={sending || !prompt.trim() || !chosen}
            onClick={() => void send()}
          >
            {sending ? gt("Sending…") : gt("Send")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

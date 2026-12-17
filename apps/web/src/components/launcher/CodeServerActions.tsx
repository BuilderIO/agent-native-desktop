import { useGT } from "gt-react";
import { FolderOpenIcon, MessageSquareIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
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
import { toastManager } from "../ui/toast";
import {
  codeServerAssistantRoster,
  deliverCodeServerMention,
  folderBasename,
  formatCodeServerSelectionPrompt,
  subscribeCodeServerAssistants,
  subscribeCodeServerSelection,
  type CodeServerAssistantOption,
} from "./codeServerMention";
import { formatLauncherError } from "./launcherError";
import { source } from "./sourceClient";

const EMPTY_ASSISTANTS: readonly CodeServerAssistantOption[] = [];
const getAssistants = () => codeServerAssistantRoster();
const getServerAssistants = () => EMPTY_ASSISTANTS;

export function CodeServerActions({
  actionsHost,
  visible,
  onReload,
}: {
  readonly actionsHost: HTMLDivElement | null;
  readonly visible: boolean;
  readonly onReload: () => void;
}) {
  const gt = useGT();
  const [project, setProject] = useState<string | undefined>();
  const [switching, setSwitching] = useState(false);
  const rejectionToast = useRef<ReturnType<typeof toastManager.add>>(undefined);
  const [askOpen, setAskOpen] = useState(false);
  const [selectedHandle, setSelectedHandle] = useState("");
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const assistants = useSyncExternalStore(
    subscribeCodeServerAssistants,
    getAssistants,
    getServerAssistants,
  );
  const chosenAssistant =
    assistants.find((entry) => entry.handle === selectedHandle) ?? assistants[0];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the explicitly chosen project folder from the desktop host when Code OSS becomes visible.
  useEffect(() => {
    if (!visible) return;
    let live = true;
    void source({ action: "codeServerStatus" }).then(
      (reply) => {
        if (live) setProject(reply.path);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [visible]);

  const hasAssistants = assistants.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Host context-menu selections from the shared local-web selection channel pre-fill the user-confirmed Ask dialog.
  useEffect(() => {
    if (!visible || !hasAssistants) return;
    return subscribeCodeServerSelection(({ action, selection }) => {
      const prompt = formatCodeServerSelectionPrompt(action, selection);
      if (!prompt) return;
      setError("");
      setQuestion(prompt);
      setAskOpen(true);
    });
  }, [visible, hasAssistants]);

  function dismissRejection() {
    if (rejectionToast.current === undefined) return;
    toastManager.close(rejectionToast.current);
    rejectionToast.current = undefined;
  }

  function switchFolder() {
    if (switching) return;
    setSwitching(true);
    dismissRejection();
    void source({ action: "codeServerPickProject" })
      .then(
        (reply) => {
          if (!reply.cancelled && reply.path) {
            setProject(reply.path);
            onReload();
          }
        },
        (cause: unknown) => {
          // A rejected selection leaves the active project untouched but says why.
          dismissRejection();
          rejectionToast.current = toastManager.add({
            type: "error",
            title: formatLauncherError(
              cause,
              gt("Could not switch to that folder. Choose another folder."),
            ),
          });
        },
      )
      .finally(() => {
        setSwitching(false);
      });
  }

  function submitQuestion() {
    if (!chosenAssistant || !question.trim() || sending) return;
    setSending(true);
    setError("");
    void deliverCodeServerMention(
      chosenAssistant,
      question,
      project ? { projectPath: project } : undefined,
    )
      .then(
        (ok) => {
          if (!ok) {
            setError(gt("Could not send this question to the assistant. Try again."));
            return;
          }
          setQuestion("");
          setAskOpen(false);
        },
        () => {
          setError(gt("Could not send this question to the assistant. Try again."));
        },
      )
      .finally(() => {
        setSending(false);
      });
  }

  if (!visible || !actionsHost) return null;
  const folderLabel = folderBasename(project);

  return (
    <>
      {createPortal(
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={switching}
            title={project ?? gt("Choose a project folder")}
            onClick={switchFolder}
          >
            <FolderOpenIcon className="size-4" />
            {folderLabel ? gt("Folder: {name}", { name: folderLabel }) : gt("Switch folder")}
          </Button>
          {assistants.length > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setError("");
                setAskOpen(true);
              }}
            >
              <MessageSquareIcon className="size-4" />
              {gt("Ask @Agent")}
            </Button>
          ) : null}
        </>,
        actionsHost,
      )}
      <Dialog open={askOpen} onOpenChange={setAskOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{gt("Ask a local assistant")}</DialogTitle>
            <DialogDescription>
              {folderLabel
                ? gt("Send a question about {name} to open a side chat beside Code OSS.", {
                    name: folderLabel,
                  })
                : gt("Send a question to open a side chat beside Code OSS.")}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3">
              {assistants.length > 1 && chosenAssistant ? (
                <Select
                  value={chosenAssistant.handle}
                  onValueChange={(value) => {
                    if (value) setSelectedHandle(value);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Assistant")}>
                    <SelectValue>{`@${chosenAssistant.name}`}</SelectValue>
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
                rows={5}
                value={question}
                placeholder={gt(
                  "Paste a code snippet (Option+Shift+A in Code OSS) or ask a question…",
                )}
                onChange={(event) => setQuestion(event.target.value)}
              />
              {error ? (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setAskOpen(false)}>
              {gt("Cancel")}
            </Button>
            <Button
              size="sm"
              disabled={sending || !question.trim() || !chosenAssistant}
              onClick={submitQuestion}
            >
              {sending ? gt("Sending…") : gt("Ask")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

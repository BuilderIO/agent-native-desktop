import { T, useGT } from "gt-react";
import { EllipsisIcon, GitBranchIcon, ScanSearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { GitDesktopViewport } from "./GitDesktopViewport";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { deliverGitRequest, useGitDesktopBridge } from "./gitDesktopBridge";
import {
  gitAction,
  gitInstall,
  gitStatus,
  type GitDesktopFinding,
  type GitDesktopRequest,
  type GitDesktopStatus,
} from "./gitDesktopClient";

export function GitDesktopSurface({ visible = true }: { readonly visible?: boolean } = {}) {
  const gt = useGT();
  const [more, setMore] = useState(false);
  const [failure, setFailure] = useState("");
  const [retry, setRetry] = useState(0);
  const attempted = useRef(-1);
  const [started, setStarted] = useState(false);
  const [state, setState] = useState<GitDesktopStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [shareSelection, setShareSelection] = useState(false);
  const [findings, setFindings] = useState<readonly GitDesktopFinding[]>([]);
  const [reviewAgent, setReviewAgent] = useState("");
  const { recipients, delivery } = useGitDesktopBridge(
    state,
    shareSelection && !!state?.bridge?.askEnabled,
    setState,
  );
  // Never pick for the person: the review goes to the chosen agent or nowhere.
  const chosenAgent = recipients.find((entry) => entry.handle === reviewAgent) ?? null;
  const bridge = state?.running ? state.bridge : null;
  const running = bridge !== null;
  const findingCount = bridge?.findingCount ?? 0;
  const repoPath = bridge?.repository?.path;
  const shownFindings = running ? findings : [];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Start only after activation. A restored tab may predate the Store's install receipt.
  useEffect(() => {
    if (!visible || attempted.current === retry) return;
    let live = true;
    void gitStatus()
      .then(async (next) => {
        if (!live) return;
        attempted.current = retry;
        setState(next);
        if (!next.supported) return;
        if (!next.installed || next.outdated) {
          setBusy("install");
          next = await gitInstall();
          setState(next);
        }
        setStarted(next.installed && !next.outdated);
      })
      .catch((cause: unknown) => {
        if (live || attempted.current === retry) setFailure(String(cause));
      })
      .finally(() => {
        if (live || attempted.current === retry) setBusy(null);
      });
    return () => {
      live = false;
    };
  }, [visible, retry]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the app's local findings over the loopback bridge whenever its count changes.
  useEffect(() => {
    if (!running) return;
    let live = true;
    void gitAction("list_findings", repoPath ? { repoPath } : undefined).then(
      (result) => {
        if (live && Array.isArray(result.findings)) {
          setFindings(result.findings as readonly GitDesktopFinding[]);
        }
      },
      () => {},
    );
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A changed findingCount means the app stored or dismissed a finding, so the list reloads.
  }, [running, findingCount, repoPath]);

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label);
    setError("");
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt("GitHub Desktop action failed."));
    }
    setBusy(null);
  }

  async function reviewSinceLastPass() {
    await run("review", async () => {
      const result = await gitAction("request_review", repoPath ? { repoPath } : undefined);
      const request = result.request as GitDesktopRequest | undefined;
      if (!request) throw new Error(gt("Open a repository in GitHub Desktop first."));
      if ((request.review?.files.length ?? 0) === 0) {
        setNotice(gt("Nothing has changed since the last agent pass."));
        return;
      }
      const outcome = await deliverGitRequest(request, {
        signal: new AbortController().signal,
        agentHandle: chosenAgent?.handle,
      });
      setNotice(
        outcome.delivered
          ? request.review?.mode === "since-last-pass"
            ? gt("Sent only the changes since the last pass to {name}.", {
                name: chosenAgent?.name ?? "",
              })
            : gt("Sent all current changes to {name}. This is the first pass.", {
                name: chosenAgent?.name ?? "",
              })
          : outcome.reason,
      );
      setState(await gitStatus());
    });
  }

  return (
    <div className="relative flex size-full min-h-0 flex-col overflow-hidden bg-background text-foreground">
      {started && !failure ? (
        <GitDesktopViewport visible={visible && !more} onStatus={setState} onFailure={setFailure} />
      ) : (
        <div className="grid flex-1 place-items-center">
          <div className="max-w-md space-y-3 text-center text-sm text-muted-foreground">
            {failure ? (
              <p role="alert">{failure}</p>
            ) : state?.unavailable ? (
              <p role="status">{state.unavailable}</p>
            ) : busy === "install" ? (
              <p role="status">
                <T>Building… this takes several minutes</T>
              </p>
            ) : !state ? (
              <p role="status">
                <T>Opening GitHub Desktop…</T>
              </p>
            ) : null}
            {(failure || state?.supported) && !busy ? (
              <Button
                onClick={() => {
                  setFailure("");
                  setStarted(false);
                  setState(null);
                  setRetry((n) => n + 1);
                }}
              >
                <T>Open GitHub Desktop</T>
              </Button>
            ) : null}
          </div>
        </div>
      )}
      {started ? (
        <Button
          size="icon-sm"
          variant="outline"
          className="absolute right-2 bottom-2 z-10"
          aria-label={gt("More options")}
          aria-expanded={more}
          onClick={() => setMore(!more)}
        >
          {more ? <XIcon /> : <EllipsisIcon />}
        </Button>
      ) : null}
      {more ? (
        <div className="absolute inset-0 overflow-y-auto scrollbar-gutter-both bg-background">
          <div className="mx-auto w-full max-w-4xl space-y-6 px-6 py-6">
            <h1 className="font-semibold">
              <T>GitHub Desktop</T>
            </h1>
            {error ? (
              <p
                role="alert"
                className="rounded-lg border border-destructive/40 px-4 py-2.5 text-sm text-destructive"
              >
                {error}
              </p>
            ) : null}
            {notice ? (
              <p
                role="status"
                className="rounded-lg border bg-muted/40 px-4 py-2.5 text-sm text-muted-foreground"
              >
                {notice}
              </p>
            ) : null}

            {delivery ? (
              <p
                role="status"
                className="rounded-lg border bg-muted/40 px-4 py-2.5 text-sm text-muted-foreground"
              >
                {delivery.delivered
                  ? gt("Sent a question from GitHub Desktop. Open the Agents tab to follow along.")
                  : delivery.reason}
              </p>
            ) : null}

            {bridge ? (
              <div className="space-y-4">
                <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <GitBranchIcon className="size-4 text-muted-foreground" />
                    <span className="font-medium">
                      {bridge.repository ? bridge.repository.name : <T>No repository open</T>}
                    </span>
                    {bridge.reviewEnabled &&
                      (recipients.length > 0 ? (
                        <Select
                          value={chosenAgent?.handle ?? ""}
                          onValueChange={(value) => setReviewAgent(value ?? "")}
                        >
                          <SelectTrigger aria-label={gt("Agent for reviews")} size="sm">
                            <SelectValue>
                              {chosenAgent ? chosenAgent.name : <T>Choose an agent</T>}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup align="start" alignItemWithTrigger={false}>
                            {recipients.map((entry) => (
                              <SelectItem key={entry.handle} value={entry.handle}>
                                {entry.name}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      ) : (
                        <Badge variant="outline">
                          <T>No agent connected</T>
                        </Badge>
                      ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {bridge.askEnabled && (
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                        <Switch
                          size="sm"
                          aria-label={gt("Share selection with chat")}
                          checked={shareSelection}
                          onCheckedChange={setShareSelection}
                        />
                        <T>Share selection with chat</T>
                      </label>
                    )}
                    {bridge.reviewEnabled && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!!busy || !bridge.repository || !chosenAgent}
                        onClick={() => void reviewSinceLastPass()}
                      >
                        <ScanSearchIcon className="size-3.5" />
                        {busy === "review" ? <T>Sending…</T> : <T>Review since last pass</T>}
                      </Button>
                    )}
                  </div>
                </section>

                <section className="space-y-2 rounded-xl border p-4">
                  <h2 className="font-semibold">
                    <T>Findings</T>
                  </h2>
                  {shownFindings.length === 0 ? (
                    bridge.askEnabled ? (
                      <p className="text-sm text-muted-foreground">
                        <T>
                          Right-click a line number or hunk in the diff and choose Ask Agent. Type
                          your question and pick an agent. Line findings appear here and on the
                          diff, and stay on this computer.
                        </T>
                      </p>
                    ) : null
                  ) : (
                    <ul className="divide-y">
                      {shownFindings.map((finding) => (
                        <li
                          key={finding.id}
                          className="flex items-start justify-between gap-3 py-2"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <p className="truncate text-sm font-medium">{finding.title}</p>
                            <p className="truncate text-xs text-muted-foreground">
                              {finding.filePath}:{finding.line}
                            </p>
                            <p className="text-sm text-muted-foreground">{finding.body}</p>
                          </div>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={gt("Dismiss finding")}
                            onClick={() =>
                              void gitAction("dismiss_finding", { id: finding.id }).then(() =>
                                setFindings((current) =>
                                  current.filter((c) => c.id !== finding.id),
                                ),
                              )
                            }
                          >
                            <XIcon />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            ) : state?.installed ? (
              <p className="text-sm text-muted-foreground">
                <T>Add optional features in the Mods tab.</T>
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

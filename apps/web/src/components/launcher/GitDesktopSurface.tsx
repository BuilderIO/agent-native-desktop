import { registerAppCaptureTarget } from "@agent-native/shell";
import { T, useGT } from "gt-react";
import {
  ExternalLinkIcon,
  GitBranchIcon,
  RefreshCwIcon,
  ScanSearchIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { NativeWindowDock } from "./NativeWindowDock";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { deliverGitRequest, useGitDesktopBridge } from "./gitDesktopBridge";
import { GitDesktopSourceEditor } from "./GitDesktopSourceEditor";
import {
  gitAction,
  gitInstall,
  gitLaunch,
  gitRemove,
  gitStatus,
  type GitDesktopFinding,
  type GitDesktopRequest,
  type GitDesktopStatus,
} from "./gitDesktopClient";

export function GitDesktopSurface({ visible = true }: { readonly visible?: boolean } = {}) {
  const gt = useGT();
  const externalCaptureReason = gt(
    "Agent Native Git runs in its own window and cannot be captured here.",
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reports truthfully that the external native window is not captured via Electron.
  useLayoutEffect(() => {
    if (!visible) return;
    return registerAppCaptureTarget({
      key: "editor:agent-native-git",
      appId: "agent-native-git",
      appName: "GitHub Desktop",
      kind: "unsupported",
      token: "agent-native-git:external",
      unsupportedReason: externalCaptureReason,
    });
  }, [visible, externalCaptureReason]);

  const [state, setState] = useState<GitDesktopStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState(false);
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

  async function refresh() {
    try {
      setState(await gitStatus());
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt("Could not check Agent Native Git."));
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the native install state when the tab opens.
  useEffect(() => {
    let live = true;
    void gitStatus().then(
      (next) => {
        if (live) setState(next);
      },
      (cause: unknown) => {
        if (live)
          setError(
            cause instanceof Error ? cause.message : gt("Could not check Agent Native Git."),
          );
      },
    );
    return () => {
      live = false;
    };
  }, [gt]);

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
      setError(cause instanceof Error ? cause.message : gt("Agent Native Git action failed."));
    }
    setBusy(null);
  }

  async function reviewSinceLastPass() {
    await run("review", async () => {
      const result = await gitAction("request_review", repoPath ? { repoPath } : undefined);
      const request = result.request as GitDesktopRequest | undefined;
      if (!request) throw new Error(gt("Open a repository in Agent Native Git first."));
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
    <div className="flex size-full min-h-0 flex-col overflow-y-auto scrollbar-gutter-both bg-background text-foreground">
      <div className="mx-auto w-full max-w-4xl space-y-6 px-6 py-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b pb-5">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">
                <T>GitHub Desktop</T>
              </h1>
            </div>
            <p className="text-sm text-muted-foreground">
              <T>
                This unofficial fork opens as Agent Native Git. Use your own Git credentials to push
                and pull. GitHub sign-in is unavailable.
              </T>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <NativeWindowDock processName="Agent Native Git" visible={visible} />
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy}
              onClick={() => void run("refresh", refresh)}
            >
              <RefreshCwIcon className={busy === "refresh" ? "animate-spin" : ""} />
              <T>Refresh</T>
            </Button>
            {!state?.installed ? (
              <Button
                size="sm"
                disabled={!!busy || state?.supported === false}
                onClick={() =>
                  void run("install", async () => {
                    setState(await gitInstall());
                    setNotice(gt("Built Agent Native Git from the pinned source."));
                  })
                }
              >
                {busy === "install" ? (
                  <T>Building… this takes several minutes</T>
                ) : (
                  <T>Set up Agent Native Git</T>
                )}
              </Button>
            ) : state.outdated ? (
              <Button
                size="sm"
                disabled={!!busy || state.running}
                onClick={() =>
                  void run("install", async () => {
                    setState(await gitInstall());
                    setNotice(gt("Rebuilt Agent Native Git from the pinned source."));
                  })
                }
              >
                {busy === "install" ? (
                  <T>Building… this takes several minutes</T>
                ) : (
                  <T>Update Agent Native Git</T>
                )}
              </Button>
            ) : (
              <>
                <Button
                  size="sm"
                  disabled={!!busy}
                  onClick={() =>
                    void run("launch", async () => {
                      setState(await gitLaunch());
                      setNotice(gt("Opened Agent Native Git."));
                    })
                  }
                >
                  <ExternalLinkIcon />
                  {busy === "launch" ? <T>Opening…</T> : <T>Open</T>}
                </Button>
                {!state.running && !state.edition ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!!busy}
                    onClick={() => void run("remove", async () => setState(await gitRemove()))}
                  >
                    <T>Remove</T>
                  </Button>
                ) : null}
              </>
            )}
          </div>
        </header>

        {state?.outdated ? (
          <p role="status" className="rounded-lg border bg-muted/40 px-4 py-2.5 text-sm">
            <T>Update to the current base build. You can add agent features in Mods.</T>
          </p>
        ) : null}
        {state?.outdated && state.running ? (
          <p role="status" className="rounded-lg border bg-muted/40 px-4 py-2.5 text-sm">
            <T>Quit Agent Native Git, then update.</T>
          </p>
        ) : null}
        {state?.unavailable ? (
          <p role="status" className="rounded-lg border bg-muted/40 px-4 py-2.5 text-sm">
            {state.unavailable}
          </p>
        ) : null}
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
            {delivery.delivered ? gt("Sent a question from Agent Native Git.") : delivery.reason}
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
                      Right-click a line number or hunk in the diff and choose Ask Agent. Type your
                      question and pick an agent. Line findings appear here and on the diff, and
                      stay on this computer.
                    </T>
                  </p>
                ) : null
              ) : (
                <ul className="divide-y">
                  {shownFindings.map((finding) => (
                    <li key={finding.id} className="flex items-start justify-between gap-3 py-2">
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
                            setFindings((current) => current.filter((c) => c.id !== finding.id)),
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
        {state?.supported ? (
          <details
            className="rounded-xl border p-4"
            onToggle={(event) => setEditing(event.currentTarget.open)}
          >
            <summary className="cursor-pointer text-sm font-medium">
              <T>Edit source</T>
            </summary>
            {editing ? <GitDesktopSourceEditor /> : null}
          </details>
        ) : null}
      </div>
    </div>
  );
}

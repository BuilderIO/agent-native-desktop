import { registerAppCaptureTarget } from "@agent-native/shell";
import { T, useGT } from "gt-react";
import {
  BoxIcon,
  ExternalLinkIcon,
  MessageSquareIcon,
  RefreshCwIcon,
  SendIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SunIcon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import {
  blenderSelectionFromBridge,
  deliverBlenderMention,
  matchMentionedAssistant,
  useBlenderBridge,
} from "./blenderBridge";
import {
  blenderAction,
  blenderInstall,
  blenderLaunch,
  blenderSetMod,
  blenderStatus,
  type BlenderPendingMention,
  type BlenderStatus,
} from "./blenderClient";

export function BlenderDetailMods() {
  const gt = useGT();
  const [state, setState] = useState<BlenderStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read native desktop Blender installation state on mount.
  useEffect(() => {
    let live = true;
    void blenderStatus().then(
      (next) => {
        if (!live) return;
        setState(next);
        setError("");
      },
      (cause: unknown) => {
        if (!live) return;
        setError(cause instanceof Error ? cause.message : gt("Could not read Blender status."));
      },
    );
    return () => {
      live = false;
    };
  }, [gt]);

  async function toggleOptInMod(enabled: boolean) {
    setBusy(true);
    setError("");
    try {
      setState(await blenderSetMod(enabled));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt("Could not update Blender mod."));
    }
    setBusy(false);
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight">
          <T>Native Blender mod</T>
        </h2>
        {state?.verified ? (
          <Badge variant="outline">
            <ShieldCheckIcon className="size-3" />
            {gt("Verified · {version}", { version: state.version ?? "5.3.1" })}
          </Badge>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <article className="flex flex-wrap items-center gap-4 rounded-xl border p-4">
        <div className="min-w-52 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold">
              <T>Agent Native Bridge &amp; Scene Comments</T>
            </h3>
            {state?.modAvailable ? (
              <Badge variant="outline">
                <ShieldCheckIcon className="size-3" />
                {state.modEnabled ? <T>Opt-in enabled</T> : <T>Opt-in preview</T>}
              </Badge>
            ) : (
              <Badge variant="outline">
                <ShieldAlertIcon className="size-3" />
                <T>Temporarily paused</T>
              </Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            {state?.modAvailable ? (
              <T>
                Non-destructive Blender viewport panel with object and scene comment threads,
                explicit assistant replies, and reversible studio staging.
              </T>
            ) : (
              <T>
                The native Blender mod is temporarily disabled while safety verification completes.
                You can still install and launch official Blender cleanly without add-ons.
              </T>
            )}
          </p>
        </div>
        {state?.modAvailable ? (
          <Switch
            size="sm"
            aria-label={gt("Enable native Blender mod")}
            checked={state.modEnabled}
            disabled={busy}
            onCheckedChange={(checked) => void toggleOptInMod(checked)}
          />
        ) : null}
      </article>
    </section>
  );
}

export function BlenderSurface({ visible = true }: { readonly visible?: boolean } = {}) {
  const gt = useGT();
  const externalCaptureReason = gt("Blender runs in its own window and cannot be captured here.");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- report truthfully that external native Blender windows are not captured via Electron.
  useLayoutEffect(() => {
    if (!visible) return;
    return registerAppCaptureTarget({
      key: "editor:blender",
      appId: "blender",
      appName: "Blender",
      kind: "unsupported",
      token: "blender:external",
      unsupportedReason: externalCaptureReason,
    });
  }, [visible, externalCaptureReason]);
  const [state, setState] = useState<BlenderStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [shareSelection, setShareSelection] = useState(false);
  const [scope, setScope] = useState<"object" | "scene">("object");
  const [draft, setDraft] = useState("");
  const [sendToAssistant, setSendToAssistant] = useState(false);
  const [selectedAssistant, setSelectedAssistant] = useState("");
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState("");

  const { assistants } = useBlenderBridge(state, shareSelection, setState);
  const optInActive = Boolean(state?.modAvailable);
  const liveBridge = Boolean(optInActive && state?.running && state.bridge?.ok);
  const selection = liveBridge ? blenderSelectionFromBridge(state?.bridge) : null;
  const threads = state?.bridge?.threads ?? [];
  const resolvedAssistant =
    assistants.find((entry) => entry.name === selectedAssistant)?.name ?? assistants[0]?.name ?? "";
  const resolvedThreadId =
    (activeThreadId && threads.some((t) => t.id === activeThreadId) ? activeThreadId : null) ??
    threads[threads.length - 1]?.id ??
    null;

  async function refresh() {
    try {
      setState(await blenderStatus());
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt("Could not check Blender status."));
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load native Blender status when opening the Blender companion tab.
  useEffect(() => {
    let live = true;
    void blenderStatus().then(
      (next) => {
        if (!live) return;
        setState(next);
        setError("");
      },
      (cause: unknown) => {
        if (!live) return;
        setError(cause instanceof Error ? cause.message : gt("Could not check Blender status."));
      },
    );
    return () => {
      live = false;
    };
  }, [gt]);

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label);
    setError("");
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt("Blender action failed."));
    }
    setBusy(null);
  }

  function onDraftChange(next: string, forReply: boolean) {
    if (forReply) setReplyDraft(next);
    else setDraft(next);
    const matched = matchMentionedAssistant(next, assistants);
    if (matched) {
      setSelectedAssistant(matched.name);
      setSendToAssistant(true);
    }
  }

  function insertMention(name: string, forReply: boolean) {
    const token = `@${name}`;
    const current = forReply ? replyDraft : draft;
    const next = current.toLowerCase().includes(token.toLowerCase())
      ? current
      : `${token} ${current}`.trim() + " ";
    if (forReply) setReplyDraft(next);
    else setDraft(next);
    setSelectedAssistant(name);
    setSendToAssistant(true);
  }

  async function dispatchQueuedMention(result: Record<string, unknown>) {
    const mention = result.mention as BlenderPendingMention | null | undefined;
    if (!mention?.deliveryId) return;
    const claimed = await blenderAction("claim_pending_mentions");
    const claimedList = Array.isArray(claimed.mentions)
      ? (claimed.mentions as readonly BlenderPendingMention[])
      : [];
    const target = claimedList.find((m) => m.deliveryId === mention.deliveryId) ?? mention;
    await deliverBlenderMention(target, { signal: new AbortController().signal });
  }

  async function postThread() {
    const text = draft.trim();
    if (!text) return;
    await run("post", async () => {
      const result = await blenderAction("create_thread", {
        scope,
        text,
        sendToAssistant,
        assistantName: sendToAssistant ? resolvedAssistant : "",
      });
      setDraft("");
      const created = result.thread as { id?: string } | undefined;
      if (created?.id) setActiveThreadId(created.id);
      if (sendToAssistant) {
        await dispatchQueuedMention(result);
        setNotice(gt("Sent discussion to @{name}.", { name: resolvedAssistant }));
      } else {
        setNotice(gt("Saved local Blender discussion."));
      }
      setState(await blenderStatus());
    });
  }

  async function postReply(threadId: string) {
    const text = replyDraft.trim();
    if (!text) return;
    await run("reply", async () => {
      const result = await blenderAction("reply_thread", {
        threadId,
        text,
        sendToAssistant,
        assistantName: sendToAssistant ? resolvedAssistant : "",
      });
      setReplyDraft("");
      if (sendToAssistant) {
        await dispatchQueuedMention(result);
        setNotice(gt("Sent reply to @{name}.", { name: resolvedAssistant }));
      } else {
        setNotice(gt("Saved local reply."));
      }
      setState(await blenderStatus());
    });
  }

  return (
    <div className="flex size-full min-h-0 flex-col overflow-y-auto scrollbar-gutter-both bg-background text-foreground">
      <div className="mx-auto w-full max-w-4xl space-y-6 px-6 py-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b pb-5">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">
                <T>Blender</T>
              </h1>
              {state?.verified ? (
                <Badge variant="outline">
                  <ShieldCheckIcon className="size-3" />
                  {gt("Official {version} · Verified", { version: state.version ?? "5.3.1" })}
                </Badge>
              ) : null}
            </div>
            <p className="text-sm text-muted-foreground">
              <T>
                Native macOS desktop app. Installs official verified Blender and launches cleanly
                without modifying your scenes.
              </T>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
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
                    const next = await blenderInstall();
                    setState(next);
                    setNotice(gt("Installed and verified official Blender 5.3.1."));
                  })
                }
              >
                {busy === "install" ? <T>Installing verified Blender…</T> : <T>Install Blender</T>}
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={!!busy}
                onClick={() =>
                  void run("launch", async () => {
                    const next = await blenderLaunch(optInActive ? state.modEnabled : undefined);
                    setState(next);
                    setNotice(
                      optInActive && next.modEnabled
                        ? gt("Launched official Blender with opt-in bridge.")
                        : gt("Launched official Blender without add-on scripts."),
                    );
                  })
                }
              >
                <ExternalLinkIcon />
                {busy === "launch" ? <T>Launching…</T> : <T>Launch Blender</T>}
              </Button>
            )}
          </div>
        </header>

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

        {!optInActive ? (
          <section className="space-y-2 rounded-xl border p-4">
            <div className="flex items-center gap-2">
              <ShieldAlertIcon className="size-4 text-muted-foreground" />
              <h2 className="font-semibold">
                <T>Native Blender mod temporarily paused</T>
              </h2>
            </div>
            <p className="text-sm text-muted-foreground">
              <T>
                Apply, Revert, and in-scene bridge actions are disabled while safety verification
                completes. Previously installed add-on scripts are removed automatically without
                modifying any open Blender files.
              </T>
            </p>
          </section>
        ) : (
          <div className="space-y-4">
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <BoxIcon className="size-4 text-muted-foreground" />
                <span className="font-medium">
                  {selection ? (
                    `${selection.kind === "object" ? gt("Object") : gt("Scene")}: ${selection.title}`
                  ) : (
                    <T>Bridge idle</T>
                  )}
                </span>
                {liveBridge ? (
                  <label className="ml-2 inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                    <Switch
                      size="sm"
                      aria-label={gt("Share selection with chat")}
                      checked={shareSelection}
                      onCheckedChange={setShareSelection}
                    />
                    <T>Share selection with chat</T>
                  </label>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <Switch
                    size="sm"
                    aria-label={gt("Opt-in Blender bridge")}
                    checked={Boolean(state?.modEnabled)}
                    disabled={!!busy}
                    onCheckedChange={(checked) =>
                      void run("mod", async () => {
                        setState(await blenderSetMod(checked));
                      })
                    }
                  />
                  <T>Bridge add-on</T>
                </label>
                {liveBridge ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!!busy}
                      onClick={() =>
                        void run("apply", async () => {
                          await blenderAction("apply_studio_showcase");
                          setState(await blenderStatus());
                          setNotice(gt("Applied non-destructive studio staging."));
                        })
                      }
                    >
                      <SunIcon className="size-3.5" />
                      <T>Studio</T>
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!!busy}
                      onClick={() =>
                        void run("revert", async () => {
                          await blenderAction("revert_changes");
                          setState(await blenderStatus());
                          setNotice(gt("Reverted Blender studio changes."));
                        })
                      }
                    >
                      <Undo2Icon className="size-3.5" />
                      <T>Revert</T>
                    </Button>
                  </>
                ) : null}
              </div>
            </section>

            {liveBridge ? (
              <section className="space-y-4 rounded-xl border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <MessageSquareIcon className="size-4 text-muted-foreground" />
                    <h2 className="text-sm font-semibold">
                      <T>Scene &amp; object discussions</T>
                    </h2>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      size="xs"
                      variant={scope === "object" ? "secondary" : "ghost"}
                      onClick={() => setScope("object")}
                    >
                      <T>Object</T>
                    </Button>
                    <Button
                      size="xs"
                      variant={scope === "scene" ? "secondary" : "ghost"}
                      onClick={() => setScope("scene")}
                    >
                      <T>Scene</T>
                    </Button>
                  </div>
                </div>

                <div className="space-y-2">
                  <Input
                    value={draft}
                    placeholder={
                      scope === "object" && selection?.kind === "object"
                        ? gt("Comment on {name}…", { name: selection.title })
                        : gt("Comment on scene…")
                    }
                    onChange={(event) => onDraftChange(event.target.value, false)}
                  />
                  {assistants.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {assistants.slice(0, 6).map((assistant) => (
                        <Button
                          key={assistant.handle}
                          size="xs"
                          variant="outline"
                          onClick={() => insertMention(assistant.name, false)}
                        >
                          @{assistant.name}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                        <Switch
                          size="sm"
                          aria-label={gt("Send to assistant")}
                          checked={sendToAssistant}
                          disabled={assistants.length === 0 && !sendToAssistant}
                          onCheckedChange={setSendToAssistant}
                        />
                        <T>Send to assistant</T>
                      </label>
                      {sendToAssistant && resolvedAssistant ? (
                        <Badge variant="outline">@{resolvedAssistant}</Badge>
                      ) : null}
                    </div>
                    <Button
                      size="sm"
                      disabled={!!busy || !draft.trim() || (sendToAssistant && !resolvedAssistant)}
                      onClick={() => void postThread()}
                    >
                      <SendIcon className="size-3.5" />
                      {sendToAssistant && resolvedAssistant
                        ? gt("Send to @{name}", { name: resolvedAssistant })
                        : gt("Save local comment")}
                    </Button>
                  </div>
                </div>

                {threads.length > 0 ? (
                  <div className="space-y-2 border-t pt-3">
                    {threads.map((thread) => {
                      const open = thread.id === resolvedThreadId;
                      return (
                        <article key={thread.id} className="space-y-2 rounded-lg border p-3">
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              className="text-left text-xs font-semibold hover:underline"
                              onClick={() => setActiveThreadId(thread.id)}
                            >
                              {thread.target ?? state?.bridge?.scene ?? gt("Scene")} ·{" "}
                              {thread.messages.length}
                            </button>
                            {thread.target ? (
                              <Button
                                size="xs"
                                variant="ghost"
                                disabled={!!busy}
                                onClick={() =>
                                  void run("focus", async () => {
                                    await blenderAction("select_object", { name: thread.target });
                                    setState(await blenderStatus());
                                  })
                                }
                              >
                                <T>Select</T>
                              </Button>
                            ) : null}
                          </div>
                          {open ? (
                            <div className="space-y-2">
                              <div className="space-y-1.5">
                                {thread.messages.map((msg) => (
                                  <p key={msg.id} className="text-xs text-muted-foreground">
                                    <span className="font-medium text-foreground">
                                      {msg.author}:
                                    </span>{" "}
                                    {msg.body}
                                  </p>
                                ))}
                              </div>
                              <div className="flex items-center gap-2">
                                <Input
                                  value={replyDraft}
                                  placeholder={gt("Write a reply…")}
                                  onChange={(event) => onDraftChange(event.target.value, true)}
                                />
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={
                                    !!busy ||
                                    !replyDraft.trim() ||
                                    (sendToAssistant && !resolvedAssistant)
                                  }
                                  onClick={() => void postReply(thread.id)}
                                >
                                  {sendToAssistant && resolvedAssistant
                                    ? gt("Send reply")
                                    : gt("Reply locally")}
                                </Button>
                              </div>
                            </div>
                          ) : null}
                        </article>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

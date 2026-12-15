import { registerAppCaptureTarget } from "@agent-native/shell";
import { T, useGT } from "gt-react";
import {
  BotIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  KeyboardIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import {
  mailspringInstall,
  mailspringLaunch,
  mailspringRevealSource,
  mailspringRevertSource,
  mailspringSetAgents,
  mailspringSetMod,
  mailspringStatus,
  type MailspringStatus,
} from "./mailspringClient";

function useMailspring() {
  const gt = useGT();
  const [state, setState] = useState<MailspringStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read native desktop Mailspring state when the tab opens.
  useEffect(() => {
    let live = true;
    void mailspringStatus().then(
      (next) => {
        if (!live) return;
        setState(next);
        setError("");
      },
      (cause: unknown) => {
        if (!live) return;
        setError(cause instanceof Error ? cause.message : gt("Could not check Mailspring."));
      },
    );
    return () => {
      live = false;
    };
  }, [gt]);

  async function run(label: string, work: () => Promise<MailspringStatus>) {
    setBusy(label);
    setError("");
    try {
      setState(await work());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt("Mailspring action failed."));
    }
    setBusy(null);
  }

  return { state, busy, error, run };
}

function ModRow({
  state,
  busy,
  run,
}: {
  readonly state: MailspringStatus | null;
  readonly busy: string | null;
  readonly run: ReturnType<typeof useMailspring>["run"];
}) {
  const gt = useGT();
  return (
    <div className="space-y-3">
      <article className="flex flex-wrap items-center gap-4 rounded-xl border p-4">
        <div className="min-w-52 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <KeyboardIcon className="size-4 text-muted-foreground" />
            <h3 className="font-semibold">
              <T>Keyboard palette</T>
            </h3>
          </div>
          <p className="text-sm text-muted-foreground">
            <T>
              Press Cmd+Shift+P in Mailspring to find any mail command and run it. Turn it off to
              return to stock Mailspring.
            </T>
          </p>
        </div>
        <Switch
          size="sm"
          aria-label={gt("Enable keyboard palette")}
          checked={Boolean(state?.modEnabled)}
          disabled={!state?.installed || busy !== null}
          onCheckedChange={(checked) => void run("mod", () => mailspringSetMod(checked))}
        />
      </article>
      <article className="flex flex-wrap items-center gap-4 rounded-xl border p-4">
        <div className="min-w-52 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            <BotIcon className="size-4 text-muted-foreground" />
            <h3 className="font-semibold">
              <T>Local agents</T>
            </h3>
            {state?.agentsEnabled ? (
              <Badge variant="outline">
                <T>Read-only</T>
              </Badge>
            ) : null}
          </div>
          <p className="text-sm text-muted-foreground">
            {state?.agentsConnected ? (
              <T>
                Connected. Agent Native's agents can search and read your mail while Mailspring is
                open. Turn it off to disconnect right away.
              </T>
            ) : state?.agentsEnabled ? (
              <T>
                Agent Native's agents connect once Mailspring is open and has an account. They can
                search and read but never send, move or delete.
              </T>
            ) : state?.running ? (
              <T>Close Mailspring to turn this on, then open it again.</T>
            ) : (
              <T>
                Let Agent Native's agents on this Mac read your mail through Mailspring's own local
                MCP server. They can search and read but never send, move or delete.
              </T>
            )}
          </p>
        </div>
        <Switch
          size="sm"
          aria-label={gt("Allow local agents to read mail")}
          checked={Boolean(state?.agentsEnabled)}
          disabled={!state?.installed || (state.running && !state.agentsEnabled) || busy !== null}
          onCheckedChange={(checked) => void run("agents", () => mailspringSetAgents(checked))}
        />
      </article>
    </div>
  );
}

export function MailspringDetailMods() {
  const { state, busy, error, run } = useMailspring();
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold tracking-tight">
        <T>Mailspring mods</T>
      </h2>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <ModRow state={state} busy={busy} run={run} />
    </section>
  );
}

export function MailspringSurface({ visible = true }: { readonly visible?: boolean } = {}) {
  const gt = useGT();
  const reason = gt("Mailspring runs in its own window and cannot be captured here.");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Report that the native Mailspring window is not captured.
  useLayoutEffect(() => {
    if (!visible) return;
    return registerAppCaptureTarget({
      key: "editor:mailspring",
      appId: "mailspring",
      appName: "Mailspring",
      kind: "unsupported",
      token: "mailspring:external",
      unsupportedReason: reason,
    });
  }, [visible, reason]);
  const { state, busy, error, run } = useMailspring();

  return (
    <div className="flex size-full min-h-0 flex-col overflow-y-auto scrollbar-gutter-both bg-background text-foreground">
      <div className="mx-auto w-full max-w-4xl space-y-6 px-6 py-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b pb-5">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">
                <T>Mailspring</T>
              </h1>
              {state?.installed && state.engineVerified ? (
                <Badge variant="outline">
                  <ShieldCheckIcon className="size-3" />
                  {gt("Built from {version} · Engine verified", { version: state.version })}
                </Badge>
              ) : null}
            </div>
            <p className="text-sm text-muted-foreground">
              <T>
                Unofficial build of the open-source Mailspring. Agent Native builds the pinned
                source on this Mac and opens it in its own window.
              </T>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void run("refresh", mailspringStatus)}
            >
              <RefreshCwIcon className={busy === "refresh" ? "animate-spin" : ""} />
              <T>Refresh</T>
            </Button>
            {!state?.installed ? (
              <Button
                size="sm"
                disabled={busy !== null || state?.supported === false}
                onClick={() => void run("install", mailspringInstall)}
              >
                {busy === "install" ? <T>Building Mailspring…</T> : <T>Get Mailspring</T>}
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={busy !== null}
                onClick={() => void run("launch", () => mailspringLaunch(state.modEnabled))}
              >
                <ExternalLinkIcon />
                {busy === "launch" ? (
                  <T>Opening…</T>
                ) : state.running ? (
                  <T>Mailspring is open</T>
                ) : (
                  <T>Open Mailspring</T>
                )}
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
        {state?.supported === false ? (
          <p role="status" className="rounded-lg border bg-muted/40 px-4 py-2.5 text-sm">
            <T>Mailspring needs Agent Native on an Apple silicon Mac.</T>
          </p>
        ) : null}
        {state?.installed && state.restartNeeded ? (
          <p role="status" className="rounded-lg border bg-muted/40 px-4 py-2.5 text-sm">
            <T>Reopen Mailspring to apply your changes.</T>
          </p>
        ) : null}

        <ModRow state={state} busy={busy} run={run} />

        {state?.installed ? (
          <section className="space-y-3 rounded-xl border p-4">
            <h2 className="font-semibold">
              <T>Source</T>
            </h2>
            <p className="text-sm text-muted-foreground">
              {gt(
                "Mailspring {version} is GPL-3.0. Its source is on your disk, so you can edit it and reopen the app.",
                { version: state.version },
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void run("reveal", mailspringRevealSource)}
              >
                <FolderOpenIcon />
                <T>Show source</T>
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null || state.running || !state.sourceChanged}
                onClick={() => void run("revert", mailspringRevertSource)}
              >
                <Undo2Icon />
                <T>Revert my edits</T>
              </Button>
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

import { nativeRemoval } from "./removalRecovery";
import { registerAppCaptureTarget } from "@agent-native/shell";
import { T, useGT } from "gt-react";
import {
  ExternalLinkIcon,
  FolderOpenIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { NativeMods, type NativeMod } from "./NativeMods";
import {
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

  async function run(
    label: string,
    work: () => Promise<MailspringStatus>,
    verify?: keyof MailspringStatus,
  ) {
    setBusy(label);
    setError("");
    const next = await work()
      .catch((cause: unknown) => {
        if (verify) throw cause;
        setError(cause instanceof Error ? cause.message : gt("Mailspring action failed."));
      })
      .finally(() => setBusy(null));
    if (!next) return;
    setState(next);
    if (verify && (!next.installed || !next[verify]))
      throw new Error(gt("Something went wrong. Try again."));
  }

  return { state, busy, error, run, setState };
}

export function MailspringDetailMods() {
  const { state, run, error, busy, setState } = useMailspring();
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <MailspringCards state={state} busy={busy} run={run} setState={setState} />
    </>
  );
}

function MailspringCards({
  setState,
  state,
  busy,
  run,
}: Pick<ReturnType<typeof useMailspring>, "state" | "busy" | "run" | "setState">) {
  const gt = useGT();
  const remove = nativeRemoval<MailspringStatus>("mailspring", setState);
  const mods: NativeMod[] = state
    ? [
        {
          id: "keyboard-palette",
          name: gt("Mail commands"),
          screenshotName: gt("Mailspring's Mail commands palette listing mail actions"),
          summary: gt("Type an action and apply it to the selected message."),
          installed: state.modEnabled,
          unavailable: state.installed ? undefined : gt("Mailspring is not installed."),
          get: () => run("mod", () => mailspringSetMod(true), "modEnabled"),
          remove: remove("keyboard-palette", "modEnabled", () => mailspringSetMod(false)),
        },
        {
          id: "mailspring-smart-followups",
          name: gt("Follow-up nudges"),
          screenshotName: gt("Mailspring sent threads with inline follow-up nudges"),
          summary: gt(
            "Flag sent threads still awaiting a reply with one-click snooze or follow-up draft.",
          ),
          installed: state.smartFollowupsEnabled === true,
          unavailable: state.installed ? undefined : gt("Mailspring is not installed."),
          get: () =>
            run(
              "smart-followups",
              () => mailspringSetMod(true, "mailspring-smart-followups"),
              "smartFollowupsEnabled",
            ),
          remove: remove("mailspring-smart-followups", "smartFollowupsEnabled", () =>
            mailspringSetMod(false, "mailspring-smart-followups"),
          ),
        },
        {
          id: "split-inbox",
          name: gt("Split inbox"),
          screenshotName: gt("Split inbox"),
          summary: gt(
            "Switch from a crowded inbox to conversations with people while newsletters wait in their own view.",
          ),
          installed: state.splitInboxEnabled === true,
          unavailable: state.installed ? undefined : gt("Mailspring is not installed."),
          get: () =>
            run(
              "split-inbox",
              () => mailspringSetMod(true, "mailspring-split-inbox"),
              "splitInboxEnabled",
            ),
          remove: remove("split-inbox", "splitInboxEnabled", () =>
            mailspringSetMod(false, "mailspring-split-inbox"),
          ),
        },
        {
          id: "check-recipients",
          name: gt("Check recipients"),
          screenshotName: gt("Reply recipients in Mailspring"),
          summary: gt(
            "Catch a reply headed to the whole group and switch to the sender before sending.",
          ),
          installed: state.checkRecipientsEnabled === true,
          unavailable: state.installed ? undefined : gt("Mailspring is not installed."),
          get: () =>
            run(
              "check-recipients",
              () => mailspringSetMod(true, "mailspring-check-recipients"),
              "checkRecipientsEnabled",
            ),
          remove: remove("check-recipients", "checkRecipientsEnabled", () =>
            mailspringSetMod(false, "mailspring-check-recipients"),
          ),
        },
        {
          id: "local-agents",
          name: gt("Read-only mail assistant"),
          status: state.agentsConnected
            ? gt("Connected. Clear the selection and close the thread to stop sharing.")
            : undefined,
          summary: gt(
            "Ask about selected threads only. The assistant can’t search, send, move or delete mail.",
          ),
          installed: state.agentsEnabled,
          unavailable: !state.installed
            ? gt("Mailspring is not installed.")
            : state.running
              ? gt("Close Mailspring to turn this on, then open it again.")
              : undefined,
          consent: gt(
            "Allow assistants to read the open thread or up to 20 selected threads in Mailspring? They can’t search, send, move or delete mail.",
          ),
          get: () => run("agents", () => mailspringSetAgents(true), "agentsEnabled"),
          remove: remove("local-agents", "agentsEnabled", () => mailspringSetAgents(false)),
        },
      ]
    : [];
  return <NativeMods appId="mailspring" mods={mods} busy={!!busy} />;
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
  const { state, busy, error, run, setState } = useMailspring();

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
            {state?.installed ? (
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
            ) : state ? (
              <Badge variant="outline">{gt("Not installed")}</Badge>
            ) : null}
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

        <MailspringCards state={state} busy={busy} run={run} setState={setState} />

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

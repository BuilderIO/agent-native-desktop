import { ModArtwork } from "./ModArtwork";
import { useGT } from "gt-react";
import { CheckIcon, MessageSquareIcon, PlusIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { requestConfirmDialog } from "~/confirmDialog";
import { randomUUID } from "~/lib/utils";
import { Button } from "../ui/button";
import { ModAction } from "./ModListing";
import { setEditor } from "./library";
import { source } from "./sourceClient";
import { useSourceChat } from "./useSourceChat";

type Props = { appId: string; version: string; visible: boolean };
type Styles = {
  css: string;
  saved: boolean;
  enabled: boolean;
  needsReview: boolean;
  preview?: string | undefined;
  rejectedDraft?: boolean;
  draft?: boolean;
};

function readStyles(reply: Awaited<ReturnType<typeof source>>): Styles {
  const { css, saved, enabled, needsReview } = reply;
  if (
    typeof css !== "string" ||
    typeof saved !== "boolean" ||
    typeof enabled !== "boolean" ||
    typeof needsReview !== "boolean"
  )
    throw new Error("Invalid style status");
  return { css, saved, enabled, needsReview, draft: reply.styleDraft === true };
}

function connectStyles(appId: string, css: string, report: (ok: boolean | null) => void) {
  const tab = document.querySelector(`[data-style-tab="${CSS.escape(appId)}"]`);
  const frame = tab?.querySelector("iframe");
  const origin = `${window.location.protocol}//${appId}.artcraft.invalid`;
  const channel = "artcraft:styles";
  let id: string | undefined;
  let applying = false;
  let timer: number | undefined;

  function finish(ok: boolean) {
    window.clearTimeout(timer);
    id = undefined;
    report(ok);
  }
  function send(action: "hello" | "apply") {
    const guest = frame?.contentWindow;
    if (!guest) return finish(false);
    try {
      const message = action === "hello" ? { channel, action, id } : { channel, action, id, css };
      guest.postMessage(message, origin);
    } catch {
      finish(false);
    }
  }
  function start() {
    window.clearTimeout(timer);
    id = randomUUID();
    applying = false;
    timer = window.setTimeout(() => finish(false), 5000);
    send("hello");
  }
  function reload() {
    report(null);
    start();
  }
  function receive(event: MessageEvent) {
    if (
      !id ||
      event.origin !== origin ||
      event.source !== frame?.contentWindow ||
      event.data?.channel !== channel ||
      event.data.id !== id
    )
      return;
    const { action } = event.data;
    if (!applying && action === "ready") {
      applying = true;
      send("apply");
    } else if (applying && (action === "ack" || action === "error")) {
      finish(action === "ack");
    }
  }
  window.addEventListener("message", receive);
  frame?.addEventListener("load", reload);
  start();
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("message", receive);
    frame?.removeEventListener("load", reload);
  };
}

// The drawer slot mounts in the same commit as visible changes. Recheck it after commit.
const subscribe = () => () => {};

export function EditorStyles(props: Props) {
  return <StyleSession key={props.appId + ":" + props.version} {...props} />;
}

function StyleSession({ appId, version, visible }: Props) {
  const gt = useGT();
  const [styles, setStyles] = useState<Styles | null>(null);
  const [result, setResult] = useState<{ styles: Styles; ok: boolean } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const target = useSyncExternalStore(subscribe, () =>
    visible ? document.querySelector(`[data-style-controls="${CSS.escape(appId)}"]`) : null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the saved style even when the drawer is closed.
  useEffect(() => {
    if (loadFailed) return;
    let active = true;
    void source({ action: "styleStatus", id: appId, version })
      .then(readStyles)
      .then(
        (value) => {
          if (active) setStyles(value);
        },
        () => {
          if (active) setLoadFailed(true);
        },
      );
    return () => {
      active = false;
    };
  }, [appId, version, loadFailed]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A newly loaded editor document must acknowledge its own copy of the CSS.
  useEffect(() => {
    if (!styles) return;
    const css =
      styles.preview ?? (styles.enabled && styles.saved && !styles.needsReview ? styles.css : "");
    return connectStyles(appId, css, (ok) => setResult(ok === null ? null : { styles, ok }));
  }, [appId, styles]);

  if (!target) return null;
  const preview = styles?.preview;
  const applied = result?.styles === styles ? result.ok : null;
  const working =
    editing || styles?.saved || styles?.draft || preview !== undefined || styles?.rejectedDraft;
  const failed = loadFailed || applied === false;
  const scope = { id: appId, version };

  async function run(work: () => Promise<void>, failure: string) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch {
      setError(failure);
    }
    setBusy(false);
  }

  function change(action: "styleSave" | "styleDiscard" | "styleEnable", enabled?: boolean) {
    return run(
      async () => {
        if (action === "styleEnable") {
          if (enabled === undefined) return;
          setStyles(readStyles(await source({ ...scope, action, enabled })));
          return;
        }
        if (preview === undefined) {
          if (action !== "styleDiscard") return;
          const { draftDigest } = await source({ ...scope, action: "styleDraftDigest" });
          if (!draftDigest) throw new Error("Missing style draft");
          if (!(await requestConfirmDialog(gt`Discard unsaved style changes?`))) return;
          setStyles(readStyles(await source({ ...scope, action, reviewedDigest: draftDigest })));
          setEditing(false);
          return;
        }
        if (action === "styleSave" && !applied) return;
        if (
          action === "styleDiscard" &&
          !(await requestConfirmDialog(gt`Discard unsaved style changes?`))
        )
          return;
        setStyles(readStyles(await source({ ...scope, action, reviewedCss: preview })));
        setEditing(false);
      },
      gt`Couldn’t finish this step. Try again or review your changes.`,
    );
  }
  function tryPreview() {
    if (!styles) return;
    void run(
      async () => {
        const reply = await source({ action: "stylePreview", ...scope }).catch(() => null);
        if (typeof reply?.css !== "string") {
          // The agent replaced the last preview. Restore the saved appearance and
          // require a fresh draft fingerprint before Discard can change the file.
          setStyles({ ...styles, preview: undefined, rejectedDraft: true });
          throw new Error("Invalid style preview");
        }
        setStyles({ ...styles, preview: reply.css, rejectedDraft: false });
      },
      gt`Ask your agent to fix the styles or discard these changes.`,
    );
  }

  return createPortal(
    <section
      data-style-edit={working || undefined}
      className="space-y-2 text-sm"
      aria-busy={busy || (!failed && applied === null)}
    >
      {working ? (
        <div className="flex items-center gap-3 pb-1">
          <ModArtwork small id={appId + ":styles"} />
          <h3 className="min-w-0 flex-1 font-semibold tracking-tight">{gt`Custom styles`}</h3>
          {styles?.saved && !styles.needsReview && preview === undefined ? (
            <ModAction
              name={gt`Custom styles`}
              installed={styles.enabled}
              disabled={busy}
              onChange={(enable) => void change("styleEnable", enable)}
              pause
            />
          ) : null}
        </div>
      ) : null}
      {styles?.needsReview && preview === undefined ? (
        <p className="text-xs text-muted-foreground">
          {gt`This app was updated. Preview your styles again before keeping them.`}
        </p>
      ) : null}
      {failed || error ? (
        <p role="alert" className="text-xs text-destructive">
          {error || gt`Could not apply styles. Try again.`}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {failed ? (
          <Button
            size="compact"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setError("");
              if (styles) setStyles({ ...styles });
              else {
                setLoadFailed(false);
              }
            }}
          >
            {gt`Retry`}
          </Button>
        ) : null}
        {styles && (preview === undefined || error || failed) ? (
          <StyleChat
            appId={appId}
            version={version}
            busy={busy}
            run={run}
            editing={!!working}
            onEdit={() => setEditing(true)}
          />
        ) : null}
        {styles && working && !failed ? (
          <Button size="compact" variant="outline" disabled={busy} onClick={tryPreview}>
            {gt`Preview`}
          </Button>
        ) : null}
        {preview !== undefined || styles?.rejectedDraft ? (
          <>
            {preview !== undefined && applied && !error ? (
              <Button size="compact" disabled={busy} onClick={() => void change("styleSave")}>
                <CheckIcon />
                {gt`Keep`}
              </Button>
            ) : null}
            <Button
              size="compact"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => void change("styleDiscard")}
            >
              {gt`Discard`}
            </Button>
          </>
        ) : null}
      </div>
    </section>,
    target,
  );
}

function StyleChat({
  onEdit,
  editing,
  appId,
  version,
  busy,
  run,
}: {
  appId: string;
  version: string;
  busy: boolean;
  onEdit: () => void;
  editing: boolean;
  run: (work: () => Promise<void>, failure: string) => Promise<void>;
}) {
  const gt = useGT();
  const chat = useSourceChat();
  function edit() {
    void run(
      async () => {
        const { workspace } = await source({ action: "styleWorkspace", id: appId, version });
        if (!workspace) throw new Error("Missing style workspace");
        await chat(workspace, "");
        onEdit();
        setEditor(appId, true, workspace);
      },
      gt`Could not open the style workspace.`,
    );
  }
  if (!editing)
    return (
      <Button className="w-full" variant="outline" disabled={busy} onClick={edit}>
        <PlusIcon />
        {gt`Make your own mod`}
      </Button>
    );
  return (
    <Button size="compact" variant="outline" disabled={busy} onClick={edit}>
      <MessageSquareIcon />
      {gt`Edit with agent`}
    </Button>
  );
}

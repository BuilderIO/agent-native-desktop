import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { EditorFrame } from "./FigcraftTabs";
import { AppGetProgress } from "./AppGetProgress";
import { acquire, editors, useLibrary, browserMailbox } from "./library";
import { formatLauncherError, mailCraftQuitMessage } from "./launcherError";
import { source } from "./sourceClient";

const dismissed = "mailcraft.browserMailbox.dismissed";
export function MailCraftSurface({
  visible,
  browserUrl,
  pending,
}: {
  readonly visible: boolean;
  readonly browserUrl?: string;
  readonly pending?: ReadonlySet<string> | undefined;
}) {
  const gt = useGT();
  const app = editors.find((item) => item.id === "mailcraft")!;
  const { getting, cancelEditorGet } = useLibrary();
  const building = getting.includes(app.id);
  const [failure, setFailure] = useState("");
  function getForMac() {
    setFailure("");
    void acquire(app, {
      action: "get",
      direct: true,
      current: () => true,
      reportIssue: (message) =>
        setFailure(
          message === mailCraftQuitMessage() ? message : gt`Could not install the Mac app`,
        ),
    });
  }
  const [ready, setReady] = useState<{ previous: boolean }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Recheck the installed bundle after Get finishes or is cancelled.
  useEffect(() => {
    if (!browserUrl || building) return;
    let current = true;
    void source({ action: "editorStatus", id: "mailcraft" })
      .then((status) => {
        if (current)
          setReady(status.nativeReady ? { previous: !!status.mailcraftPrevious } : undefined);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [browserUrl, building]);
  if (!browserUrl) return <NativeEdition visible={visible} />;
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-center gap-2 p-2">
        {building ? (
          <AppGetProgress
            appId={app.id}
            name={app.name}
            actionLabel={gt`Get MailCraft for Mac`}
            label={gt`Preparing…`}
            onCancel={cancelEditorGet.get(app.id)}
          />
        ) : ready ? (
          <NativeEdition visible={visible} besideBrowser hasPrevious={ready.previous} />
        ) : failure ? (
          <>
            <p role="alert">{failure}</p>
            <Button onClick={getForMac}>{gt`Try again`}</Button>
            <Button variant="ghost" onClick={() => setFailure("")}>{gt`Dismiss`}</Button>
          </>
        ) : (
          <Button onClick={getForMac}>{gt`Get MailCraft for Mac`}</Button>
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        <EditorFrame
          visible={visible}
          editorId={app.id}
          pending={pending}
          name={app.name}
          url={browserUrl}
          unified={false}
          appearance={undefined}
        />
      </div>
    </div>
  );
}
function NativeEdition({
  visible,
  besideBrowser = false,
  hasPrevious = false,
}: {
  visible: boolean;
  besideBrowser?: boolean;
  hasPrevious?: boolean;
}) {
  const gt = useGT();
  const [present, setPresent] = useState<boolean | undefined>(besideBrowser || undefined);
  const [transfer, setTransfer] = useState(() => !localStorage.getItem(dismissed));
  const [previous, setPrevious] = useState(hasPrevious);
  const [copies, setCopies] = useState<readonly { id: string; date: number }[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const started = useRef(besideBrowser);
  const probe = useRef<HTMLIFrameElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Ask the guest storage partition once, without starting the editor.
  useEffect(() => {
    if (present !== undefined) return;
    function receive(event: MessageEvent) {
      if (event.source !== probe.current?.contentWindow || event.data?.type !== "mailcraft-storage")
        return;
      localStorage.setItem("mailcraft.hasBrowserMailbox", String(event.data.present !== false));
      setPresent(event.data.present !== false);
    }
    window.addEventListener("message", receive);
    if (probe.current)
      probe.current.src = location.protocol + "//mailcraft.artcraft.invalid/browser-mailbox";
    const timer = setTimeout(() => setPresent(true), 5000);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("message", receive);
    };
  }, [present]);
  async function open(
    action: "native" | "bring" | "choose" | "browser" | "previous",
    mailboxId?: string,
  ) {
    setBusy(true);
    setError("");
    try {
      if (action === "browser") {
        await browserMailbox();
      } else {
        const result = await source({
          ...(mailboxId && { mailboxId }),
          action:
            action === "bring"
              ? "mailcraftBringMail"
              : action === "previous"
                ? "mailcraftPreviousMailbox"
                : action === "choose"
                  ? "mailcraftChooseMailbox"
                  : "mailcraftLaunch",
        });
        if (result.mailcraftCopies) {
          setPrevious(result.mailcraftCopies.length > 0);
          setCopies(result.mailcraftCopies);
        } else {
          setCopies([]);
          setPrevious(!!result.mailcraftPrevious);
          if (result.mailcraftRunning) {
            if (present) localStorage.setItem(dismissed, "1");
            setTransfer(false);
          }
        }
      }
    } catch (cause) {
      if (action === "bring" || action === "choose") {
        const history = await source({ action: "mailcraftPreviousMailbox" }).catch(() => undefined);
        if (history?.mailcraftCopies) {
          setCopies([]);
          setPrevious(history.mailcraftCopies.length > 0);
        }
      }
      setError(formatLauncherError(cause, gt`Could not open MailCraft.`));
    }
    setBusy(false);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Launch the external process only on the first visible open.
  useEffect(() => {
    if (!visible || present === undefined || started.current) return;
    started.current = true;
    if (!present || !transfer)
      void source({ action: "mailcraftLaunch" })
        .then((result) => setPrevious(!!result.mailcraftPrevious))
        .catch((cause: unknown) =>
          setError(formatLauncherError(cause, gt`Could not open MailCraft.`)),
        );
  }, [visible, present, transfer, gt]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The native window can close while this tab stays mounted.
  useEffect(() => {
    function reopen() {
      if (present !== undefined && (!present || !transfer) && !busy) void open("native");
    }
    function showBrowser() {
      if (present && !besideBrowser && !busy) void open("browser");
    }
    window.addEventListener("mailcraft-browser-mailbox", showBrowser);
    window.addEventListener("mailcraft-open", reopen);
    return () => {
      window.removeEventListener("mailcraft-open", reopen);
      window.removeEventListener("mailcraft-browser-mailbox", showBrowser);
    };
  });
  const retry = error === mailCraftQuitMessage();
  const history = copies.length ? (
    <div className="flex max-h-48 flex-col gap-1 overflow-y-auto">
      {copies.map(({ id, date }, index) => (
        <Button
          key={id}
          disabled={busy}
          variant="outline"
          onClick={() => void open("previous", id)}
        >
          {copies.length - index} ·{" "}
          {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" }).format(
            date,
          )}
        </Button>
      ))}
    </div>
  ) : (
    previous && (
      <Button disabled={busy} variant="outline" onClick={() => void open("previous")}>
        <T>Use previous mailbox</T>
      </Button>
    )
  );
  const bring = (
    <Button disabled={busy} onClick={() => void open("bring")}>
      <T>Bring my mail</T>
    </Button>
  );
  if (besideBrowser) {
    return (
      <>
        {bring}
        <Button disabled={busy} onClick={() => void open("native")}>
          {retry ? gt`Try again` : <T>Open MailCraft for Mac</T>}
        </Button>
        <Button disabled={busy} variant="outline" onClick={() => void open("choose")}>
          <T>Choose saved copy</T>
        </Button>
        {history}
        {error && <p role="alert">{error}</p>}
      </>
    );
  }
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-4">
      <iframe
        // oxlint-disable-next-line react/iframe-missing-sandbox -- The separate MailCraft origin needs scripts and its own browser storage.
        sandbox="allow-same-origin allow-scripts allow-downloads"
        title={gt`Check for browser mail`}
        ref={probe}
        hidden
      />
      {present === undefined ? null : present && transfer ? (
        <>
          <p className="text-sm">
            <T>Copy your saved mail to MailCraft for Mac. Your browser mailbox stays as it is.</T>
          </p>
          <div className="flex flex-wrap gap-2">
            {bring}
            <Button disabled={busy} variant="outline" onClick={() => void open("browser")}>
              <T>Open browser mailbox</T>
            </Button>
            <Button disabled={busy} variant="outline" onClick={() => void open("choose")}>
              <T>Choose saved copy</T>
            </Button>
            <Button disabled={busy} variant="ghost" onClick={() => void open("native")}>
              <T>Skip</T>
            </Button>
          </div>
        </>
      ) : (
        <>
          <Button disabled={busy} onClick={() => void open("native")}>
            {retry ? gt`Try again` : <T>Open MailCraft</T>}
          </Button>
          {present && (
            <Button variant="ghost" disabled={busy} onClick={() => void open("browser")}>
              <T>Browser mailbox</T>
            </Button>
          )}
        </>
      )}
      {history}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

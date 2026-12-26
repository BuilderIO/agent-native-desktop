import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { browserMailbox } from "./library";
import { source } from "./sourceClient";

const dismissed = "mailcraft.browserMailbox.dismissed";
export function MailCraftSurface({ visible }: { readonly visible: boolean }) {
  const gt = useGT();
  const [present, setPresent] = useState<boolean>();
  const [transfer, setTransfer] = useState(() => !localStorage.getItem(dismissed));
  const [legacy, setLegacy] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const started = useRef(false);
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
  async function open(action: "native" | "choose" | "browser") {
    setBusy(true);
    setError("");
    try {
      if (action === "browser") {
        const url = new URL(await browserMailbox());
        url.searchParams.set("mailboxCopy", "1");
        setLegacy(url.href);
      } else {
        const result = await source({
          action: action === "choose" ? "mailcraftChooseMailbox" : "mailcraftLaunch",
        });
        if (result.mailcraftRunning) {
          if (present) localStorage.setItem(dismissed, "1");
          setTransfer(false);
          setLegacy("");
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Could not open MailCraft.`);
    }
    setBusy(false);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Launch the external process only on the first visible open.
  useEffect(() => {
    if (!visible || present === undefined || started.current) return;
    started.current = true;
    if (!present || !transfer)
      void source({ action: "mailcraftLaunch" }).catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : gt`Could not open MailCraft.`),
      );
  }, [visible, present, transfer, gt]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The native window can close while this tab stays mounted.
  useEffect(() => {
    function reopen() {
      if (present !== undefined && (!present || !transfer) && !busy) void open("native");
    }
    function showTransfer() {
      if (present) setTransfer(true);
    }
    window.addEventListener("mailcraft-browser-mailbox", showTransfer);
    window.addEventListener("mailcraft-open", reopen);
    return () => {
      window.removeEventListener("mailcraft-open", reopen);
      window.removeEventListener("mailcraft-browser-mailbox", showTransfer);
    };
  });
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-4">
      {present === undefined ? (
        <iframe
          // oxlint-disable-next-line react/iframe-missing-sandbox -- The separate MailCraft origin needs scripts and its own browser storage.
          sandbox="allow-same-origin allow-scripts allow-downloads"
          title={gt`Check for browser mail`}
          ref={probe}
          hidden
        />
      ) : present && transfer ? (
        <>
          <p className="text-sm">
            <T>
              Your mail from the browser version is still here. To use it in MailCraft for Mac, save
              a copy and choose it.
            </T>
          </p>
          <div className="flex flex-wrap gap-2">
            {!legacy && (
              <Button disabled={busy} onClick={() => void open("browser")}>
                <T>Open browser mailbox</T>
              </Button>
            )}
            <Button disabled={busy} variant="outline" onClick={() => void open("choose")}>
              <T>Choose saved copy</T>
            </Button>
            <Button disabled={busy} variant="ghost" onClick={() => void open("native")}>
              <T>Skip</T>
            </Button>
          </div>
          {legacy && (
            <>
              <p className="text-sm">
                <T>Press ⇧⌘S to save a copy. Changes here are temporary.</T>
              </p>
              <iframe
                // oxlint-disable-next-line react/iframe-missing-sandbox -- The separate MailCraft origin needs scripts and its own browser storage.
                sandbox="allow-same-origin allow-scripts allow-downloads"
                className="min-h-0 w-full flex-1"
                title={gt`Browser mailbox`}
                src={legacy}
              />
            </>
          )}
        </>
      ) : (
        <>
          <Button disabled={busy} onClick={() => void open("native")}>
            <T>Open MailCraft</T>
          </Button>
          {present && (
            <Button variant="ghost" onClick={() => setTransfer(true)}>
              <T>Browser mailbox</T>
            </Button>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

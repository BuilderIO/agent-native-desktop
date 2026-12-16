import { useGT } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { source } from "./sourceClient";
import { setTabEdition } from "./library";
import { hasPendingGets, subscribeToGets } from "./reviewedGetQueue";
import { copyWebsiteDrawing, drawingIsEmpty, reloadSavedDrawing } from "./drawingPreview";
import { EditorFrame } from "./FigcraftTabs";

const websiteUrl = "https://excalidraw.com/";

export function ExcalidrawEditions({
  url,
  edition,
  visible,
  pending,
}: {
  pending?: ReadonlySet<string> | undefined;
  url: string;
  edition: number;
  visible: boolean;
}) {
  const gt = useGT();
  const website = useRef<HTMLDivElement>(null);
  const local = useRef<HTMLDivElement>(null);
  const [visitedWebsite, setVisitedWebsite] = useState(url === websiteUrl);
  const [originalAt, setOriginalAt] = useState<number | null>(null);
  const [copying, setCopying] = useState(false);
  const hasLocal = url !== websiteUrl;

  const onWebsite = !hasLocal || originalAt === edition;

  const busy = useSyncExternalStore(subscribeToGets, () => hasPendingGets("excalidraw"));
  const [candidate, stage] = useState<{
    pending: ReadonlySet<string>;
    url: string;
    version: string;
  } | null>(null);
  const [ready, setReady] = useState<ReadonlySet<string> | null>(null);
  const staged = !busy && !hasLocal && candidate?.pending === pending ? candidate : null;
  const confirmCopy = useStableCallback(() =>
    requestConfirmDialog(
      gt(
        "Copy your website drawing into the empty local board? This mod can read the copy. Your website drawing stays separate.",
      ),
    ),
  );

  const refreshLocal = visible && !onWebsite && !copying;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch the edition actually committed by the host after the queue drains.
  useEffect(() => {
    if (!pending?.size || busy || (hasLocal && !refreshLocal)) return;
    const controller = new AbortController();
    const { signal } = controller;
    void source({ action: "editorStatus", id: "excalidraw" })
      .then((reply) => {
        const expected = window.location.protocol + "//excalidraw.artcraft.invalid/";
        const version = reply.activeVersion ?? reply.version;
        if (
          signal.aborted ||
          hasPendingGets("excalidraw") ||
          reply.editionUrl !== expected ||
          !version ||
          reply.previewing
        )
          return;
        if (!hasLocal) {
          stage({ pending, url: expected, version });
          return;
        }
        const frame = local.current?.querySelector("iframe");
        if (!frame || url !== expected || !reply.saved || reply.preview || reply.building) return;
        reloadSavedDrawing(frame, signal, () => {
          if (!hasPendingGets("excalidraw")) setTabEdition("excalidraw", expected, version);
        });
      })
      .catch(() => {
        /* keep the original and the reopen action */
      });
    return () => controller.abort();
  }, [busy, pending, hasLocal, refreshLocal, url]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- readiness comes from the mounted editor, not the iframe load event.
  useEffect(() => {
    if (!staged) return;
    const frame = local.current?.querySelector("iframe");
    const origin = staged.url.slice(0, -1);
    const receive = (event: MessageEvent) => {
      if (
        event.origin === origin &&
        event.source === frame?.contentWindow &&
        event.data?.channel === "excalidraw:preview-ready"
      )
        setReady(staged.pending);
    };
    window.addEventListener("message", receive);
    frame?.contentWindow?.postMessage({ channel: "excalidraw:preview-probe" }, origin);
    return () => window.removeEventListener("message", receive);
  }, [staged]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- preserve the hosted frame until the visible, empty local scene acknowledges the handoff.
  useEffect(() => {
    if (!visible || !staged || ready !== staged.pending) return;
    const from = website.current?.querySelector("iframe");
    const to = local.current?.querySelector("iframe");
    if (!from || !to) return;
    let current = true;
    const valid = () =>
      current && from.isConnected && to.isConnected && !hasPendingGets("excalidraw");
    void (async () => {
      const empty = await drawingIsEmpty(from);
      if (!valid()) return;
      if (empty === "occupied") {
        if ((await copyWebsiteDrawing(from, to, confirmCopy, valid)) !== true) return;
      } else if (empty !== true) return;
      if (valid()) setTabEdition("excalidraw", staged.url, staged.version);
    })().catch(() => {
      /* a failed copy leaves the live website visible */
    });
    return () => {
      current = false;
    };
  }, [visible, ready, staged, confirmCopy]);

  async function copy() {
    const from = website.current?.querySelector("iframe");
    const to = local.current?.querySelector("iframe");
    if (!from || !to || copying) return;
    setCopying(true);
    const result = await copyWebsiteDrawing(from, to, confirmCopy).catch(() => false);
    setCopying(false);
    if (result === undefined || !to.isConnected) return;
    if (result !== true) {
      toastManager.add({
        type: "error",
        title:
          result === "occupied"
            ? gt("The local board already has a drawing. Nothing was replaced.")
            : gt("Could not confirm the copy. Check both drawings before trying again."),
      });
    }
  }

  return (
    <div className="absolute inset-0 flex flex-col">
      {hasLocal && (
        <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1">
          <Button
            size="compact"
            variant={onWebsite ? "secondary" : "ghost"}
            aria-pressed={onWebsite}
            onClick={() => {
              setVisitedWebsite(true);
              setOriginalAt(edition);
            }}
          >
            {gt("Website drawing")}
          </Button>
          <Button
            size="compact"
            variant={onWebsite ? "ghost" : "secondary"}
            aria-pressed={!onWebsite}
            onClick={() => setOriginalAt(null)}
          >
            {gt("Local edition")}
          </Button>
          {visitedWebsite && !onWebsite && (
            <Button size="compact" variant="outline" disabled={copying} onClick={copy}>
              {gt("Copy website drawing")}
            </Button>
          )}
        </div>
      )}
      {(visitedWebsite || !hasLocal) && (
        <div className="relative min-h-0 flex-1" ref={website} hidden={!onWebsite}>
          <EditorFrame
            editorId="excalidraw"
            name="Excalidraw"
            url={websiteUrl}
            visible={visible && onWebsite}
            suspended={!onWebsite}
            unified={false}
            appearance={undefined}
          />
        </div>
      )}
      {(hasLocal || staged) && (
        <div
          className={
            staged ? "absolute inset-0 pointer-events-none opacity-0" : "relative min-h-0 flex-1"
          }
          inert={!!staged}
          ref={local}
          hidden={onWebsite && !staged}
        >
          <EditorFrame
            key={edition}
            editorId="excalidraw"
            name="Excalidraw"
            url={staged?.url ?? url}
            visible={visible && !onWebsite}
            suspended={onWebsite}
            unified={false}
            appearance={undefined}
          />
        </div>
      )}
    </div>
  );
}

import { useGT } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { requestConfirmDialog } from "~/confirmDialog";
import { toastManager } from "../ui/toast";
import { cancelledTrial } from "./localModRefresh";
import { source } from "./sourceClient";
import { setTabEdition, settleTabMods } from "./library";
import { hasPendingGets, subscribeToGets } from "./reviewedGetQueue";
import { copyWebsiteDrawing, drawingIsEmpty, reloadSavedDrawing } from "./drawingPreview";
import { publishExcalidrawEditionControls } from "./excalidrawEditionControls";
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

  const busy = useSyncExternalStore(subscribeToGets, () => hasPendingGets("excalidraw", "writes"));
  const [candidate, stage] = useState<{
    pending: ReadonlySet<string> | undefined;
    url: string;
    version: string;
  } | null>(null);
  const [ready, setReady] = useState<ReadonlySet<string> | undefined | null>(null);
  const staged = !busy && !hasLocal && candidate?.pending === pending ? candidate : null;
  const confirmCopy = useStableCallback(() =>
    requestConfirmDialog(
      gt`Copy your website drawing into the empty local board? This mod can read the copy. Your website drawing stays separate.`,
    ),
  );

  const refreshLocal = visible && !onWebsite && !copying;
  // A website tab moves to the local edition once one is active. Only the menu choice keeps the website.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetch the edition actually committed by the host after the queue drains.
  useEffect(() => {
    if (
      busy ||
      pending?.has(cancelledTrial) ||
      pending?.has("source-edition") ||
      (hasLocal && (!pending?.size || !refreshLocal))
    )
      return;
    const controller = new AbortController();
    const { signal } = controller;
    let retry: number | undefined;
    const check = () =>
      void source({ action: "editorStatus", id: "excalidraw" })
        .then((reply) => {
          const expected = window.location.protocol + "//excalidraw.artcraft.invalid/";
          const version = reply.activeVersion ?? reply.version;
          if (
            signal.aborted ||
            hasPendingGets("excalidraw", "writes") ||
            reply.editionUrl !== expected ||
            !version ||
            reply.previewing
          )
            return;
          if (!hasLocal) {
            // Wait for an in-flight mod build before staging the local edition from the website tab.
            if (reply.building) {
              retry = window.setTimeout(check, 1000);
              return;
            }
            stage({ pending, url: expected, version });
            return;
          }
          const frame = local.current?.querySelector("iframe");
          if (!frame || url !== expected || !reply.saved || reply.preview) return;
          // A build still running will publish the edition this tab is waiting for. Ask again.
          if (reply.building) {
            retry = window.setTimeout(check, 1000);
            return;
          }
          const reloaded = pending ?? new Set<string>();
          reloadSavedDrawing(
            frame,
            signal,
            () => {
              if (hasPendingGets("excalidraw", "writes")) settleTabMods("excalidraw", reloaded);
              else setTabEdition("excalidraw", expected, version, true, reloaded);
            },
            // The frame now shows the saved edition even if a later Get cancels this wait.
            () => settleTabMods("excalidraw", reloaded),
          );
        })
        .catch(() => {
          /* keep the original and the reopen action */
        });
    check();
    return () => {
      controller.abort();
      window.clearTimeout(retry);
    };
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
      current && from.isConnected && to.isConnected && !hasPendingGets("excalidraw", "writes");
    void (async () => {
      const empty = await drawingIsEmpty(from);
      if (!valid()) return;
      if (empty === "occupied") {
        if ((await copyWebsiteDrawing(from, to, undefined, valid)) !== true) return;
      } else if (empty !== true) return;
      if (valid()) setTabEdition("excalidraw", staged.url, staged.version, true);
    })().catch(() => {
      /* a failed copy leaves the live website visible */
    });
    return () => {
      current = false;
    };
  }, [visible, ready, staged]);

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
            ? gt`The local board already has a drawing. Nothing was replaced.`
            : result === "empty"
              ? gt`The website drawing is empty.`
              : gt`Could not confirm the copy. Check both drawings before trying again.`,
      });
    }
  }

  const showWebsite = useStableCallback(() => {
    setVisitedWebsite(true);
    setOriginalAt(edition);
  });
  const showLocal = useStableCallback(() => setOriginalAt(null));
  const copyNow = useStableCallback(() => void copy());
  const canCopy = visitedWebsite && !onWebsite;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the pane header hosts the edition switch while this board is the visible tab.
  useEffect(() => {
    if (!visible || !hasLocal) return;
    publishExcalidrawEditionControls({
      onWebsite,
      canCopy,
      copying,
      showWebsite,
      showLocal,
      copy: copyNow,
    });
    return () => publishExcalidrawEditionControls(null);
  }, [visible, hasLocal, onWebsite, canCopy, copying, showWebsite, showLocal, copyNow]);

  return (
    <div className="absolute inset-0 flex flex-col">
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

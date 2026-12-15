import { registerAppCaptureTarget } from "@agent-native/shell";
import { activeEditor, closeEditor } from "./library";
import { forgetEditorChats } from "./useEditorChat";
import { attachEditorBridge, isDrawingFrame } from "./editorBridge";
import { SKYLINE_ID, attachSkylineBridge } from "./skylineBridge";
import { msg } from "gt-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { m } from "~/i18n/messages";
import { toastManager } from "../ui/toast";

export type FigcraftDocument = { id: number; name: string; dirty: boolean; active: boolean };
type Command = { action: "new" } | { action: "switch" | "close" | "duplicate"; id: number };
type FigcraftSession = {
  documents: FigcraftDocument[];
  send: (command: Command) => void;
};

function readDocuments(value: unknown): FigcraftDocument[] | null {
  if (!Array.isArray(value)) return null;
  const documents: FigcraftDocument[] = [];
  const seen = new Set<number>();
  for (const tab of value) {
    if (
      !tab ||
      !Number.isSafeInteger(tab.id) ||
      seen.has(tab.id) ||
      typeof tab.name !== "string" ||
      typeof tab.dirty !== "boolean" ||
      typeof tab.active !== "boolean"
    )
      return null;
    const { id, name, dirty, active } = tab;
    seen.add(id);
    documents.push({ id, name, dirty, active });
  }
  return documents.filter((tab) => tab.active).length === 1 ? documents : null;
}

export function connectFigcraft(
  host: Window,
  guest: Window,
  origin: string,
  publish: (session: FigcraftSession | null) => void,
  declined: () => void,
  onEmpty: () => void,
) {
  const channel = "figcraft:tabs";
  let closing = false;
  function send(command: Command | { action: "sync" | "off" }) {
    if (command.action === "close") closing = true;
    if (command.action === "switch" || command.action === "new") guest.focus();
    guest.postMessage({ channel, ...command }, origin);
  }
  function receive(event: MessageEvent) {
    if (event.origin !== origin || event.source !== guest || event.data?.channel !== channel)
      return;
    if (closing && event.data.closedLastDocument === true) {
      closing = false;
      onEmpty();
      return;
    }
    const documents = readDocuments(event.data.documents);
    publish(documents ? { documents, send } : null);
    if (documents && event.data.declined === true) {
      guest.focus();
      declined();
    }
  }
  host.addEventListener("message", receive);
  send({ action: "sync" });
  return () => {
    host.removeEventListener("message", receive);
    send({ action: "off" });
    publish(null);
  };
}

let session: FigcraftSession | null = null;
const subscribers = new Set<() => void>();
function subscribe(fn: () => void) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}
function publish(next: FigcraftSession | null) {
  session = next;
  for (const fn of subscribers) fn();
}
function snapshot() {
  return session;
}
export function useFigcraftTabs() {
  return useSyncExternalStore(subscribe, snapshot);
}

function declined() {
  toastManager.add({
    type: "warning",
    title: m(msg("Unsaved changes")),
    description: m(msg("Save this file in FigCraft before closing it.")),
  });
}

type FrameProps = {
  suspended?: boolean;
  visible: boolean;
  editorId: string;
  photo?: File | undefined;
  name: string;
  url: string;
  unified: boolean;
  appearance: "light" | "dark" | null | undefined;
};

export function EditorFrame({
  suspended,
  visible,
  editorId,
  photo,
  name,
  url,
  unified,
  appearance,
}: FrameProps) {
  const container = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Chromium keeps routing keys to a focused cross-origin frame even after its parent is hidden.
  useLayoutEffect(() => {
    if (!visible) frame.current?.blur();
  }, [visible]);
  const [load, setLoad] = useState(0);
  const origin = `${window.location.protocol}//figcraft.artcraft.invalid`;
  const local = url === origin + "/";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- transfer a fresh port only to the current loaded guest.
  useLayoutEffect(() => {
    const guest = frame.current?.contentWindow;
    if (suspended || !load || !guest) return;
    const disconnect =
      editorId === SKYLINE_ID
        ? attachSkylineBridge(guest, url, () => activeEditor() === editorId)
        : attachEditorBridge(guest, editorId, name, url);
    return () => {
      forgetEditorChats(editorId);
      disconnect?.();
    };
  }, [load, editorId, name, url, suspended]);
  const tabs = useFigcraftTabs();
  const clipped = unified && local && !!tabs;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- deliver the current preference to the same editor after each navigation.
  useLayoutEffect(() => {
    if (!load || appearance === undefined) return;
    frame.current?.contentWindow?.postMessage(
      { channel: "artcraft:appearance", theme: appearance },
      url.slice(0, -1),
    );
  }, [appearance, load, url]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind the adapter to the loaded iframe and detach it without reloading the editor
  useLayoutEffect(() => {
    const guest = frame.current?.contentWindow;
    if (!load || !guest || !local || !unified) return;
    return connectFigcraft(window, guest, origin, publish, declined, () => closeEditor(editorId));
  }, [load, local, origin, unified, editorId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish only the clipped visible container rect so unified FigCraft never leaks top shell chrome.
  useLayoutEffect(() => {
    if (!visible) return;
    if (editorId === SKYLINE_ID)
      return registerAppCaptureTarget({
        key: "editor:" + editorId,
        appId: editorId,
        appName: name,
        kind: "unsupported",
        token: `${editorId}:private`,
        unsupportedReason: m(msg("Chats in this app stay private and cannot be shared.")),
      });
    const routeKind = url.includes(".artcraft.invalid") ? "local" : "hosted";
    return registerAppCaptureTarget({
      key: "editor:" + editorId,
      appId: editorId,
      appName: name,
      kind: "editor-frame",
      routeKind,
      url,
      token: `${editorId}:${url}:${load}`,
      getElement: () => container.current,
    });
  }, [visible, editorId, name, url, load]);

  return (
    <div ref={container} className="absolute inset-0 overflow-hidden">
      <iframe
        ref={frame}
        title={name}
        data-figcraft-tabs={clipped ? "unified" : undefined}
        className={
          clipped
            ? "absolute -top-[40px] h-[calc(100%+40px)] w-full border-0"
            : "size-full border-0"
        }
        // oxlint-disable-next-line react/iframe-missing-sandbox -- Separate-origin editors need scripts and their own document storage.
        sandbox="allow-scripts allow-same-origin allow-downloads"
        allow={isDrawingFrame(editorId, url) ? "clipboard-write 'src'" : undefined}
        referrerPolicy="no-referrer"
        src={
          photo ? url + "?photoCopy" : local || appearance !== undefined ? url + "?control" : url
        }
        onLoad={() => {
          if (photo)
            frame.current?.contentWindow?.postMessage(
              { channel: "photocraft:import", file: photo },
              window.location.protocol + "//photocraft.artcraft.invalid",
            );
          setLoad((n) => n + 1);
        }}
      />
    </div>
  );
}

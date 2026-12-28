import {
  cancelGuestFrameFocus,
  fulfillGuestFrameFocus,
  registerAppCaptureTarget,
  requestGuestFrameFocus,
} from "@agent-native/shell";
import {
  activeEditor,
  closeEditor,
  forgetFramePaint,
  noteFramePainted,
  noteGuestVerified,
  settleTabMods,
  setTabEdition,
  trackFramePaint,
} from "./library";
import { reportReloadPaint } from "./appRestarts";
import { onFramePainted } from "@t3tools/shared/framePaint";
import { flushSync } from "react-dom";
import { hasPendingGets, subscribeToGets } from "./reviewedGetQueue";
import { cancelledTrial, trackLocalModRefresh } from "./localModRefresh";
import { isClassicTools, refreshFigcraft } from "./figcraftRefresh";
import { forgetEditorChats } from "./useEditorChat";
import { attachEditorBridge, isDrawingFrame } from "./editorBridge";
import {
  connectEditorDirty,
  dirtyChannel,
  forgetFigcraftDirty,
  readFigcraftDirty,
  refreshPhotoCraft,
  reportFigcraftDirty,
  subscribeToFigcraftDirty,
  wakeFrame,
} from "./editorDirty";
import { connectEditorPrint, isPrintableEditor, type EditorPrintHandle } from "./editorPrint";
import {
  FLUSH_EDITORS_EVENT,
  RELOAD_EDITOR_EVENT,
  type FlushEditors,
} from "@agent-native/shell/unsavedEditors";
import { SKYLINE_ID, attachSkylineBridge } from "./skylineBridge";
import { useEditionFrozen } from "./editionFreeze";
import { msg } from "gt-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { m } from "~/i18n/messages";
import { toastManager } from "../ui/toast";

export type FigcraftDocument = { id: number; name: string; dirty: boolean; active: boolean };
type Command =
  | { action: "new" }
  | { action: "switch" | "close"; id: number; focus?: boolean }
  | { action: "duplicate"; id: number };
let syncCount = 0;
let sessionFlushCount = 0;

function connectFigcraftSession(host: Window, guest: Window, origin: string) {
  const waiting = new Map<number, () => void>();
  const onMessage = (event: MessageEvent) => {
    const data = event.data as { channel?: unknown; syncId?: unknown } | null;
    if (
      event.source !== guest ||
      event.origin !== origin ||
      data?.channel !== "figcraft:session" ||
      typeof data.syncId !== "number"
    )
      return;
    waiting.get(data.syncId)?.();
  };
  const onFlush = (event: Event) => {
    const { pending, frame } = (event as CustomEvent<FlushEditors>).detail;
    if (frame && frame.contentWindow !== guest) return;
    const syncId = ++sessionFlushCount;
    const promise = new Promise<boolean>((resolve) => {
      const settle = () => {
        clearTimeout(timer);
        waiting.delete(syncId);
        resolve(true);
      };
      const timer = setTimeout(settle, 800);
      waiting.set(syncId, settle);
      guest.postMessage({ channel: "figcraft:session", action: "flush", syncId }, origin);
    });
    pending.push(promise);
  };
  host.addEventListener("message", onMessage);
  host.addEventListener(FLUSH_EDITORS_EVENT, onFlush);
  return () => {
    host.removeEventListener("message", onMessage);
    host.removeEventListener(FLUSH_EDITORS_EVENT, onFlush);
    for (const settle of waiting.values()) settle();
    waiting.clear();
  };
}
type FigcraftSession = {
  documents: FigcraftDocument[];
  send: (command: Command) => void;
  /** Asks the guest for its current documents; false when it does not answer in time. */
  sync: (timeoutMs?: number) => Promise<boolean>;
};
const SYNC_TIMEOUT_MS = 400;
const CLOSE_TIMEOUT_MS = 2_000;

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
  focus?: {
    readonly request: () => void;
    readonly fulfill: () => void;
    readonly cancel: () => void;
  },
) {
  const channel = "figcraft:tabs";
  let hasClosed = false;
  let focusRequestedForClose = false;
  const closingIds = new Map<number, ReturnType<typeof setTimeout>>();
  function clearClose(id: number) {
    const timer = closingIds.get(id);
    if (timer !== undefined) clearTimeout(timer);
    closingIds.delete(id);
  }
  function clearAllCloses() {
    for (const timer of closingIds.values()) clearTimeout(timer);
    closingIds.clear();
  }
  function send(command: Command | { action: "sync"; syncId?: number } | { action: "off" }) {
    if (command.action === "close") {
      hasClosed = true;
      clearClose(command.id);
      closingIds.set(
        command.id,
        setTimeout(() => {
          closingIds.delete(command.id);
          if (closingIds.size === 0 && focusRequestedForClose) {
            focusRequestedForClose = false;
            focus?.cancel();
          }
        }, CLOSE_TIMEOUT_MS),
      );
      if (command.focus !== false) {
        focusRequestedForClose = true;
        focus?.request();
      }
    }
    if (
      (command.action === "switch" && command.focus !== false) ||
      command.action === "new" ||
      command.action === "duplicate"
    ) {
      if (focus) {
        focus.request();
        focus.fulfill();
      } else {
        guest.focus();
      }
    }
    const payload =
      command.action === "switch" || command.action === "close"
        ? { action: command.action, id: command.id }
        : command;
    guest.postMessage({ channel, ...payload }, origin);
  }
  // Only a reply that echoes this request's id answers it; an older read finishing late must not.
  const waiting = new Map<number, () => void>();
  function sync(timeoutMs = SYNC_TIMEOUT_MS) {
    return new Promise<boolean>((resolve) => {
      const syncId = ++syncCount;
      const timer = setTimeout(() => {
        waiting.delete(syncId);
        resolve(false);
      }, timeoutMs);
      waiting.set(syncId, () => {
        clearTimeout(timer);
        waiting.delete(syncId);
        resolve(true);
      });
      send({ action: "sync", syncId });
    });
  }
  function receive(event: MessageEvent) {
    if (event.origin !== origin || event.source !== guest || event.data?.channel !== channel)
      return;
    if (hasClosed && event.data.closedLastDocument === true) {
      hasClosed = false;
      clearAllCloses();
      if (focusRequestedForClose) {
        focusRequestedForClose = false;
        focus?.cancel();
      }
      onEmpty();
      return;
    }
    const documents = readDocuments(event.data.documents);
    if (!documents) {
      clearAllCloses();
      if (focusRequestedForClose) {
        focusRequestedForClose = false;
        focus?.cancel();
      }
    } else if (closingIds.size > 0) {
      const remainingIds = new Set(documents.map((doc) => doc.id));
      for (const id of closingIds.keys()) {
        if (!remainingIds.has(id)) clearClose(id);
      }
      if (event.data.declined === true) {
        const active = documents.find((doc) => doc.active);
        if (active) clearClose(active.id);
      }
      if (closingIds.size === 0 && focusRequestedForClose) {
        focusRequestedForClose = false;
        focus?.fulfill();
      }
    }
    publish(documents ? { documents, send, sync } : null);
    if (documents && Number.isSafeInteger(event.data.syncId)) waiting.get(event.data.syncId)?.();
    if (documents && event.data.declined === true) {
      declined();
    }
  }
  host.addEventListener("message", receive);
  send({ action: "sync" });
  return () => {
    hasClosed = false;
    clearAllCloses();
    if (focusRequestedForClose) {
      focusRequestedForClose = false;
      focus?.cancel();
    }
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
  reportFigcraftDirty(next?.documents.some((doc) => doc.dirty));
  for (const fn of subscribers) fn();
}
function snapshot() {
  return session;
}

export async function askFigcraft(
  { sync }: Pick<FigcraftSession, "sync">,
  frame: HTMLIFrameElement | null,
) {
  const wake = frame ? wakeFrame(frame) : undefined;
  let ok = false;
  try {
    ok = await sync(wake?.timeoutMs);
  } catch {
    // The request could not be sent, so the answer stays unknown.
  } finally {
    wake?.release();
  }
  if (frame) frame.dataset.unsavedSync = ok ? "ok" : "stale";
  return ok;
}

/**
 * The desktop asks before it quits or closes a window. A guest that has just been edited, or hidden,
 * may not have reported yet, so it is asked for its current documents first.
 */
if (typeof window !== "undefined") {
  window.addEventListener(FLUSH_EDITORS_EVENT, (event) => {
    const { pending, frame: only } = (event as CustomEvent<Partial<FlushEditors>>).detail ?? {};
    if (session && Array.isArray(pending)) {
      const frame = document.querySelector<HTMLIFrameElement>(
        'iframe[data-launcher-app-frame][data-editor-id="figcraft"]',
      );
      if (!only || only === frame) pending.push(askFigcraft(session, frame));
    }
  });
  // A version switch nobody confirmed asks this right before it reloads FigCraft.
  window.addEventListener("agent-native:figcraft-saved", (event) => {
    const pending = (event as CustomEvent<{ pending?: Promise<boolean>[] }>).detail?.pending;
    if (Array.isArray(pending)) pending.push(figcraftSaved());
  });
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
  pending?: ReadonlySet<string> | undefined;
  suspended?: boolean;
  visible: boolean;
  editorId: string;
  photo?: File | undefined;
  name: string;
  url: string;
  unified: boolean;
  appearance: "light" | "dark" | null | undefined;
};

function promoteFrame(replacing: { current: boolean }, activate: () => void) {
  replacing.current = true;
  try {
    flushSync(activate);
  } finally {
    replacing.current = false;
  }
}

// The last page each guest reported. A rebuilt edition reopens there instead of at its home page.
const guestRoutes = new Map<string, { readonly origin: string; readonly route: string }>();

function originOf(url: string) {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function frameSource(url: string, route: string | undefined, control: boolean) {
  if (!route) return control ? url + "?control" : url;
  const hashAt = route.indexOf("#");
  const path = hashAt < 0 ? route : route.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : route.slice(hashAt);
  const queryAt = path.indexOf("?");
  const params = (queryAt < 0 ? "" : path.slice(queryAt + 1))
    .split("&")
    .filter((part) => part && part !== "control" && !part.startsWith("control="));
  if (control) params.push("control");
  const base = url.slice(0, -1) + (queryAt < 0 ? path : path.slice(0, queryAt));
  return base + (params.length ? "?" + params.join("&") : "") + hash;
}

export function EditorFrame({
  pending,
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
  const printControl = useRef<EditorPrintHandle | null>(null);
  const visibleRef = useRef(visible);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Chromium keeps routing keys to a focused cross-origin frame even after its parent is hidden; fulfill one-shot user focus requests.
  useLayoutEffect(() => {
    visibleRef.current = visible;
    const target = frame.current;
    if (!visible) {
      if (target) cancelGuestFrameFocus(target);
      target?.blur();
      printControl.current?.onHidden();
      return;
    }
    fulfillGuestFrameFocus(editorId, target, "visible");
    printControl.current?.onVisible();
    return () => {
      if (target) cancelGuestFrameFocus(target);
    };
  }, [editorId, visible]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a reload counts as loaded only once this frame paints it.
  useLayoutEffect(() => trackFramePaint(editorId), [editorId]);
  const [load, setLoad] = useState(0);
  const [slot, setSlot] = useState(0);
  // A version switch holds every view of this editor still until it reloads them.
  const frozen = useEditionFrozen(editorId);
  const [candidate, stage] = useState<PromiseWithResolvers<HTMLIFrameElement | null> | null>(null);
  const replacing = useRef(false);
  const origin = `${window.location.protocol}//figcraft.artcraft.invalid`;
  const local = url === origin + "/";
  const [start] = useState(() => (photo ? undefined : guestRoutes.get(editorId)));
  // Only a guest served from its origin's root reopens at a remembered page.
  const route = start && url === start.origin + "/" ? start.route : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remember the guest's own page so the next edition reopens it.
  useLayoutEffect(() => {
    const guestOrigin = originOf(url);
    if (photo || !guestOrigin || guestOrigin === "null") return;
    const remember = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (
        event.source !== frame.current?.contentWindow ||
        event.origin !== guestOrigin ||
        !data ||
        typeof data !== "object"
      )
        return;
      const { channel, route: next } = data as Record<string, unknown>;
      if (
        channel !== "artcraft:route" ||
        typeof next !== "string" ||
        !next.startsWith("/") ||
        next.startsWith("//") ||
        next.length > 4096 ||
        next === "/login" ||
        next.startsWith("/login?")
      )
        return;
      guestRoutes.set(editorId, { origin: guestOrigin, route: next });
    };
    window.addEventListener("message", remember);
    return () => window.removeEventListener("message", remember);
  }, [editorId, url, photo]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- transfer a fresh port only to the current loaded guest.
  useLayoutEffect(() => {
    const guest = frame.current?.contentWindow;
    if (suspended || !load || !guest) return;
    const disconnect =
      editorId === SKYLINE_ID
        ? attachSkylineBridge(guest, url, () => activeEditor() === editorId)
        : attachEditorBridge(guest, editorId, name, url);
    return () => {
      if (!replacing.current) forgetEditorChats(editorId);
      disconnect?.();
    };
  }, [load, editorId, name, url, suspended]);
  const busy = useSyncExternalStore(
    subscribeToGets,
    () => !!pending?.size && hasPendingGets(editorId),
  );
  const reloading = useRef<ReadonlySet<string> | undefined>(undefined);
  const cancelPaint = useRef<(() => void) | undefined>(undefined);
  const ready = load > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keyboard reload and Reopen must acknowledge only the edition they requested.
  useLayoutEffect(() => {
    const target = frame.current;
    if (editorId !== "photocraft" || !target) return;
    const capture = () => {
      reloading.current = pending;
    };
    target.addEventListener(RELOAD_EDITOR_EVENT, capture);
    return () => target.removeEventListener(RELOAD_EDITOR_EVENT, capture);
  }, [editorId, pending]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a visible PhotoCraft can answer the document probe on its next animation frame.
  useLayoutEffect(() => {
    if (
      editorId !== "photocraft" ||
      !visible ||
      !ready ||
      suspended ||
      !pending?.size ||
      pending.has("source-edition") ||
      pending.has(cancelledTrial) ||
      busy ||
      frozen
    )
      return;
    const finish = trackLocalModRefresh(pending, false);
    let current = true;
    void refreshPhotoCraft(() => current && !hasPendingGets(editorId)).then((started) => {
      if (current && !started) finish();
    });
    return () => {
      current = false;
      finish();
    };
  }, [editorId, visible, ready, suspended, pending, busy, frozen]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the loaded guest, not the saved edition, owns document safety.
  useLayoutEffect(() => {
    const original = frame.current;
    if (
      !visible ||
      !load ||
      !local ||
      editorId !== "figcraft" ||
      !original ||
      !pending ||
      !isClassicTools(pending)
    )
      return;
    const finish = trackLocalModRefresh(pending, busy);
    if (busy) return finish;
    const controller = new AbortController();
    const next = Promise.withResolvers<HTMLIFrameElement | null>();
    const cancel = () => {
      controller.abort();
      next.resolve(null);
      finish();
    };
    const timer = window.setTimeout(cancel, 8000);
    void refreshFigcraft(
      original,
      () => {
        stage(next);
        return next.promise;
      },
      (version) => {
        // Keep the verified iframe mounted. Both guests confirmed the same
        // untouched first document, so the original chat still belongs to it.
        promoteFrame(replacing, () => {
          setSlot((value) => value + 1);
          stage(null);
          setLoad((value) => value + 1);
          setTabEdition(
            editorId,
            window.location.protocol + "//figcraft.artcraft.invalid/",
            version,
            true,
          );
        });
      },
      controller.signal,
    )
      .catch(() => {
        // Leave the original editor and its manual Reopen action intact.
      })
      .finally(() => {
        window.clearTimeout(timer);
        stage((current) => (current === next ? null : current));
        finish();
      });
    return () => {
      window.clearTimeout(timer);
      cancel();
    };
  }, [visible, load, local, editorId, pending, busy]);
  const tabs = useFigcraftTabs();
  const figcraftDirty = useSyncExternalStore(subscribeToFigcraftDirty, readFigcraftDirty);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- unsaved work reported by this frame ends with the frame, not with a reconnect or another kind of tabs.
  useLayoutEffect(() => {
    if (editorId === "figcraft") return forgetFigcraftDirty;
  }, [editorId]);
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
    const target = frame.current;
    const guest = target?.contentWindow;
    if (!load || !target || !guest || !local || !unified) return;
    return connectFigcraft(window, guest, origin, publish, declined, () => closeEditor(editorId), {
      request: () => requestGuestFrameFocus(target),
      fulfill: () => {
        fulfillGuestFrameFocus(editorId, target, "visible");
      },
      cancel: () => cancelGuestFrameFocus(target),
    });
  }, [load, local, origin, unified, editorId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- flush FigCraft's IndexedDB session snapshot whenever the host flushes open editors before quit, close, or update.
  useLayoutEffect(() => {
    const guest = frame.current?.contentWindow;
    if (!load || !guest || !local) return;
    return connectFigcraftSession(window, guest, origin);
  }, [load, local, origin]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind the dirty-state probe to an editor iframe that can report its state and detach it without reloading the editor
  useLayoutEffect(() => {
    const guestOrigin = originOf(url);
    const channel = dirtyChannel(editorId, unified);
    if (!load || !frame.current || !channel || !guestOrigin) return;
    return connectEditorDirty(window, frame.current, guestOrigin, channel);
  }, [load, editorId, url, unified]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind host-side printing to the allowed offline editors without loosening iframe sandbox or CSP
  useLayoutEffect(() => {
    const guestOrigin = originOf(url);
    const expectedOrigin = `${window.location.protocol}//${editorId}.artcraft.invalid`;
    if (
      !load ||
      !frame.current ||
      !isPrintableEditor(editorId) ||
      !guestOrigin ||
      guestOrigin === "null" ||
      guestOrigin !== expectedOrigin
    )
      return;
    const handle = connectEditorPrint(
      window,
      frame.current,
      editorId,
      guestOrigin,
      () => visibleRef.current,
    );
    printControl.current = handle;
    return () => {
      if (printControl.current === handle) printControl.current = null;
      handle.disconnect();
    };
  }, [load, editorId, url]);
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
      {[slot, ...(candidate ? [slot + 1] : [])].map((key) => (
        <iframe
          key={key}
          ref={key === slot ? frame : undefined}
          inert={key !== slot || frozen}
          style={
            key !== slot
              ? { position: "absolute", inset: 0, opacity: 0, pointerEvents: "none" }
              : undefined
          }
          title={name}
          data-launcher-app-frame=""
          data-editor-id={editorId}
          // FigCraft's documents, reported by the unified strip or, with original tabs, by the guest on
          // each flush. Absent means unknown, which the desktop treats as possibly unsaved.
          data-unsaved-changes={
            editorId === "figcraft" && figcraftDirty !== undefined
              ? String(figcraftDirty)
              : undefined
          }
          data-figcraft-tabs={clipped ? "unified" : undefined}
          className={
            clipped
              ? "absolute -top-[40px] h-[calc(100%+40px)] w-full border-0"
              : "size-full border-0"
          }
          sandbox={
            editorId === "super-productivity" &&
            url === window.location.protocol + "//super-productivity.artcraft.invalid/"
              ? "allow-scripts allow-same-origin allow-downloads allow-forms allow-modals"
              : "allow-scripts allow-same-origin allow-downloads"
          }
          // Both editors write the clipboard inside the copy event Cmd+C sends them.
          allow={
            isDrawingFrame(editorId, url) ||
            (editorId === "figcraft" &&
              url === window.location.protocol + "//figcraft.artcraft.invalid/")
              ? "clipboard-write 'src'"
              : editorId === "posthog" &&
                  url === window.location.protocol + "//posthog.artcraft.invalid/"
                ? "fullscreen 'src'"
                : undefined
          }
          referrerPolicy="no-referrer"
          src={
            photo ? url + "?photoCopy" : frameSource(url, route, local || appearance !== undefined)
          }
          onLoad={(event) => {
            if (key !== slot) {
              candidate?.resolve(event.currentTarget);
              return;
            }
            if (photo)
              frame.current?.contentWindow?.postMessage(
                { channel: "photocraft:import", file: photo },
                window.location.protocol + "//photocraft.artcraft.invalid",
              );
            setLoad((n) => n + 1);
            fulfillGuestFrameFocus(editorId, event.currentTarget, "load");
            // A reload counts as loaded once the guest shows content, not when its load event fires.
            const loaded = event.currentTarget;
            const requested = reloading.current;
            reloading.current = undefined;
            // A new document replaces the one a paint vouched for, and a check still waiting on
            // the old one must never certify it.
            cancelPaint.current?.();
            forgetFramePaint(editorId);
            cancelPaint.current = onFramePainted(loaded, originOf(url), (verified) => {
              if (!loaded.isConnected || frame.current !== loaded) return;
              noteFramePainted(editorId, url);
              if (verified) {
                noteGuestVerified(editorId, url);
                reportReloadPaint(editorId, loaded);
              }
              if (requested?.size) settleTabMods(editorId, requested);
            });
          }}
        />
      ))}
    </div>
  );
}

/**
 * True only when FigCraft has just answered a sync and reports open documents with none unsaved.
 * No answer in time means the state is unknown, so this is false.
 */
export async function figcraftSaved(read = snapshot) {
  if (!(await read()?.sync())) return false;
  const documents = read()?.documents;
  return !!documents?.length && documents.every((doc) => !doc.dirty);
}

import { attachPhotoFill } from "./imageEdit";
import { attachPhotoCutout } from "./photoCutout";
import type { EditorContext } from "~/lib/appViewContext";
import { useLauncherThreads } from "~/launcherThreadTabs";
import { markStoreStep } from "~/lib/storeMilestones";
import { hasSelectionChip } from "~/lib/selectedItem";
import { readConnectAi, requestConnectAi, subscribeConnectAi } from "~/lib/connectAi";
import { requestConfirmDialog } from "~/confirmDialog";
import { randomUUID } from "~/lib/utils";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import {
  CanvasCreateReason,
  canvasCreationTypes,
  type EditorChartReadResult,
  type EditorBackgroundRequest,
  type EditorCadRequest,
  type EditorContentRequest,
  type EditorSceneReadRequest,
  EditorSceneUpdateRequest,
  EditorSelectionRequest,
} from "@t3tools/contracts/agentNativeApps";
import { decodeAlwaysOnDiscussionMention } from "@t3tools/contracts/alwaysOn";
import {
  type SelectedItem,
  publishAppSelection,
  reportWorkspaceAppError,
  currentAppSelection,
  currentAppCaptureTarget,
  scopedPrompt,
  subscribeWorkspaceAppAssistantMentions,
  workspaceAppAssistantMentions,
} from "@agent-native/shell";
import {
  isCanvasEditor,
  isEditorMentionApp,
  isPosthogDiscussionThreadId,
} from "@t3tools/shared/alwaysOnPolicy";
import { runtimeMods } from "./runtimeMods";
import { plainTextReply } from "./editorReply";
import { readPrimaryEnvironmentId } from "~/state/environments";
import {
  appModFlags,
  activeCraftChat,
  activeEditor,
  activeEditorChat,
  openDrawingChat,
  openPhotoCopy,
  subscribeEditorMod,
  editorPaneHidden,
  subscribeEditorDeparture,
} from "./library";

type SelectionEdit = typeof EditorSelectionRequest.Type;
type Creation = typeof EditorContentRequest.Type;
type SceneRequest =
  | Omit<typeof EditorSceneUpdateRequest.Type, "confirm">
  | Omit<typeof EditorBackgroundRequest.Type, "confirm">
  | typeof EditorSceneReadRequest.Type
  | Omit<typeof EditorCadRequest.Type, "confirm">;
const refused = (reason: CanvasCreateReason) => ({ applied: false, reason });

type Sent = { ok: boolean; reason?: CanvasCreateReason | undefined };
const isPin = Schema.is(
  Schema.Struct({
    documentId: Schema.String.check(Schema.isMaxLength(512)),
    page: Schema.String.check(Schema.isMaxLength(512)),
    x: Schema.Finite,
    y: Schema.Finite,
  }),
);
// A guest reply is untrusted: only a listed reason passes, anything else is "unknown".
const isCreateReason = Schema.is(CanvasCreateReason);
type Editor = {
  readonly busy: boolean;
  send: (input: SelectionEdit | Creation) => Promise<Sent>;
  scene: (input: SceneRequest, pinned?: boolean) => Promise<Sent & { data?: unknown }>;
  environment: string | null;
  canvas?: string | undefined;
  // The last board announced. It outlasts hiding, so the same board can be recognised on return.
  lastCanvas?: string | undefined;
  documentId?: string | undefined;
  page?: string | undefined;
  sceneId: symbol;
  // What the guest says the board holds, so a reload of the same drawing can be told apart.
  fingerprint?: string | undefined;
  // Changes with every edit, even when the board holds the same elements.
  revision?: string | undefined;
  codeWindow?: boolean;
  lastFrames?:
    | { threadId: string; groups: Creation["elements"][]; awaitingCanvas: boolean }
    | undefined;
  // One unspent create target per chat, so another chat's send never revokes this one's.
  grants: Map<string, Grant>;
};
type Grant = {
  target: string;
  threadId: string;
  capture: NonNullable<ReturnType<typeof currentAppCaptureTarget>>;
  expires: number;
  // When the send minted it: the newest one belongs to the chat that is working now.
  at: number;
  confirming?: boolean;
  imageSelection?: SelectedItem | undefined;
};
const editors = new Map<string, Editor>();

/** Identify the departing chat's board even if the next chat has already selected its own tab. */
export function editorScene(threadKey?: string) {
  const tab = threadKey ? useLauncherThreads.getState().get(threadKey)?.active : null;
  if (threadKey && !tab?.startsWith("editor:")) return;
  const id = tab ? tab.slice("editor:".length) : activeEditorChat();
  return id ? editors.get(id)?.sceneId : undefined;
}

// A mid-turn reload replaces the guest. The one unspent create target moves once to the
// replacement board: same slot, origin and environment, inside the window. A newer send, a spent
// create or any other canvas drops it. Nothing is replayed.
const RELOAD_WINDOW_MS = 15_000;
const reloadedGrants = new Map<
  string,
  {
    grant: Grant;
    origin: string;
    environment: string | null;
    fingerprint: string;
    revision: string | undefined;
    at: number;
  }
>();

// A guest never supplies model instructions or a reusable tool target. Bind one
// send to this mounted frame, thread and document before attachment uploads.
export function editorForSend(
  threadId: string | undefined,
  environment: string,
): EditorContext | null {
  const editor = activeCraftChat();
  if (!editor || editor.source || !threadId) return editor;
  const bridge = editors.get(editor.id);
  const capture = currentAppCaptureTarget("editor:" + editor.id);
  if (!bridge?.canvas || bridge.environment !== environment || !capture) return editor;
  const { canvas } = bridge;
  const grant = bridge.grants.get(threadId);
  const expires = Date.now() + 300_000;
  const current = () =>
    bridge.canvas === canvas &&
    bridge.grants.get(threadId) === grant &&
    editors.get(editor.id) === bridge &&
    currentAppCaptureTarget(capture.key) === capture &&
    Date.now() < expires;
  return {
    ...editor,
    codeWindow: bridge.codeWindow === true,
    // A refused first send can delete the thread. The restored composer keeps its
    // original app-view record, so it won't prepare another target on retry.
    restoreCreateTarget(replacementThreadId, records) {
      const live = bridge.grants.get(threadId);
      if (
        !live ||
        live.threadId !== threadId ||
        live.capture !== capture ||
        bridge.canvas !== canvas
      )
        return;
      const restored = records.some(
        ({ payload }) =>
          typeof payload === "object" &&
          payload !== null &&
          "createTarget" in payload &&
          payload.createTarget === live.target,
      );
      if (!restored) return;
      bridge.grants.delete(threadId);
      if (!live.confirming)
        bridge.grants.set(replacementThreadId, { ...live, threadId: replacementThreadId });
    },
    prepareCreateTarget(selection) {
      if (!current()) return;
      const target = randomUUID();
      const imageSelection =
        editor.id === "figcraft" && selection && typeof selection.metadata.imageRefs === "string"
          ? selection
          : undefined;
      // Preparing a follow-up can still fail validation or upload. Keep the live
      // request intact until the composer actually dispatches its replacement.
      return {
        target,
        activate() {
          if (!current()) return;
          reloadedGrants.delete(editor.id);
          bridge.grants.set(threadId, {
            target,
            threadId,
            capture,
            expires,
            at: Date.now(),
            imageSelection,
          });
        },
      };
    },
  };
}

// Hiding the app keeps the chat, selection chip and guest port mounted.
function visibleEditorFrame(key: string) {
  const frame = currentAppCaptureTarget(key);
  return frame?.kind === "editor-frame" && frame.getElement?.()?.getClientRects().length
    ? frame
    : null;
}

// Showing a hidden pane registers it again. The same mounted frame, page and revision is the same view.
function sameEditorFrame(
  before: Grant["capture"],
  now: NonNullable<ReturnType<typeof visibleEditorFrame>>,
) {
  return (
    before === now ||
    (before.kind === now.kind &&
      before.key === now.key &&
      before.token === now.token &&
      before.getElement?.() === now.getElement?.())
  );
}

// A FigCraft frame owns every layer up to the next frame.
function groupFrames(elements: Creation["elements"]) {
  const groups: Creation["elements"][number][][] = [];
  for (const element of elements) {
    if (element.type === "frame") groups.push([]);
    groups.at(-1)?.push(element);
  }
  return groups;
}

function drawingSummary(elements: Creation["elements"]) {
  const counts = new Map<string, number>();
  for (const element of elements) {
    let shape: string;
    switch (element.type) {
      case "ellipse":
        shape =
          element.width === element.height
            ? m(msg({ context: "drawing shape" })`Circle`)
            : m(msg({ context: "drawing shape" })`Ellipse`);
        break;
      case "rectangle":
        shape = m(msg({ context: "drawing shape" })`Rectangle`);
        break;
      case "arrow":
        shape = m(msg({ context: "drawing shape" })`Arrow`);
        break;
      case "diamond":
        shape = m(msg({ context: "drawing shape" })`Diamond`);
        break;
      case "triangle":
        shape = m(msg({ context: "drawing shape" })`Triangle`);
        break;
      case "codeWindow":
        shape = m(msg({ context: "drawing shape" })`Code window`);
        break;
      default:
        shape = m(msg({ context: "drawing shape" })`Other`);
    }
    counts.set(shape, (counts.get(shape) ?? 0) + 1);
  }
  return Array.from(counts, ([shape, count]) => `${shape} × ${count}`).join(" · ");
}

export async function createVisibleContent(
  input: Creation,
  threadId: string,
  environment: string,
  visible: () => boolean,
): Promise<{ applied: boolean; reason?: CanvasCreateReason }> {
  const id = activeEditorChat();
  const bridge = id && editors.get(id);
  if (!bridge) return refused("frame-hidden");
  const grant = bridge.grants.get(threadId);
  if (!grant) return refused("grant-revoked");
  if (!bridge.canvas) return refused("frame-hidden");
  // Recheck the live guest before asking for approval, even on a restored turn.
  const types = canvasCreationTypes(id, bridge.codeWindow);
  if (
    (input.placement && id !== "excalidraw") ||
    input.elements.some((element) => !types.includes(element.type))
  )
    return refused("input-refused");
  const groups = groupFrames(input.elements);
  if (groups.length && input.elements[0]?.type !== "frame") return refused("input-refused");
  const { canvas } = bridge;
  const images = input.elements.flatMap((e) => (e.imageRef === undefined ? [] : [e.imageRef]));
  if (images.length) {
    const refs = grant.imageSelection?.metadata.imageRefs;
    if (!groups.length || typeof refs !== "string") return refused("input-refused");
    const allowed = refs.split(",").map((pair) => pair.split("=")[1]);
    if (images.some((ref) => !allowed.includes(ref))) return refused("input-refused");
  }
  // The same checks as a single liveness test, named by the first one that fails.
  const liveFailure = (): CanvasCreateReason | undefined => {
    if (
      !visible() ||
      id !== activeEditorChat() ||
      bridge !== editors.get(id) ||
      bridge.environment !== environment ||
      environment !== readPrimaryEnvironmentId()
    )
      return "frame-hidden";
    if (
      bridge.canvas !== canvas ||
      grant !== bridge.grants.get(threadId) ||
      grant.threadId !== threadId ||
      grant.target !== input.target
    )
      return "grant-revoked";
    if (!(grant.expires > Date.now())) return "grant-expired";
    if (images.length && grant.imageSelection !== currentAppSelection(grant.capture.key))
      return "capture-changed";
    const frame = visibleEditorFrame(grant.capture.key);
    if (!frame) return "frame-hidden";
    if (!sameEditorFrame(grant.capture, frame)) return "capture-changed";
    // Only a local refusal before dispatch is retryable. A guest reply, even
    // "post-busy", cannot give a spent grant back to the chat.
    return bridge.busy ? "post-busy" : undefined;
  };
  if (grant.confirming) return refused("dialog-busy");
  const stale = liveFailure();
  if (stale) return refused(stale);
  // A correction can repeat entire screens alongside missing or edited ones.
  // Review only what will be added. An all-replay request leaves the grant usable.
  const previous = bridge.lastFrames?.threadId === threadId ? bridge.lastFrames.groups : [];
  const additions = groups.filter((group) => !previous.some((old) => Equal.equals(old, group)));
  if (groups.length && !additions.length) return refused("input-refused");
  const elements = additions.length ? additions.flat() : input.elements;
  if (input.confirm) {
    grant.confirming = true;
    const expires = Date.now() + 50000;
    const message =
      id === "excalidraw"
        ? m(msg("Add editable objects to this Excalidraw board?"))
        : additions.length
          ? m(msg("Add frames to this FigCraft page?"))
          : m(msg`Create a new document in ${{ app: grant.capture.appName }}?`);
    const labels = (additions.length ? additions.map((group) => group[0]!) : elements)
      .map((e) => e.name ?? e.text)
      .filter(Boolean)
      .join(" · ");
    const summary = id === "excalidraw" && !labels.trim() ? drawingSummary(elements) : labels;
    const approved = await requestConfirmDialog(message + "\n" + summary.slice(0, 180));
    const failure = !approved
      ? "dialog-declined"
      : Date.now() > expires
        ? "grant-expired"
        : liveFailure();
    if (failure) {
      if (failure === "post-busy") grant.confirming = false;
      else if (bridge.grants.get(threadId) === grant) bridge.grants.delete(threadId);
      return refused(failure);
    }
  }
  bridge.grants.delete(threadId);
  reloadedGrants.delete(id);
  const sent = await bridge.send({ ...input, elements, target: canvas });
  // The board changed: no other chat's target describes it any more.
  if (sent.ok) bridge.grants.clear();
  if (sent.ok && groups.length && bridge.canvas === canvas) {
    bridge.lastFrames = { threadId, groups, awaitingCanvas: true };
  }
  return editResult(sent);
}

// A mention on a chart lets the chat it opens read that chart back, only while the same chart
// stays selected with what the mention shared. Nothing outlives the guest frame, a new mention for
// the chat, or five minutes.
type SharedChart = { key: string; source: string; shared: string };
const pendingCharts = new Map<string, SharedChart & { signal: AbortSignal }>();
const chartReadGrants = new Map<string, SharedChart & { expires: number }>();

const sharedChartOf = (item: SelectedItem) =>
  JSON.stringify([item.title, Object.entries(item.metadata).sort(([a], [b]) => (a < b ? -1 : 1))]);

const isGrantedChart = (grant: SharedChart, item: SelectedItem | null) =>
  item?.kind === "insight" &&
  grant.source.endsWith(":" + item.documentId + ":insight-" + item.id) &&
  grant.shared === sharedChartOf(item);

// The server answers a mention with the chat it opened; the grant binds that chat to what was shared.
export function grantSelectedChartRead(key: string, threadId: string, deliveryId: string) {
  const pending = pendingCharts.get(deliveryId);
  if (
    !pending ||
    pending.key !== key ||
    pending.signal.aborted ||
    !isPosthogDiscussionThreadId(threadId)
  )
    return;
  pendingCharts.delete(deliveryId);
  const grant = {
    key,
    source: pending.source,
    shared: pending.shared,
    expires: Date.now() + 300_000,
  };
  chartReadGrants.set(threadId, grant);
  pending.signal.addEventListener(
    "abort",
    () => {
      if (chartReadGrants.get(threadId) === grant) chartReadGrants.delete(threadId);
    },
    { once: true },
  );
}

// Deselecting, another chart or other shared details end every grant for the old one; reselecting
// needs a new mention.
function revokeStaleChartReads(key: string) {
  const item = currentAppSelection(key);
  // A selection can end while the server is still creating the discussion.
  for (const [deliveryId, pending] of pendingCharts)
    if (pending.key === key && !isGrantedChart(pending, item)) pendingCharts.delete(deliveryId);
  for (const [threadId, grant] of chartReadGrants)
    if (grant.key === key && !isGrantedChart(grant, item)) chartReadGrants.delete(threadId);
}

export function readSelectedChart(threadId: string): EditorChartReadResult {
  const grant = chartReadGrants.get(threadId);
  if (grant && Date.now() > grant.expires) chartReadGrants.delete(threadId);
  const item = grant && Date.now() <= grant.expires ? currentAppSelection(grant.key) : null;
  if (
    !grant ||
    !item ||
    activeEditor() !== "posthog" ||
    editors.get("posthog")?.environment !== readPrimaryEnvironmentId() ||
    !visibleEditorFrame(grant.key) ||
    !isGrantedChart(grant, item)
  )
    return { selected: false };
  return { selected: true, title: item.title, kind: "insight", metadata: item.metadata };
}

// A delivery belongs to this renderer and this live guest. A second window with the
// same thread, or another turn on the same pin, has no matching delivery.
type CanvasPost = {
  current: () => boolean;
  app: string;
  target: string | undefined;
  edited: boolean;
  read: boolean;
  busy: boolean;
};
const posts = new Map<string, CanvasPost>();

let chatEpoch = 0;
export function leaveCanvasChat(threadId: string) {
  chatEpoch++;
  for (const key of posts.keys())
    if (key.startsWith("assistant-discussion-mention:" + threadId + ":")) posts.delete(key);
}
export function canvasPost(messageId: string) {
  const post = posts.get(messageId);
  return post?.current() ? post : undefined;
}

const isSelectionEdit = Schema.is(EditorSelectionRequest);
const isSceneUpdate = Schema.is(EditorSceneUpdateRequest);
const hasScene = Schema.is(Schema.Struct({ available: Schema.Literal(true) }));

export async function runCanvasPost(
  input: { operation?: string | undefined },
  currentPost: () => CanvasPost | undefined,
  onScreen: () => boolean,
) {
  const post = currentPost();
  const live = () => onScreen() && !!post && currentPost() === post;
  const denied = { available: false, applied: false, reason: "guest-stale-target" };
  if (
    !post ||
    !live() ||
    post.busy ||
    post.edited ||
    (post.app === "figcraft" && (post.read || input.operation !== "readElements"))
  )
    return denied;
  post.busy = true;
  try {
    if (input.operation === "readElements") {
      const data = await readVisibleScene(live, true);
      post.read = live() && hasScene(data);
      return post.read ? data : { available: false };
    }
    if (!post.read) return denied;
    const result =
      post.app === "excalidraw"
        ? isSceneUpdate(input) && (await updateVisibleScene(input, live))
        : isSelectionEdit(input) &&
          input.target === post.target &&
          (await editVisibleSelection(input, live));
    if (!result) return denied;
    // An acknowledgement can arrive after the guest applied the edit. Never replay it.
    post.edited = result.applied || ("reason" in result && result.reason === "post-timeout");
    return result;
  } finally {
    post.busy = false;
  }
}

const pendingSelectionEdits = new WeakSet<SelectedItem>();

export async function editVisibleSelection(input: SelectionEdit, visible: () => boolean) {
  const id = activeEditorChat();
  if (!id || !visible()) return refused("frame-hidden");
  const send = editors.get(id)?.send;
  const item = currentAppSelection("editor:" + id);
  const frame = visibleEditorFrame("editor:" + id);
  if (!send || !frame) return refused("frame-hidden");
  if (
    !item ||
    !hasSelectionChip(item) ||
    item.metadata.count !== 1 ||
    item.metadata.editTarget !== input.target
  )
    return refused("guest-stale-target");
  if (input.fill !== undefined && id !== "figcraft") return refused("input-refused");
  if (pendingSelectionEdits.has(item)) return refused("dialog-busy");
  pendingSelectionEdits.add(item);
  try {
    if (input.confirm) {
      const expires = Date.now() + 50000;
      const details = [
        input.name !== undefined ? item.title + " → " + input.name : item.title,
        input.fill,
        input.opacity !== undefined ? Math.round(input.opacity * 100) + "%" : null,
      ]
        .filter(Boolean)
        .join(" · ");
      const approved = await requestConfirmDialog(item.appName + "\n" + details);
      if (!approved) return refused("dialog-declined");
      if (Date.now() > expires) return refused("grant-expired");
    }
    const currentFrame = visibleEditorFrame(item.key);
    if (!visible() || !currentFrame) return refused("frame-hidden");
    if (
      id !== activeEditorChat() ||
      send !== editors.get(id)?.send ||
      frame !== currentFrame ||
      !hasSelectionChip(item) ||
      item !== currentAppSelection(item.key)
    )
      return refused("capture-changed");
    const sent = await send(input);
    if (sent.ok) markStoreStep("selection-applied");
    return editResult(sent);
  } finally {
    pendingSelectionEdits.delete(item);
  }
}

const craftNames: Record<string, string> = {
  wordcraft: "WordCraft",
  deckcraft: "DeckCraft",
  gridcraft: "GridCraft",
  solidcraft: "SolidCraft",
};

/** Why a scene request never reached a board, apart from a guest's own refusal. */
export type SceneUnavailable =
  | "no-editor-chat"
  | "not-visible"
  | "unsupported"
  | "no-bridge"
  | "hidden"
  | "no-canvas";
type SceneResult = {
  ok: boolean;
  data?: unknown;
  reason?: CanvasCreateReason | SceneUnavailable | undefined;
};

async function sceneRequest(
  input: SceneRequest,
  visible: () => boolean,
  confirm: boolean,
  summary: string,
  pinned = false,
): Promise<SceneResult> {
  const id = activeEditorChat();
  if (!id) return { ok: false, reason: "no-editor-chat" };
  const modelRead =
    input.operation === "readElements" &&
    (id === "figcraft" || id === "photocraft" || id.startsWith("photo-copy-"));
  if (
    !(
      modelRead ||
      id === "excalidraw" ||
      (craftNames[id] && input.operation !== "setBackground")
    ) ||
    (input.operation === "cadEdit" && id !== "solidcraft")
  )
    return { ok: false, reason: "unsupported" };
  if (!visible()) return { ok: false, reason: "not-visible" };
  const bridge = editors.get(id);
  if (!bridge) return { ok: false, reason: "no-bridge" };
  const frame = visibleEditorFrame("editor:" + id);
  if (!frame) return { ok: false, reason: "hidden" };
  if (!bridge.canvas) return { ok: false, reason: "no-canvas" };
  if (confirm) {
    const expires = Date.now() + 50000;
    const approved = await requestConfirmDialog((craftNames[id] ?? "Excalidraw") + "\n" + summary);
    if (!approved) return { ok: false, reason: "dialog-declined" };
    if (Date.now() > expires) return { ok: false, reason: "grant-expired" };
  }
  if (
    !visible() ||
    id !== activeEditorChat() ||
    bridge !== editors.get(id) ||
    frame !== visibleEditorFrame("editor:" + id)
  )
    return { ok: false, reason: "hidden" };
  return bridge.scene(input, pinned);
}

function editResult(sent: SceneResult) {
  if (sent.ok) return { applied: true };
  if (isCreateReason(sent.reason)) return refused(sent.reason);
  if (sent.reason === "unsupported") return refused("input-refused");
  if (sent.reason === "no-bridge" || sent.reason === "no-canvas")
    return refused("guest-unavailable");
  if (sent.reason) return refused("frame-hidden");
  return { applied: false };
}

export async function updateVisibleScene(
  input: typeof EditorSceneUpdateRequest.Type,
  visible: () => boolean,
) {
  const { confirm, ...request } = input;
  if (
    activeEditorChat() !== "excalidraw" &&
    request.elements.some(
      (item) =>
        item.fontSize !== undefined ||
        item.textAlign !== undefined ||
        item.verticalAlign !== undefined,
    )
  )
    return refused("input-refused");
  const count = request.elements.length;
  const sent = await sceneRequest(
    request,
    visible,
    confirm,
    count === 1 ? "Update 1 element" : "Update " + count + " elements",
  );
  return editResult(sent);
}

export async function setVisibleBackground(
  input: typeof EditorBackgroundRequest.Type,
  visible: () => boolean,
) {
  const { confirm, ...request } = input;
  return editResult(
    await sceneRequest(request, visible, confirm, "Canvas background " + input.color),
  );
}

export async function editVisibleModel(
  input: typeof EditorCadRequest.Type,
  visible: () => boolean,
) {
  const { confirm, ...request } = input;
  const sent = await sceneRequest(
    request,
    visible,
    confirm,
    request.action === "exportStep"
      ? "Export STEP"
      : request.action === "cut"
        ? "Cut through " + (request.body ?? "a body")
        : "Create a " + request.action,
  );
  const data = sent.data;
  return {
    ...editResult(sent),
    ...(data && typeof data === "object" && "detail" in data && typeof data.detail === "string"
      ? { detail: data.detail.slice(0, 600) }
      : {}),
  };
}

/** Reading changes nothing, so it needs no approval; only the visible, current board answers. */
export async function readVisibleScene(
  visible: () => boolean,
  pinned = false,
): Promise<object | { available: false; reason: CanvasCreateReason | SceneUnavailable }> {
  const { ok, data, reason } = await sceneRequest(
    { operation: "readElements" },
    visible,
    false,
    "",
    pinned,
  );
  if (ok && visible() && data && typeof data === "object") return data;
  // A board with nothing on it answers available: true. This one never answered.
  return { available: false, reason: reason ?? "unknown" };
}

export function isDrawingFrame(id: string, url: string) {
  return (
    id === "excalidraw" &&
    (url === "https://excalidraw.com/" ||
      url === window.location.protocol + "//excalidraw.artcraft.invalid/")
  );
}

const drawingLinks = new Set([
  "https://plus.excalidraw.com/plus",
  "https://app.excalidraw.com/sign-up",
  "https://libraries.excalidraw.com/",
  "https://github.com/excalidraw/excalidraw",
  "https://x.com/excalidraw",
  "https://discord.gg/UexuTaE",
]);

export function attachEditorBridge(guest: Window, id: string, name: string, url: string) {
  const app = id.startsWith("photo-copy-") ? "photocraft" : id;
  const drawing = isDrawingFrame(app, url);
  if (
    !drawing &&
    ((!isEditorMentionApp(app) &&
      app !== "wordcraft" &&
      app !== "deckcraft" &&
      app !== "gridcraft" &&
      app !== "solidcraft") ||
      url !== window.location.protocol + "//" + app + ".artcraft.invalid/")
  )
    return;
  const key = "editor:" + id;
  const lifetime = new AbortController();
  const linkAttempts = new Map<string, Promise<boolean>>();
  const channel = new MessageChannel();
  const port = channel.port1;
  const environment = readPrimaryEnvironmentId();
  if (app === "photocraft") {
    attachPhotoCutout(port, url, lifetime.signal, () => activeEditor() === id);
    attachPhotoFill(
      port,
      url,
      lifetime.signal,
      () => activeEditor() === id,
      (listener) => subscribeEditorMod(app, runtimeMods.photoFill.id, listener),
    );
  }
  // Use the same gate for the visible picker and late posts from a mounted guest.
  let mentionsEnabled =
    !drawing && isEditorMentionApp(app) && app !== "figcraft" && app !== "photocraft";
  const roster = () => {
    const target = mentionsEnabled ? workspaceAppAssistantMentions(environment, true) : null;
    if (!target || app !== "figcraft") return target;
    return {
      ...target,
      assistants: [],
      editorRecipients: (target.editorRecipients ?? []).filter((entry) =>
        target.canvasProviders?.has(entry.editorProvider),
      ),
    };
  };
  const sync = () => {
    const target = roster();
    const assistants = target
      ? [...target.assistants, ...(target.editorRecipients ?? [])].map(({ handle, name }) => ({
          handle,
          name,
        }))
      : [];
    if (mentionsEnabled && isCanvasEditor(app) && !assistants.length)
      assistants.push({ handle: "connect-agent", name: "Agent" });
    port.postMessage({ type: "assistants", assistants }, []);
  };
  let stop = drawing ? undefined : subscribeWorkspaceAppAssistantMentions(sync);
  // Only a successful callback from this exact setup may resume this post. Dismissal
  // and replacement clear the pending request before any later sign-in can use it.
  let documentEpoch = 0;
  const stopDeparture =
    app === "figcraft"
      ? subscribeEditorDeparture(id, () => {
          documentEpoch++;
        })
      : undefined;
  let cancelSetup: (() => void) | undefined;
  function connectRecipient() {
    return new Promise<string | undefined>((resolve) => {
      const documentId = bridge.documentId;
      const page = bridge.page;
      const scene = bridge.sceneId;
      const signal = lifetime.signal;
      let connected = false;
      let rosterTimeout: ReturnType<typeof setTimeout> | undefined;
      let done = false;
      let stopRoster: (() => void) | undefined;
      const finish = (handle?: string) => {
        if (done) return;
        done = true;
        clearTimeout(rosterTimeout);
        stopSetup();
        stopRoster?.();
        if (cancelSetup === cancel) cancelSetup = undefined;
        signal.removeEventListener("abort", cancel);
        resolve(handle);
      };
      const cancel = () => finish();
      cancelSetup?.();
      cancelSetup = cancel;
      signal.addEventListener("abort", cancel, { once: true });
      requestConnectAi({
        appId: app,
        ...(environment && { environmentId: environment }),
        onConnected(_plan, selection, instance) {
          if (done || connected) return;
          connected = true;
          // Sign-in can take as long as needed. Only bound the roster refresh afterwards.
          rosterTimeout = setTimeout(cancel, 15_000);
          const chosen = selection?.instanceId ?? instance;
          const resume = () => {
            const candidates = roster()?.editorRecipients ?? [];
            const recipient = chosen
              ? candidates.find((entry) => entry.editorProvider === chosen)
              : candidates.length === 1
                ? candidates[0]
                : undefined;
            if (!recipient) return;
            finish(
              bridge.canvas &&
                scene === bridge.sceneId &&
                documentId === bridge.documentId &&
                page === bridge.page &&
                activeEditor() === id &&
                editors.get(id) === bridge
                ? recipient.handle
                : undefined,
            );
          };
          stopRoster = subscribeWorkspaceAppAssistantMentions(resume);
          resume();
        },
      });
      const request = readConnectAi();
      const stopSetup = subscribeConnectAi(() => {
        if (readConnectAi() !== request)
          queueMicrotask(() => {
            if (!connected) cancel();
          });
      });
    });
  }
  const posted = new Set<string>();
  let latestPin = 0;
  // A guest can only stop a delivery it started on this port.
  const stops = new Map<string, () => void>();
  async function mention(raw: unknown, connected: (handle: string) => void) {
    if (
      activeEditor() !== id ||
      (app === "figcraft" && editorPaneHidden()) ||
      environment !== readPrimaryEnvironmentId() ||
      !raw ||
      typeof raw !== "object"
    )
      return false;
    const { handle: requested, source, deliveryId, prompt, pin } = raw as Record<string, unknown>;
    if (!mentionsEnabled || typeof deliveryId !== "string" || posted.has(deliveryId)) return false;
    const connecting =
      requested === "connect-agent" &&
      isCanvasEditor(app) &&
      !roster()?.assistants.length &&
      !roster()?.editorRecipients?.length;
    posted.add(deliveryId);
    const pinNumber = app === "figcraft" ? ++latestPin : undefined;
    const epoch = documentEpoch;
    const departure = chatEpoch;
    const superseded = () => pinNumber !== undefined && pinNumber !== latestPin;
    let delivered = false;
    try {
      const handle = connecting ? await connectRecipient() : requested;
      if (
        !handle ||
        superseded() ||
        (pinNumber !== undefined && (epoch !== documentEpoch || departure !== chatEpoch))
      )
        return false;
      const target = roster();
      if (
        !target ||
        typeof source !== "string" ||
        typeof prompt !== "string" ||
        !prompt.trim() ||
        prompt.length > 8000
      )
        return false;
      const layer = app === "photocraft" || app === "posthog" ? currentAppSelection(key) : null;
      if (
        app === "photocraft" &&
        (!layer ||
          layer.kind !== "layer" ||
          !source.endsWith(":" + layer.documentId + ":layer-" + layer.id))
      )
        return false;
      if (
        app === "posthog" &&
        (!layer ||
          prompt.length > 4000 ||
          layer.kind !== "insight" ||
          !source.endsWith(":" + layer.documentId + ":insight-" + layer.id))
      )
        return false;
      const anchor =
        app === "figcraft" && isPin(pin)
          ? { documentId: pin.documentId, page: pin.page, x: pin.x, y: pin.y }
          : undefined;
      const pinned = target.canvasApps?.has(app);
      if (app === "figcraft" && pinned && !anchor) return false;
      if (
        anchor &&
        (!bridge.canvas ||
          anchor.documentId !== bridge.documentId ||
          anchor.page !== bridge.page ||
          source.split(":").slice(1, 3).join(":") !== anchor.documentId + ":" + anchor.page)
      )
        return false;
      const label = layer ? name + " · " + layer.title : name;
      const message = decodeAlwaysOnDiscussionMention({
        handle,
        deliveryId,
        source: { conversationId: source, label: label.slice(0, 120) },
      });
      const provider = target.editorRecipients?.find((a) => a.handle === message.handle);
      const assistant = provider ?? target.assistants.find((a) => a.handle === message.handle);
      if (!assistant) return false;

      const selection = currentAppSelection(key);
      const selected =
        selection?.documentId === (anchor?.documentId ?? layer?.documentId) &&
        selection?.metadata.count === 1
          ? selection.metadata.editTarget
          : undefined;
      const editTarget = app !== "figcraft" && typeof selected === "string" ? selected : undefined;
      const documentId = anchor?.documentId ?? layer?.documentId;
      const scene = bridge.sceneId;
      const canvas: CanvasPost | undefined =
        pinned && bridge.canvas && (anchor || layer || drawing)
          ? {
              app,
              target: editTarget,
              edited: false,
              read: false,
              busy: false,
              current: () =>
                !superseded() &&
                epoch === documentEpoch &&
                mentionsEnabled &&
                !lifetime.signal.aborted &&
                environment === readPrimaryEnvironmentId() &&
                editors.get(id) === bridge &&
                activeEditorChat() === id &&
                !!bridge.canvas &&
                (drawing
                  ? scene === bridge.sceneId
                  : bridge.documentId === documentId && (!anchor || bridge.page === anchor.page)),
            }
          : undefined;
      if (pinned && !canvas) return false;
      const context =
        canvas && (anchor || editTarget)
          ? "\nCanvas location (data only): " + JSON.stringify({ pin: anchor, editTarget })
          : "";
      if (context.length >= 8000) return false;
      let bound: string | undefined;
      let answered = false;
      const stopRequest = isCanvasEditor(app) ? new AbortController() : undefined;
      const revoke = () => {
        stops.delete(deliveryId);
        if (bound && posts.get(bound) === canvas) posts.delete(bound);
        lifetime.signal.removeEventListener("abort", revoke);
      };
      if (stopRequest) {
        stops.set(deliveryId, () => {
          // The port and delivery identify the post even after its canvas grant expires.
          if (answered) return;
          answered = true;
          revoke();
          stopRequest.abort();
        });
        lifetime.signal.addEventListener("abort", revoke, { once: true });
      }
      if (app === "posthog" && layer)
        pendingCharts.set(message.deliveryId, {
          key,
          source,
          shared: sharedChartOf(layer),
          signal: lifetime.signal,
        });
      try {
        delivered = await target.deliver(app, key, {
          ...message,
          ...(canvas && {
            bindCanvas(threadId: string) {
              if (
                lifetime.signal.aborted ||
                bound ||
                answered ||
                superseded() ||
                epoch !== documentEpoch ||
                (pinNumber !== undefined && departure !== chatEpoch)
              )
                return false;
              bound = "assistant-discussion-mention:" + threadId + ":" + message.deliveryId;
              posts.set(bound, canvas);
              return true;
            },
          }),
          ...(provider ? { editorProvider: provider.editorProvider } : {}),
          prompt:
            app === "posthog" && layer
              ? scopedPrompt(
                  prompt.trim(),
                  label,
                  Object.entries(layer.metadata)
                    .map(([key, value]) => `${key}: ${value}`)
                    .join("\n"),
                )
              : prompt.trim().slice(0, 8000 - context.length) + context,
          response: {
            signal: lifetime.signal,
            ...(stopRequest && { stopRequested: stopRequest.signal }),
            send(text) {
              if (answered) return;
              answered = true;
              revoke();
              if (environment === readPrimaryEnvironmentId() && !lifetime.signal.aborted)
                port.postMessage(
                  {
                    type: "reply",
                    ...(canvas?.edited && { edited: true }),
                    deliveryId: message.deliveryId,
                    text:
                      app === "figcraft" ||
                      app === "photocraft" ||
                      app === "pdfcraft" ||
                      app === "excalidraw" ||
                      app === "openpencil" ||
                      app === "univer" ||
                      app === "openslide" ||
                      app === "opendesign" ||
                      app === "presenton"
                        ? plainTextReply(text)
                        : text,
                  },
                  [],
                );
            },
          },
        });
      } finally {
        pendingCharts.delete(message.deliveryId);
        if (!delivered) revoke();
      }
      if (delivered && connecting && app === "figcraft") connected(assistant.handle);
      return delivered;
    } finally {
      if (!delivered) posted.delete(deliveryId);
    }
  }
  type Finish = (ok: boolean, data?: unknown, reason?: CanvasCreateReason) => void;
  let inFlight: { id: string; finish: Finish } | undefined;
  const post = (payload: Record<string, unknown>) =>
    new Promise<Sent & { data?: unknown }>((resolve) => {
      if (inFlight) return resolve({ ok: false, reason: "post-busy" });
      if (lifetime.signal.aborted || environment !== readPrimaryEnvironmentId())
        return resolve({ ok: false, reason: "frame-hidden" });
      const requestId = randomUUID();
      const timeout = setTimeout(() => inFlight?.finish(false, undefined, "post-timeout"), 5000);
      inFlight = {
        id: requestId,
        finish(ok, data, reason) {
          clearTimeout(timeout);
          inFlight = undefined;
          resolve({ ok, data, ...(!ok && reason && { reason }) });
        },
      };
      port.postMessage({ ...payload, id: requestId, expires: Date.now() + 4000 }, []);
    });
  const edit = async (input: SelectionEdit | Creation): Promise<Sent> => {
    const { ok, reason } = await post({
      type: input.operation,
      target: input.target,
      ...(input.operation === "createContent"
        ? { elements: input.elements, ...(input.placement && { placement: input.placement }) }
        : { name: input.name, opacity: input.opacity, fill: input.fill }),
    });
    return reason ? { ok, reason } : { ok };
  };
  // Scene reads and updates address the board by the target the guest last announced, so a stale
  // or replaced scene is refused by the guest itself.
  const scene = (input: SceneRequest, pinned = false) =>
    post({
      ...(pinned && { pinned }),
      type: input.operation,
      target: bridge.canvas,
      ...(input.operation === "cadEdit" && { edit: input }),
      ...(input.operation === "updateElements"
        ? { elements: input.elements }
        : input.operation === "setBackground"
          ? { color: input.color }
          : {}),
    });
  const bridge: Editor = {
    get busy() {
      return inFlight !== undefined;
    },
    send: edit,
    scene,
    sceneId: Symbol(),
    environment,
    grants: new Map(),
  };
  editors.set(id, bridge);
  let actionsRequested = false;
  port.onmessage = ({ data }) => {
    if (app === "figcraft" && data?.type === "requestFigcraftActions" && !actionsRequested) {
      actionsRequested = true;
      void import("./figcraftActions").then(({ syncFigcraftActions }) => {
        if (!lifetime.signal.aborted) stopMods.push(syncFigcraftActions(port));
      });
      return;
    }
    // Only the installed comment tool on the local drawing can request the roster.
    if (
      data?.type === "commentsReady" &&
      drawing &&
      url === window.location.protocol + "//excalidraw.artcraft.invalid/" &&
      !mentionsEnabled
    ) {
      mentionsEnabled = true;
      stop = subscribeWorkspaceAppAssistantMentions(sync);
      sync();
      return;
    }
    if (data?.type === "stopMention" && typeof data.deliveryId === "string") {
      stops.get(data.deliveryId)?.();
      return;
    }
    if (data?.type === "mention" && Number.isSafeInteger(data.id)) {
      let recipient: string | undefined;
      void mention(data.mention, (handle) => {
        recipient = handle;
      })
        .catch(() => false)
        .then((ok) =>
          port.postMessage(
            { type: "result", id: data.id, ok, ...(recipient && { recipient }) },
            [],
          ),
        );
      return;
    }
    if (data?.type === "canvas") {
      if (app === "figcraft") {
        if (bridge.documentId !== data.documentId || bridge.page !== data.page) {
          documentEpoch++;
          cancelSetup?.();
        }
        bridge.documentId = typeof data.documentId === "string" ? data.documentId : undefined;
        bridge.page = typeof data.page === "string" ? data.page : undefined;
      }
      const fingerprint =
        typeof data.fingerprint === "string" && /^[0-9]{1,6}:[0-9a-f]{1,8}$/.test(data.fingerprint)
          ? data.fingerprint
          : undefined;
      const revision =
        typeof data.revision === "string" && /^[0-9a-f]{1,8}$/.test(data.revision)
          ? data.revision
          : undefined;
      // A guest that has not got a board yet announces none: keep waiting for the real one.
      const announced = typeof data.target === "string" && /^[0-9a-f-]{36}$/.test(data.target);
      // Hiding a drawing clears its target. Showing it mints a new one even for the same board.
      if (announced) {
        if (drawing && (!fingerprint || fingerprint !== bridge.fingerprint)) {
          cancelSetup?.();
          bridge.sceneId = Symbol();
        }
        bridge.fingerprint = fingerprint;
        bridge.revision = revision;
      }
      const stashed = announced ? reloadedGrants.get(id) : undefined;
      if (announced) reloadedGrants.delete(id);
      const carried =
        stashed &&
        fingerprint &&
        stashed.origin === origin &&
        stashed.environment === environment &&
        stashed.fingerprint === fingerprint &&
        stashed.revision === revision &&
        Date.now() - stashed.at <= RELOAD_WINDOW_MS
          ? stashed.grant
          : undefined;
      const capture = carried && currentAppCaptureTarget(carried.capture.key);
      const first = !bridge.canvas && bridge.grants.size === 0;
      // Any board change revokes every chat's target. Only the one reload carry survives. A drawing
      // that hides or takes a click without changing announces the same target again.
      if (!drawing || (announced && data.target !== bridge.lastCanvas)) bridge.grants.clear();
      if (announced) bridge.lastCanvas = data.target;
      if (carried && first && capture && carried.expires > Date.now())
        bridge.grants.set(carried.threadId, { ...carried, capture });
      bridge.codeWindow = data.codeWindow === true;
      bridge.canvas =
        typeof data.target === "string" && /^[0-9a-f-]{36}$/.test(data.target)
          ? data.target
          : undefined;
      // FigCraft sends editResult followed by the new canvas on the same port.
      // Visibility and modal changes also revoke grants, but only a different
      // snapshot (including Undo) should allow repeating the batch.
      if (bridge.lastFrames?.awaitingCanvas) {
        bridge.lastFrames.awaitingCanvas = false;
      } else if (data.sameSnapshot !== true) {
        bridge.lastFrames = undefined;
      }
    }
    if (data?.type === "editResult" && inFlight && data.id === inFlight.id)
      inFlight.finish(
        data.ok === true,
        data.data,
        data.reason === undefined
          ? undefined
          : isCreateReason(data.reason)
            ? data.reason
            : "unknown",
      );
    if (drawing) {
      if (data?.type === "selection") {
        publishAppSelection(key, id, name, data.item);
        return;
      }
      if (data?.type === "paste") {
        const focused = () =>
          !!bridge.canvas &&
          bridge.canvas === data.target &&
          activeEditor() === id &&
          editors.get(id) === bridge &&
          document.activeElement instanceof HTMLIFrameElement &&
          document.activeElement.contentWindow === guest;
        // A guest can send arbitrary port messages. Require a fresh shell decision
        // and keep the native Paste command targeted at that same focused frame.
        if (
          focused() &&
          navigator.userActivation?.isActive &&
          window.confirm(m(msg("Paste your clipboard into Excalidraw?"))) &&
          focused()
        ) {
          void window.desktopBridge?.pasteAsText();
        }
        return;
      }
      if (
        data?.type === "openLink" &&
        drawingLinks.has(data.url) &&
        activeEditor() === id &&
        navigator.userActivation?.isActive
      ) {
        const link = data.url;
        const attempt = window.desktopBridge?.openExternal(link).catch(() => false);
        if (!attempt) return;
        // Different destinations are independent. Only the latest attempt at
        // this destination can report a failure or dismiss its previous one.
        linkAttempts.set(link, attempt);
        void attempt.then((opened) => {
          if (linkAttempts.get(link) !== attempt) return;
          linkAttempts.delete(link);
          if (editors.get(id) !== bridge || activeEditor() !== id) return;
          reportWorkspaceAppError(opened ? null : m(msg("Unable to open link.")), link);
        });
      }
      return;
    }
    if (
      data?.type === "photo" &&
      id === "figcraft" &&
      appModFlags(id).includes(runtimeMods.photoCopy.id) &&
      activeEditor() === id &&
      data.file instanceof File &&
      data.file.type === "image/png" &&
      data.file.size <= 24000000
    ) {
      void openPhotoCopy(data.file).catch(() => port.postMessage({ type: "importFailed" }, []));
    }
    // The guest's Edit > Paste cannot read the system clipboard itself (no clipboard-read
    // permission is granted). Re-issue the user's click as a native paste so the focused editor
    // frame receives a trusted DOM paste event with the clipboard text or image.
    if (
      data?.type === "paste" &&
      id === "figcraft" &&
      activeEditor() === id &&
      navigator.userActivation?.isActive
    ) {
      void window.desktopBridge?.pasteAsText();
    }
    if (data?.type === "selection") {
      const doc = app === "photocraft" ? data.documentId : undefined;
      if (app === "photocraft" && bridge.documentId !== doc) {
        documentEpoch++;
        cancelSetup?.();
      }
      if (app === "photocraft") bridge.documentId = typeof doc === "string" ? doc : undefined;
      if (
        doc === undefined ||
        doc === null ||
        (typeof doc === "string" && /^[0-9]{1,20}$/.test(doc))
      ) {
        publishAppSelection(key, id, name, data.item, doc);
      } else {
        publishAppSelection(key, id, name, null);
      }
      revokeStaleChartReads(key);
    }
  };
  const origin = url.slice(0, -1);
  const connect = () =>
    guest.postMessage({ channel: "agent-native:editor" }, origin, [channel.port2]);
  const stopMods: (() => void)[] = [];
  if (drawing) {
    if (origin === window.location.protocol + "//excalidraw.artcraft.invalid") {
      window.addEventListener(
        "message",
        (event) => {
          if (
            event.source === guest &&
            event.origin === origin &&
            event.data?.channel === "excalidraw:diagram-chat" &&
            editors.get(id) === bridge &&
            navigator.userActivation?.isActive &&
            document.activeElement instanceof HTMLIFrameElement &&
            document.activeElement.contentWindow === guest
          )
            openDrawingChat();
        },
        { signal: lifetime.signal },
      );
    }
    // Electron installs the adapter after frame load. Either side can finish first.
    const ready = (event: MessageEvent) => {
      if (
        event.source !== guest ||
        event.origin !== origin ||
        event.data?.channel !== "excalidraw:ready"
      )
        return;
      window.removeEventListener("message", ready);
      connect();
    };
    window.addEventListener("message", ready, { signal: lifetime.signal });
    guest.postMessage({ channel: "excalidraw:probe" }, origin);
  } else {
    connect();
    if (app === "figcraft" || app === "photocraft") {
      if (app === "figcraft") {
        // Send an atomic snapshot on connection and after either preference changes.
        let previous: { photoCopy: boolean; colorVariants: boolean } | undefined;
        const syncFeatures = () => {
          const flags = appModFlags(app);
          const next = {
            photoCopy: flags.includes(runtimeMods.photoCopy.id),
            colorVariants: flags.includes(runtimeMods.colorVariants.id),
          };
          if (
            previous?.photoCopy === next.photoCopy &&
            previous.colorVariants === next.colorVariants
          )
            return;
          previous = next;
          port.postMessage({ type: "figcraftMods", ...next }, []);
        };
        for (const feature of [runtimeMods.photoCopy, runtimeMods.colorVariants])
          stopMods.push(subscribeEditorMod(app, feature.id, syncFeatures));
      }
      stopMods.push(
        subscribeEditorMod(app, runtimeMods.mentions.id, (enabled) => {
          mentionsEnabled = enabled;
          sync();
        }),
      );
    } else {
      sync();
    }
  }
  return () => {
    stopDeparture?.();
    lifetime.abort();
    for (const unsubscribe of stopMods) unsubscribe();
    stop?.();
    port.close();
    inFlight?.finish(false, undefined, "frame-hidden");
    if (editors.get(id) !== bridge) return;
    editors.delete(id);
    reloadedGrants.delete(id);
    // Only the chat that sent last is the one working now. An older chat's unused target never
    // travels, and a tie leaves no way to tell which is in front, so neither does.
    const live = [...bridge.grants.values()].filter(
      (grant) => !grant.confirming && grant.expires > Date.now(),
    );
    const newest = Math.max(...live.map((grant) => grant.at));
    const [only, ...rest] = live.filter((grant) => grant.at === newest);
    // A hidden drawing can't be told from its replacement, so its target ends here.
    if (drawing && only && !rest.length && bridge.fingerprint && bridge.canvas)
      reloadedGrants.set(id, {
        grant: only,
        origin,
        environment,
        fingerprint: bridge.fingerprint,
        revision: bridge.revision,
        at: Date.now(),
      });
    publishAppSelection(key, id, name, null);
  };
}

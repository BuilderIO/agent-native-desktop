// oxlint-disable effecttsgo/node-builtin-import -- Isolated developer tool preferences and UI assets live in Electron main.
import * as Electron from "electron";
import { attachAppView } from "../window/WorkspaceAppShortcuts.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { LAUNCHER_TAB_STOPPED_CHANNEL } from "../ipc/channels.ts";
import {
  DEVELOPER_TOOL_APP_IDS,
  DEVELOPER_TOOL_MODS,
  isDeveloperToolAppId,
  type CreateDeveloperToolsAppsOptions,
  type DeveloperToolAppId,
  type DeveloperToolDockMode,
  type DeveloperToolModState,
  type DeveloperToolPresentation,
  type DeveloperToolTabHandle,
  type DeveloperToolViewportPreset,
  type DeveloperToolsAppsController,
  type StorybookStoryEntry,
  type ValidatedLoopbackTarget,
} from "./DeveloperToolsContract.ts";
import {
  DEVELOPER_TOOL_TOKEN_HEADER,
  startDeveloperToolControllerServer,
  type DeveloperToolControllerServer,
  type DeveloperToolControllerState,
  type DeveloperToolViewportCheckEntry,
} from "./DeveloperToolsControllerServer.ts";
import {
  UNPRIVILEGED_WEB_PREFERENCES,
  collectBlockedLoopbackPorts,
  createDevToolsUiNavigationPolicy,
  createTargetNavigationPolicy,
  isValidStorybookStoryId,
  validateLoopbackTargetUrl,
  verifyUserStorybookUrl,
  type NavigationPolicy,
} from "./DeveloperToolsSecurity.ts";

export {
  isDeveloperToolAppId,
  type CreateDeveloperToolsAppsOptions,
  type DeveloperToolAppId,
  type DeveloperToolDockMode,
  type DeveloperToolModState,
  type DeveloperToolPresentation,
  type DeveloperToolTabHandle,
  type DeveloperToolViewportPreset,
  type DeveloperToolsAppsController,
};

const TOOLBAR_HEIGHT_PX = 40;
const SPLIT_TARGET_RATIO = 0.55;
const STATE_FILE = "state.json";
const MODS_FILE = "mods.json";
const VIEWPORT_WIDTH_PX: Readonly<Record<Exclude<DeveloperToolViewportPreset, "desktop">, number>> =
  {
    mobile: 390,
    tablet: 768,
  };

let nextPartitionId = 0;

interface PersistedPreferences {
  readonly lastUrl?: string | undefined;
  readonly dockMode?: DeveloperToolDockMode | undefined;
}

interface AttachedTarget {
  readonly target: ValidatedLoopbackTarget;
  readonly targetPolicy: NavigationPolicy;
  readonly presentation: DeveloperToolPresentation;
  readonly storyCount?: number | undefined;
  readonly stories?: readonly StorybookStoryEntry[] | undefined;
  activeStoryId?: string | undefined;
  readonly targetSession: Electron.Session;
  readonly targetView?: Electron.WebContentsView | undefined;
  readonly devtoolsView?: Electron.WebContentsView | undefined;
  readonly devtoolsSession?: Electron.Session | undefined;
  readonly targetWindow?: Electron.BrowserWindow | undefined;
  readonly detachListeners: () => void;
}

interface ActiveSession {
  readonly owner: Electron.WebContents;
  readonly controller: AbortController;
  ready: Promise<{ readonly version: string }>;
  server?: DeveloperToolControllerServer | undefined;
  controllerSession?: Electron.Session | undefined;
  controllerView?: Electron.WebContentsView | undefined;
  attachedWindow?: Electron.BrowserWindow | undefined;
  rect?: Electron.Rectangle | null | undefined;
  loaded: boolean;
  dockMode: DeveloperToolDockMode;
  viewport: DeveloperToolViewportPreset;
  enabledMods: readonly string[];
  lastUrl: string;
  activeTarget?: AttachedTarget | undefined;
  targetChain: Promise<void>;
}

export function defaultDeveloperToolsModsRoot(): string {
  const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    ...(resourcesPath ? [NodePath.join(resourcesPath, "editor-mods")] : []),
    NodePath.resolve(here, "../../../../agent-native/upstream/mods"),
    NodePath.resolve(process.cwd(), "agent-native/upstream/mods"),
  ];
  for (const candidate of candidates) {
    if (NodeFS.existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}

function blockDownload(event: Electron.Event): void {
  event.preventDefault();
}

function hardenSession(
  session: Electron.Session,
  policy: NavigationPolicy,
  options?: {
    readonly stampOrigin?: string | undefined;
    readonly stampToken?: string | undefined;
    readonly allowClipboardOrigin?: string | undefined;
  },
): void {
  session.setPermissionCheckHandler((_contents, permission, requestingOrigin) => {
    if (
      permission === "clipboard-sanitized-write" &&
      options?.allowClipboardOrigin &&
      requestingOrigin === options.allowClipboardOrigin
    ) {
      return true;
    }
    return false;
  });
  session.setPermissionRequestHandler((contents, permission, callback) => {
    if (
      permission === "clipboard-sanitized-write" &&
      options?.allowClipboardOrigin &&
      !contents.isDestroyed() &&
      URL.parse(contents.getURL())?.origin === options.allowClipboardOrigin
    ) {
      callback(true);
      return;
    }
    callback(false);
  });
  session.on("will-download", blockDownload);
  session.webRequest.onBeforeRequest(({ url, method, resourceType }, callback) => {
    const parsed = URL.parse(url);
    callback({
      cancel: !parsed || !policy.canRequest(parsed, method, resourceType),
    });
  });
  if (options?.stampOrigin && options.stampToken) {
    const stampOrigin = options.stampOrigin;
    const stampToken = options.stampToken;
    session.webRequest.onBeforeSendHeaders(({ url, requestHeaders }, callback) => {
      const parsed = URL.parse(url);
      callback({
        requestHeaders:
          parsed && parsed.origin === stampOrigin
            ? { ...requestHeaders, [DEVELOPER_TOOL_TOKEN_HEADER]: stampToken }
            : requestHeaders,
      });
    });
  }
}

function guardWebContents(contents: Electron.WebContents, policy: NavigationPolicy): () => void {
  const onWillNavigate = (event: Electron.Event, url?: string) => {
    const ev = event as { readonly url?: string };
    if (!policy.canNavigate(ev.url || url || "")) event.preventDefault();
  };
  const onWillRedirect = (
    event: Electron.Event,
    url?: string,
    _isInPlace?: boolean,
    isMainFrame?: boolean,
  ) => {
    const ev = event as { readonly url?: string; readonly isMainFrame?: boolean };
    const mainFrame = typeof ev.isMainFrame === "boolean" ? ev.isMainFrame : isMainFrame === true;
    if (mainFrame && !policy.canNavigate(ev.url || url || "")) event.preventDefault();
  };
  contents.on("will-navigate", onWillNavigate);
  contents.on("will-redirect", onWillRedirect);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  return () => {
    if (!contents.isDestroyed()) {
      contents.removeListener("will-navigate", onWillNavigate);
      contents.removeListener("will-redirect", onWillRedirect);
    }
  };
}

function embeddedBounds(
  window: Electron.BrowserWindow,
  rect: Electron.Rectangle,
): Electron.Rectangle {
  const { width, height } = window.getContentBounds();
  const zoom = window.webContents.getZoomFactor();
  const x = Math.max(0, Math.round(rect.x * zoom));
  const y = Math.max(0, Math.round(rect.y * zoom));
  return {
    x,
    y,
    width: Math.max(0, Math.min(width, Math.round((rect.x + rect.width) * zoom)) - x),
    height: Math.max(0, Math.min(height, Math.round((rect.y + rect.height) * zoom)) - y),
  };
}

function safeCloseContents(contents: Electron.WebContents | undefined): void {
  if (!contents || contents.isDestroyed()) return;
  try {
    if (typeof contents.isDevToolsOpened === "function" && contents.isDevToolsOpened()) {
      contents.closeDevTools();
    }
  } catch {
    // Ignore teardown errors when DevTools is already closing.
  }
  try {
    contents.close();
  } catch {
    // Ignore if already destroyed.
  }
}

async function clearEphemeralSession(session: Electron.Session | undefined): Promise<void> {
  if (!session) return;
  await Promise.allSettled([
    typeof session.clearCache === "function" ? session.clearCache() : Promise.resolve(),
    typeof session.clearStorageData === "function" ? session.clearStorageData() : Promise.resolve(),
  ]);
}

async function writeAtomicJson(dir: string, filename: string, payload: unknown): Promise<void> {
  await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await NodeFSP.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return;
  const file = NodePath.join(dir, filename);
  const existing = await NodeFSP.lstat(file).catch(() => undefined);
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) return;
  const temp = `${file}.${NodeCrypto.randomUUID()}.tmp`;
  try {
    await NodeFSP.writeFile(temp, JSON.stringify(payload), { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temp, file);
  } finally {
    await NodeFSP.rm(temp, { force: true }).catch(() => {});
  }
}

async function readPreferences(dir: string): Promise<PersistedPreferences> {
  const file = NodePath.join(dir, STATE_FILE);
  try {
    const stat = await NodeFSP.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024) return {};
    const parsed: unknown = JSON.parse(await NodeFSP.readFile(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    return {
      lastUrl: typeof record.lastUrl === "string" ? record.lastUrl : undefined,
      dockMode:
        record.dockMode === "bottom" || record.dockMode === "right" ? record.dockMode : undefined,
    };
  } catch {
    return {};
  }
}

async function writePreferences(dir: string, prefs: PersistedPreferences): Promise<void> {
  await writeAtomicJson(dir, STATE_FILE, {
    ...prefs,
    lastUrl: prefs.lastUrl ? new URL(prefs.lastUrl).origin : undefined,
  });
}

async function readEnabledMods(id: DeveloperToolAppId, dir: string): Promise<readonly string[]> {
  const allowed = new Set(DEVELOPER_TOOL_MODS[id].map((mod) => mod.id));
  const file = NodePath.join(dir, MODS_FILE);
  try {
    const stat = await NodeFSP.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024) return [];
    const parsed: unknown = JSON.parse(await NodeFSP.readFile(file, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed.filter((entry): entry is string => typeof entry === "string" && allowed.has(entry)),
      ),
    ];
  } catch {
    return [];
  }
}

async function writeEnabledMods(dir: string, enabledMods: readonly string[]): Promise<void> {
  await writeAtomicJson(dir, MODS_FILE, enabledMods);
}

function viewportModIdFor(id: DeveloperToolAppId): string {
  return id === "chrome-devtools" ? "responsive-bar" : "viewport-bar";
}

function applyViewportBounds(
  area: Electron.Rectangle,
  viewport: DeveloperToolViewportPreset,
  viewportModActive: boolean,
  zoom: number,
): Electron.Rectangle {
  if (!viewportModActive || viewport === "desktop") return area;
  const requested = Math.round(VIEWPORT_WIDTH_PX[viewport] * zoom);
  const width = Math.max(1, Math.min(area.width, requested));
  const x = area.x + Math.floor((area.width - width) / 2);
  return { x, y: area.y, width, height: area.height };
}

const VIEWPORT_CHECK_WORLD_ID = 1999;
const VIEWPORT_CHECK_ORDER: readonly DeveloperToolViewportPreset[] = [
  "mobile",
  "tablet",
  "desktop",
];

// Runs in an isolated world. Waits until the page is laid out at the expected CSS width, then
// reports sideways overflow in the page and in same-origin child frames (Storybook renders
// stories in a preview iframe). Anything it cannot read comes back as checked:false with a
// reason, never as a pass. Cross-origin frames are never touched: contentDocument is null.
function viewportCheckScript(expectedWidth: number): string {
  return `(async () => {
  const expected = ${JSON.stringify(Math.round(expectedWidth))};
  const root = document.documentElement;
  const frame = () => new Promise((resolve) => {
    const timer = setTimeout(resolve, 100);
    requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
  });
  const deadline = Date.now() + 800;
  let steady = 0;
  while (Date.now() < deadline && steady < 2) {
    await frame();
    steady = Math.abs(root.clientWidth - expected) <= 1 ? steady + 1 : 0;
  }
  const width = root.clientWidth;
  const unchecked = (reason) => ({ width, overflowPx: 0, offenders: [], checked: false, reason });
  if (Math.abs(width - expected) > 1) return unchecked("The page did not resize");
  if (document.readyState !== "complete" || !document.body) return unchecked("The page is still loading");
  const label = (el) => {
    const id = el.id ? "#" + CSS.escape(el.id) : "";
    const cls = typeof el.className === "string" ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2) : [];
    return (el.localName + id + cls.map((c) => "." + CSS.escape(c)).join("")).slice(0, 80);
  };
  const measure = (doc, prefix) => {
    const win = doc.defaultView;
    const docWidth = doc.documentElement.clientWidth;
    const clipped = (el) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (win.getComputedStyle(p).overflowX !== "visible") return true;
      }
      return false;
    };
    const all = doc.body.querySelectorAll("*");
    const found = [];
    let content = 0;
    for (let i = 0; i < Math.min(all.length, 4000); i++) {
      const el = all[i];
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && !/^(script|style|link|meta|noscript)$/.test(el.localName)) content++;
      if (r.width === 0 || r.right <= docWidth + 1) continue;
      if (win.getComputedStyle(el).position === "fixed" || clipped(el)) continue;
      found.push({ selector: prefix + label(el), overflowPx: Math.ceil(r.right - docWidth) });
    }
    return { docWidth, content, overflowPx: Math.max(0, doc.documentElement.scrollWidth - docWidth), offenders: found };
  };
  const top = measure(document, "");
  if (top.content === 0) return unchecked("The page has no visible content");
  let overflowPx = top.overflowPx;
  let offenders = top.offenders;
  let frameWidth;
  const area = width * root.clientHeight;
  for (const f of document.querySelectorAll("iframe")) {
    const box = f.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    const main = box.width * box.height >= area * 0.25;
    let doc = null;
    try { doc = f.contentDocument; } catch { doc = null; }
    if (!doc || !doc.documentElement || !doc.body) {
      if (main) return unchecked("The main frame is not readable from here");
      continue;
    }
    if (doc.readyState !== "complete") {
      if (main) return unchecked("The main frame is still loading");
      continue;
    }
    const cls = doc.body.classList;
    if (cls.contains("sb-show-errordisplay")) return unchecked("The story failed to render");
    if (cls.contains("sb-show-preparing-story") || cls.contains("sb-show-preparing-docs")) {
      return unchecked("The story is still loading");
    }
    const inner = measure(doc, "preview ");
    if (main && inner.content === 0) return unchecked("The story frame has no visible content");
    if (main) frameWidth = inner.docWidth;
    overflowPx = Math.max(overflowPx, inner.overflowPx);
    offenders = offenders.concat(inner.offenders);
  }
  offenders.sort((a, b) => b.overflowPx - a.overflowPx);
  return { width, ...(frameWidth === undefined ? {} : { frameWidth }), overflowPx, offenders: offenders.slice(0, 5), checked: true };
})()`;
}

interface InternalDeveloperToolTab extends DeveloperToolTabHandle {
  mods(): Promise<readonly DeveloperToolModState[]>;
  setMod(modId: string, enabled: boolean): Promise<readonly DeveloperToolModState[]>;
}

function createDeveloperToolTab(
  id: DeveloperToolAppId,
  appRoot: string,
  modsRoot: string,
  options: CreateDeveloperToolsAppsOptions | undefined,
): InternalDeveloperToolTab {
  let current: ActiveSession | undefined;
  let closing = Promise.resolve();
  const definitions = DEVELOPER_TOOL_MODS[id];

  function modStatesFrom(enabled: readonly string[]): readonly DeveloperToolModState[] {
    const enabledSet = new Set(enabled);
    return definitions.map((mod) => ({ ...mod, enabled: enabledSet.has(mod.id) }));
  }

  function resolveBlockedPorts(extraPort?: number): ReadonlySet<number> {
    const raw =
      typeof options?.blockedOrigins === "function"
        ? options.blockedOrigins()
        : options?.blockedOrigins;
    const extra = extraPort !== undefined ? new Set([extraPort]) : undefined;
    return collectBlockedLoopbackPorts(raw, extra);
  }

  function detachAllViews(session: ActiveSession): void {
    const win = session.attachedWindow;
    session.attachedWindow = undefined;
    if (!win || win.isDestroyed()) return;
    for (const view of [
      session.controllerView,
      session.activeTarget?.targetView,
      session.activeTarget?.devtoolsView,
    ]) {
      if (!view) continue;
      try {
        win.contentView.removeChildView(view);
      } catch {
        // Ignore views that were already detached.
      }
    }
  }

  function ensureChildView(window: Electron.BrowserWindow, view: Electron.WebContentsView): void {
    const children = window.contentView.children ?? [];
    if (!children.includes(view)) {
      attachAppView(window, view);
    }
  }

  function removeChildView(
    window: Electron.BrowserWindow,
    view: Electron.WebContentsView | undefined,
  ): void {
    if (!view || window.isDestroyed()) return;
    try {
      window.contentView.removeChildView(view);
    } catch {
      // Ignore already detached view.
    }
  }

  function layout(session: ActiveSession): void {
    const { rect, owner, controllerView } = session;
    if (!controllerView || !session.loaded || controllerView.webContents.isDestroyed()) return;
    const window =
      rect && !owner.isDestroyed() ? Electron.BrowserWindow.fromWebContents(owner) : null;
    if (!window || window.isDestroyed()) {
      detachAllViews(session);
      return;
    }
    const slot = embeddedBounds(window, rect!);
    if (!(slot.width > 0 && slot.height > 0)) {
      detachAllViews(session);
      return;
    }
    if (session.attachedWindow && session.attachedWindow !== window) {
      detachAllViews(session);
    }
    session.attachedWindow = window;

    const zoom = window.webContents.getZoomFactor();
    const syncZoom = (contents: Electron.WebContents) => {
      if (!contents.isDestroyed() && contents.getZoomFactor() !== zoom) {
        contents.setZoomFactor(zoom);
      }
    };

    const viewportModActive = session.enabledMods.includes(viewportModIdFor(id));
    const active = session.activeTarget;
    if (
      active &&
      active.presentation === "tab" &&
      active.targetView &&
      !active.targetView.webContents.isDestroyed()
    ) {
      const barHeight = Math.min(Math.round(TOOLBAR_HEIGHT_PX * zoom), slot.height);
      ensureChildView(window, controllerView);
      controllerView.setBounds({ x: slot.x, y: slot.y, width: slot.width, height: barHeight });
      syncZoom(controllerView.webContents);

      const bodyY = slot.y + barHeight;
      const bodyHeight = Math.max(0, slot.height - barHeight);
      if (bodyHeight <= 0) {
        removeChildView(window, active.targetView);
        removeChildView(window, active.devtoolsView);
        return;
      }

      if (active.devtoolsView && !active.devtoolsView.webContents.isDestroyed()) {
        ensureChildView(window, active.targetView);
        ensureChildView(window, active.devtoolsView);
        if (session.dockMode === "bottom") {
          const targetHeight = Math.max(1, Math.round(bodyHeight * SPLIT_TARGET_RATIO));
          const devtoolsHeight = Math.max(1, bodyHeight - targetHeight);
          active.targetView.setBounds(
            applyViewportBounds(
              { x: slot.x, y: bodyY, width: slot.width, height: targetHeight },
              session.viewport,
              viewportModActive,
              zoom,
            ),
          );
          active.devtoolsView.setBounds({
            x: slot.x,
            y: bodyY + targetHeight,
            width: slot.width,
            height: devtoolsHeight,
          });
        } else {
          const targetWidth = Math.max(1, Math.round(slot.width * SPLIT_TARGET_RATIO));
          const devtoolsWidth = Math.max(1, slot.width - targetWidth);
          active.targetView.setBounds(
            applyViewportBounds(
              { x: slot.x, y: bodyY, width: targetWidth, height: bodyHeight },
              session.viewport,
              viewportModActive,
              zoom,
            ),
          );
          active.devtoolsView.setBounds({
            x: slot.x + targetWidth,
            y: bodyY,
            width: devtoolsWidth,
            height: bodyHeight,
          });
        }
        syncZoom(active.targetView.webContents);
        syncZoom(active.devtoolsView.webContents);
      } else {
        ensureChildView(window, active.targetView);
        active.targetView.setBounds(
          applyViewportBounds(
            { x: slot.x, y: bodyY, width: slot.width, height: bodyHeight },
            session.viewport,
            viewportModActive,
            zoom,
          ),
        );
        syncZoom(active.targetView.webContents);
      }
      return;
    }

    ensureChildView(window, controllerView);
    controllerView.setBounds(slot);
    syncZoom(controllerView.webContents);
  }

  async function teardownTarget(session: ActiveSession): Promise<void> {
    const active = session.activeTarget;
    if (!active) return;
    session.activeTarget = undefined;
    active.detachListeners();

    if (session.attachedWindow && !session.attachedWindow.isDestroyed()) {
      removeChildView(session.attachedWindow, active.targetView);
      removeChildView(session.attachedWindow, active.devtoolsView);
    }

    // Electron does not auto-destroy a custom devToolsWebContents when closing DevTools.
    if (active.targetView) {
      safeCloseContents(active.targetView.webContents);
    }
    if (active.devtoolsView) {
      safeCloseContents(active.devtoolsView.webContents);
    }
    if (active.targetWindow && !active.targetWindow.isDestroyed()) {
      try {
        if (
          typeof active.targetWindow.webContents.isDevToolsOpened === "function" &&
          active.targetWindow.webContents.isDevToolsOpened()
        ) {
          active.targetWindow.webContents.closeDevTools();
        }
      } catch {
        // Ignore teardown race.
      }
      active.targetWindow.destroy();
    }

    await Promise.allSettled([
      clearEphemeralSession(active.targetSession),
      clearEphemeralSession(active.devtoolsSession),
    ]);

    if (current === session) {
      layout(session);
    }
  }

  function runTargetOp<T>(session: ActiveSession, operation: () => Promise<T>): Promise<T> {
    const next = session.targetChain.then(operation, operation);
    session.targetChain = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  function controllerStateOf(session: ActiveSession): DeveloperToolControllerState {
    const viewportModActive = session.enabledMods.includes(viewportModIdFor(id));
    return {
      appId: id,
      connected: Boolean(session.activeTarget),
      presentation: session.activeTarget?.presentation ?? "tab",
      dockMode: session.dockMode,
      activeUrl: session.activeTarget?.target.url ?? null,
      lastUrl: session.lastUrl,
      enabledMods: session.enabledMods,
      viewport: viewportModActive ? session.viewport : "desktop",
      ...(session.activeTarget?.storyCount !== undefined
        ? { storyCount: session.activeTarget.storyCount }
        : {}),
      ...(session.activeTarget?.stories ? { stories: session.activeTarget.stories } : {}),
      ...(session.activeTarget?.activeStoryId
        ? { activeStoryId: session.activeTarget.activeStoryId }
        : {}),
    };
  }

  async function connectTarget(
    session: ActiveSession,
    rawUrl: string,
    requestedDock?: DeveloperToolDockMode,
    requestedPresentation?: DeveloperToolPresentation,
  ): Promise<DeveloperToolControllerState> {
    const blockedPorts = resolveBlockedPorts(session.server?.port);
    const validated = validateLoopbackTargetUrl(rawUrl, { blockedPorts });

    let storyCount: number | undefined;
    let stories: readonly StorybookStoryEntry[] | undefined;
    if (id === "storybook") {
      const check = await verifyUserStorybookUrl(validated.url, {
        blockedPorts,
        fetchImpl: options?.fetchImpl,
      });
      if (!check.ok) {
        const error = new Error(
          check.error ?? `Could not connect to Storybook at ${validated.origin}.`,
        ) as Error & { statusCode?: number };
        error.statusCode = 502;
        throw error;
      }
      storyCount = check.storyCount;
      stories = check.stories;
    }

    const presentation: DeveloperToolPresentation =
      id === "chrome-devtools" && requestedPresentation === "window" ? "window" : "tab";
    const dockMode: DeveloperToolDockMode =
      id === "chrome-devtools" && requestedDock ? requestedDock : session.dockMode;

    await teardownTarget(session);
    session.controller.signal.throwIfAborted();

    const targetPolicy = createTargetNavigationPolicy(validated, { blockedPorts });
    const targetSession = Electron.session.fromPartition(
      `developer-tools-${id}-target-${++nextPartitionId}`,
    );
    hardenSession(targetSession, targetPolicy);

    if (id === "storybook") {
      const targetView = new Electron.WebContentsView({
        webPreferences: {
          ...UNPRIVILEGED_WEB_PREFERENCES,
          session: targetSession,
          devTools: false,
        },
      });
      const contents = targetView.webContents;
      const unguardTarget = guardWebContents(contents, targetPolicy);
      const onGone = () => {
        if (current === session && session.activeTarget?.targetView === targetView) {
          void runTargetOp(session, () => teardownTarget(session));
        }
      };
      contents.once("render-process-gone", onGone);
      contents.once("destroyed", onGone);

      const initialPath = URL.parse(validated.url)?.searchParams.get("path") ?? "";
      const initialStoryId = initialPath.startsWith("/story/")
        ? initialPath.slice("/story/".length)
        : stories?.[0]?.id;

      const attached: AttachedTarget = {
        target: validated,
        targetPolicy,
        presentation: "tab",
        storyCount,
        stories,
        activeStoryId: isValidStorybookStoryId(initialStoryId) ? initialStoryId : undefined,
        targetSession,
        targetView,
        detachListeners: () => {
          unguardTarget();
          if (!contents.isDestroyed()) {
            contents.removeListener("render-process-gone", onGone);
            contents.removeListener("destroyed", onGone);
          }
        },
      };
      session.activeTarget = attached;

      try {
        await contents.loadURL(validated.url);
      } catch {
        await teardownTarget(session);
        const error = new Error(
          `Could not load Storybook at ${validated.url}. Confirm the local server is still running.`,
        ) as Error & { statusCode?: number };
        error.statusCode = 502;
        throw error;
      }

      session.lastUrl = validated.url;
      await writePreferences(appRoot, { lastUrl: validated.url }).catch(() => {});
      layout(session);
      return controllerStateOf(session);
    }

    // Chrome DevTools: reuse Electron's shipped Chromium DevTools UI attached strictly to
    // a fresh isolated unprivileged target (never host shell, unrelated apps, or debug port).
    session.dockMode = dockMode;
    const devtoolsPolicy = createDevToolsUiNavigationPolicy();

    if (presentation === "window") {
      const targetWindow = new Electron.BrowserWindow({
        show: options?.showWindows ?? true,
        width: 1280,
        height: 840,
        title: `Chrome DevTools - ${validated.origin}`,
        autoHideMenuBar: true,
        webPreferences: {
          ...UNPRIVILEGED_WEB_PREFERENCES,
          session: targetSession,
          devTools: true,
        },
      });
      const contents = targetWindow.webContents;
      const unguardTarget = guardWebContents(contents, targetPolicy);
      let unguardDevtools: (() => void) | undefined;

      const onDevToolsOpened = () => {
        const dtContents = contents.devToolsWebContents;
        if (dtContents && !dtContents.isDestroyed()) {
          unguardDevtools?.();
          unguardDevtools = guardWebContents(dtContents, devtoolsPolicy);
        }
      };
      const onClosed = () => {
        if (current === session && session.activeTarget?.targetWindow === targetWindow) {
          void runTargetOp(session, () => teardownTarget(session));
        }
      };
      contents.on("devtools-opened", onDevToolsOpened);
      targetWindow.once("closed", onClosed);
      contents.once("render-process-gone", onClosed);

      const attached: AttachedTarget = {
        target: validated,
        targetPolicy,
        presentation: "window",
        targetSession,
        targetWindow,
        detachListeners: () => {
          unguardTarget();
          unguardDevtools?.();
          if (!contents.isDestroyed()) {
            contents.removeListener("devtools-opened", onDevToolsOpened);
            contents.removeListener("render-process-gone", onClosed);
          }
          if (!targetWindow.isDestroyed()) {
            targetWindow.removeListener("closed", onClosed);
          }
        },
      };
      session.activeTarget = attached;

      try {
        contents.openDevTools({ mode: dockMode, activate: false });
        onDevToolsOpened();
        await contents.loadURL(validated.url);
      } catch {
        await teardownTarget(session);
        const error = new Error(
          `Could not reach ${validated.url}. Start your local development server and try again.`,
        ) as Error & { statusCode?: number };
        error.statusCode = 502;
        throw error;
      }

      session.lastUrl = validated.url;
      await writePreferences(appRoot, { lastUrl: validated.url, dockMode }).catch(() => {});
      layout(session);
      return controllerStateOf(session);
    }

    // Embedded in-tab split: target WebContentsView + isolated Chromium DevTools WebContentsView.
    const targetView = new Electron.WebContentsView({
      webPreferences: {
        ...UNPRIVILEGED_WEB_PREFERENCES,
        session: targetSession,
        devTools: true,
      },
    });
    const devtoolsSession = Electron.session.fromPartition(
      `developer-tools-devtools-ui-${++nextPartitionId}`,
    );
    hardenSession(devtoolsSession, devtoolsPolicy, {
      allowClipboardOrigin: "devtools://devtools",
    });
    const devtoolsView = new Electron.WebContentsView({
      webPreferences: {
        ...UNPRIVILEGED_WEB_PREFERENCES,
        session: devtoolsSession,
        devTools: false,
      },
    });

    const targetContents = targetView.webContents;
    const devtoolsContents = devtoolsView.webContents;
    const unguardTarget = guardWebContents(targetContents, targetPolicy);
    const unguardDevtools = guardWebContents(devtoolsContents, devtoolsPolicy);

    const onGone = () => {
      if (current === session && session.activeTarget?.targetView === targetView) {
        void runTargetOp(session, () => teardownTarget(session));
      }
    };
    targetContents.once("render-process-gone", onGone);
    targetContents.once("destroyed", onGone);
    targetContents.once("devtools-closed", onGone);
    devtoolsContents.once("render-process-gone", onGone);
    devtoolsContents.once("destroyed", onGone);

    const attached: AttachedTarget = {
      target: validated,
      targetPolicy,
      presentation: "tab",
      targetSession,
      targetView,
      devtoolsView,
      devtoolsSession,
      detachListeners: () => {
        unguardTarget();
        unguardDevtools();
        if (!targetContents.isDestroyed()) {
          targetContents.removeListener("render-process-gone", onGone);
          targetContents.removeListener("destroyed", onGone);
          targetContents.removeListener("devtools-closed", onGone);
        }
        if (!devtoolsContents.isDestroyed()) {
          devtoolsContents.removeListener("render-process-gone", onGone);
          devtoolsContents.removeListener("destroyed", onGone);
        }
      },
    };
    session.activeTarget = attached;

    try {
      targetContents.setDevToolsWebContents(devtoolsContents);
      targetContents.openDevTools({ mode: "detach", activate: false });
      await targetContents.loadURL(validated.url);
    } catch {
      await teardownTarget(session);
      const error = new Error(
        `Could not reach ${validated.url}. Start your local development server and try again.`,
      ) as Error & { statusCode?: number };
      error.statusCode = 502;
      throw error;
    }

    session.lastUrl = validated.url;
    await writePreferences(appRoot, { lastUrl: validated.url, dockMode }).catch(() => {});
    layout(session);
    return controllerStateOf(session);
  }

  function close(): Promise<void> {
    const session = current;
    if (!session) return closing;
    current = undefined;
    session.controller.abort();
    session.owner.removeListener("destroyed", ownerGone);
    session.owner.removeListener("render-process-gone", ownerGone);
    session.owner.removeListener("did-navigate", ownerGone);

    detachAllViews(session);
    safeCloseContents(session.controllerView?.webContents);

    closing = session.ready
      .catch(() => {})
      .then(() => session.targetChain.catch(() => {}))
      .then(() => teardownTarget(session))
      .then(() =>
        Promise.allSettled([
          session.server?.close(),
          clearEphemeralSession(session.controllerSession),
        ]),
      )
      .then(() => {});
    return closing;
  }

  function ownerGone(): void {
    void close();
  }

  async function launch(session: ActiveSession): Promise<{ readonly version: string }> {
    const { signal } = session.controller;
    signal.throwIfAborted();

    const [prefs, enabledMods] = await Promise.all([
      readPreferences(appRoot),
      readEnabledMods(id, appRoot),
    ]);
    session.enabledMods = enabledMods;
    if (prefs.dockMode) session.dockMode = prefs.dockMode;
    if (prefs.lastUrl) {
      try {
        const validated = validateLoopbackTargetUrl(prefs.lastUrl, {
          blockedPorts: resolveBlockedPorts(),
        });
        session.lastUrl = validated.url;
      } catch {
        session.lastUrl = "";
      }
    }
    signal.throwIfAborted();

    const uiDir = NodePath.join(modsRoot, id, "ui");
    const starterStoriesDir =
      id === "storybook" ? NodePath.join(modsRoot, id, "starter-stories") : undefined;

    const server = await startDeveloperToolControllerServer({
      uiDir,
      starterStoriesDir,
      handlers: {
        getState: () => controllerStateOf(session),
        onConnect: (payload) =>
          runTargetOp(session, () =>
            connectTarget(session, payload.url, payload.dockMode, payload.presentation),
          ),
        onDisconnect: () =>
          runTargetOp(session, async () => {
            await teardownTarget(session);
            return controllerStateOf(session);
          }),
        onReload: () =>
          runTargetOp(session, async () => {
            const active = session.activeTarget;
            if (!active) return controllerStateOf(session);
            const contents = active.targetView?.webContents ?? active.targetWindow?.webContents;
            if (contents && !contents.isDestroyed()) {
              contents.reload();
            }
            return controllerStateOf(session);
          }),
        onViewport: (viewport) =>
          runTargetOp(session, async () => {
            if (!session.enabledMods.includes(viewportModIdFor(id))) {
              throw new Error("Enable the Responsive Viewport Bar mod to change viewport presets.");
            }
            session.viewport = viewport;
            layout(session);
            return controllerStateOf(session);
          }),
        onViewportCheck: () =>
          runTargetOp(session, async () => {
            if (!session.enabledMods.includes(viewportModIdFor(id))) {
              throw new Error("Enable the Responsive Viewport Bar mod to check the layout.");
            }
            const target = session.activeTarget;
            const view = target?.targetView;
            if (!target || !view || view.webContents.isDestroyed()) {
              throw new Error("Open a page in a tab to check its layout.");
            }
            const original = session.viewport;
            const check: DeveloperToolViewportCheckEntry[] = [];
            try {
              for (const viewport of VIEWPORT_CHECK_ORDER) {
                // A disconnect, tab change or window close mid-check must not report on another page.
                if (
                  session.activeTarget !== target ||
                  session.controller.signal.aborted ||
                  view.webContents.isDestroyed()
                ) {
                  throw new Error("The page changed while checking. Try again.");
                }
                session.viewport = viewport;
                layout(session);
                const zoom = view.webContents.getZoomFactor();
                const expectedWidth = view.getBounds().width / (zoom > 0 ? zoom : 1);
                const measured = (await view.webContents.executeJavaScriptInIsolatedWorld(
                  VIEWPORT_CHECK_WORLD_ID,
                  [{ code: viewportCheckScript(expectedWidth) }],
                )) as Omit<DeveloperToolViewportCheckEntry, "viewport">;
                check.push({ viewport, ...measured });
              }
            } finally {
              session.viewport = original;
              if (current === session) layout(session);
            }
            return { state: controllerStateOf(session), check };
          }),
        ...(id === "chrome-devtools"
          ? {
              onDock: (dockMode: DeveloperToolDockMode) =>
                runTargetOp(session, async () => {
                  session.dockMode = dockMode;
                  await writePreferences(appRoot, {
                    ...(session.lastUrl ? { lastUrl: session.lastUrl } : {}),
                    dockMode,
                  }).catch(() => {});
                  const active = session.activeTarget;
                  if (
                    active?.presentation === "window" &&
                    active.targetWindow &&
                    !active.targetWindow.isDestroyed()
                  ) {
                    active.targetWindow.webContents.closeDevTools();
                    active.targetWindow.webContents.openDevTools({
                      mode: dockMode,
                      activate: false,
                    });
                  } else {
                    layout(session);
                  }
                  return controllerStateOf(session);
                }),
            }
          : {}),
        ...(id === "storybook"
          ? {
              onSelectStory: (storyId: string) =>
                runTargetOp(session, async () => {
                  if (!session.enabledMods.includes("story-jump")) {
                    throw new Error(
                      "Enable the Quick Story Jump mod to switch stories from the bar.",
                    );
                  }
                  const active = session.activeTarget;
                  if (!active?.targetView || active.targetView.webContents.isDestroyed()) {
                    throw new Error("Connect to Storybook before jumping to a story.");
                  }
                  if (
                    !isValidStorybookStoryId(storyId) ||
                    (active.stories && !active.stories.some((story) => story.id === storyId))
                  ) {
                    throw new Error("Unknown story ID.");
                  }
                  const nextUrl = `${active.target.origin}/?path=/story/${encodeURIComponent(storyId)}`;
                  if (!active.targetPolicy.canNavigate(nextUrl)) {
                    throw new Error(
                      "Story navigation must stay on the connected Storybook origin.",
                    );
                  }
                  await active.targetView.webContents.loadURL(nextUrl);
                  active.activeStoryId = storyId;
                  return controllerStateOf(session);
                }),
            }
          : {}),
      },
    });
    session.server = server;
    signal.throwIfAborted();

    const controllerTarget = validateLoopbackTargetUrl(server.url);
    const controllerPolicy = createTargetNavigationPolicy(controllerTarget);
    const controllerSession = Electron.session.fromPartition(
      `developer-tools-${id}-ctrl-${++nextPartitionId}`,
    );
    hardenSession(controllerSession, controllerPolicy, {
      stampOrigin: server.origin,
      stampToken: server.token,
      allowClipboardOrigin: server.origin,
    });
    session.controllerSession = controllerSession;

    const controllerView = new Electron.WebContentsView({
      webPreferences: {
        ...UNPRIVILEGED_WEB_PREFERENCES,
        session: controllerSession,
        devTools: false,
      },
    });
    session.controllerView = controllerView;
    const contents = controllerView.webContents;
    guardWebContents(contents, controllerPolicy);

    const stopped = () => {
      if (current !== session) return;
      void close();
      if (session.owner.isDestroyed()) return;
      if (options?.onTabStopped) {
        options.onTabStopped(id, session.owner);
      } else {
        session.owner.send(LAUNCHER_TAB_STOPPED_CHANNEL, id);
      }
    };
    contents.once("render-process-gone", stopped);
    contents.once("destroyed", stopped);

    await contents.loadURL(server.url);
    signal.throwIfAborted();
    session.loaded = true;
    if (session.rect) layout(session);
    return { version: "local" };
  }

  return {
    async mods(): Promise<readonly DeveloperToolModState[]> {
      return modStatesFrom(await readEnabledMods(id, appRoot));
    },

    async setMod(modId: string, enabled: boolean): Promise<readonly DeveloperToolModState[]> {
      if (!definitions.some((mod) => mod.id === modId)) {
        throw new Error(`Unknown mod "${modId}" for ${id}.`);
      }
      const existing = new Set(await readEnabledMods(id, appRoot));
      if (enabled) existing.add(modId);
      else existing.delete(modId);
      const next = definitions.map((mod) => mod.id).filter((key) => existing.has(key));
      await writeEnabledMods(appRoot, next);
      if (current) {
        current.enabledMods = next;
        if (!enabled && modId === viewportModIdFor(id)) {
          current.viewport = "desktop";
        }
        layout(current);
      }
      return modStatesFrom(next);
    },

    async open(owner: Electron.WebContents): Promise<{ readonly version: string }> {
      if (owner.isDestroyed()) throw new Error("App window closed.");
      if (current) {
        if (current.owner !== owner) throw new Error("App is open in another window.");
        return current.ready;
      }
      const session: ActiveSession = {
        owner,
        controller: new AbortController(),
        ready: Promise.resolve({ version: "local" }),
        loaded: false,
        dockMode: "right",
        viewport: "desktop",
        enabledMods: [],
        lastUrl: "",
        targetChain: Promise.resolve(),
      };
      session.ready = closing.then(() => launch(session));
      current = session;
      owner.once("destroyed", ownerGone);
      owner.once("render-process-gone", ownerGone);
      owner.once("did-navigate", ownerGone);
      try {
        return await session.ready;
      } catch {
        if (current === session) await close();
        throw new Error(
          id === "chrome-devtools"
            ? "Could not open Chrome DevTools. Try again."
            : "Could not open Storybook. Try again.",
        );
      }
    },

    bounds(owner: Electron.WebContents, rect: Electron.Rectangle | null): void {
      if (!current || current.owner !== owner) {
        if (rect) throw new Error("App is closed.");
        return;
      }
      current.rect = rect;
      layout(current);
    },

    capture(owner: Electron.WebContents): Electron.WebContents | undefined {
      if (!current || current.owner !== owner || !current.loaded) return undefined;
      const window = !owner.isDestroyed() ? Electron.BrowserWindow.fromWebContents(owner) : null;
      if (!window || window.isDestroyed() || current.attachedWindow !== window) return undefined;
      const targetContents = current.activeTarget?.targetView?.webContents;
      if (targetContents && !targetContents.isDestroyed()) return targetContents;
      const controllerContents = current.controllerView?.webContents;
      return controllerContents && !controllerContents.isDestroyed()
        ? controllerContents
        : undefined;
    },

    close,

    async remove(): Promise<void> {
      if (current) throw new Error("Close the app before removing it.");
      const removal = closing.then(() => NodeFSP.rm(appRoot, { recursive: true, force: true }));
      closing = removal.catch(() => {});
      await removal;
    },
  };
}

export function createDeveloperToolsApps(
  root: string,
  options?: CreateDeveloperToolsAppsOptions,
): DeveloperToolsAppsController {
  const modsRoot = options?.modsRoot ?? defaultDeveloperToolsModsRoot();
  const entries = new Map<DeveloperToolAppId, InternalDeveloperToolTab>(
    DEVELOPER_TOOL_APP_IDS.map((id) => [
      id,
      createDeveloperToolTab(id, NodePath.join(root, id), modsRoot, options),
    ]),
  );

  return {
    tabs: entries,
    mods(id: DeveloperToolAppId): Promise<readonly DeveloperToolModState[]> {
      return entries.get(id)!.mods();
    },
    setMod(
      id: DeveloperToolAppId,
      modId: string,
      enabled: boolean,
    ): Promise<readonly DeveloperToolModState[]> {
      return entries.get(id)!.setMod(modId, enabled);
    },
    async dispose(): Promise<void> {
      await Promise.allSettled([...entries.values()].map((tab) => tab.close()));
    },
  };
}

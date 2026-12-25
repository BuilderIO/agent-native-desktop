import * as Electron from "electron";
import * as NodeOS from "node:os";
import type { LocalWebId } from "@t3tools/shared/localWebApps";
import { loadLocalGuest, type GuestRecovery } from "./GuestRecovery.ts";
import {
  LAUNCHER_LOCAL_WEB_SELECTION_CHANNEL,
  LAUNCHER_TAB_STOPPED_CHANNEL,
} from "../ipc/channels.ts";
import { watchUnsavedView } from "../window/UnsavedEditors.ts";
import type { LocalWebAssistantAction } from "./LocalWebManifest.ts";
import {
  createDrawDBTab,
  drawDBUrl,
  createLocalTab,
  type LocalGuest,
  createWorldMonitorTab,
  worldMonitorUrl,
} from "./LocalTab.ts";

interface LocalServer {
  origin: string;
  url: string;
  version: string;
  // The guest keeps its browser storage here and presents this token on every request.
  guest?: LocalGuest;
  onLoaded?: (contents: Electron.WebContents) => Promise<void>;
  reviewReply?: (id: string, answer: string) => boolean;
  exited: Promise<void | string>;
  /** Asks the server this launch started, and only it, whether it still answers. */
  health?: () => Promise<"up" | "down">;
  stop(): Promise<void>;
}

type TabApp =
  | {
      id: "hyperframes" | "plannotator" | "opencode";
      start: (signal: AbortSignal) => Promise<LocalServer>;
      remove: () => Promise<void>;
    }
  | {
      id: LocalWebId;
      name: string;
      actions?: readonly LocalWebAssistantAction[];
      start: (
        signal: AbortSignal,
        forward: (selection: string, action: "inline" | "theme" | "route-comment") => boolean,
      ) => Promise<LocalServer>;
      remove: () => Promise<void>;
    }
  | {
      id: "actual-budget" | "opendaw" | "pireel";
      version?: string;
      remove?: () => Promise<void>;
      name: string;
      createView: (signal: AbortSignal) => ReturnType<typeof createLocalTab>;
      url: string;
    }
  | { id: "worldmonitor" }
  | { id: "drawdb"; profile: string };

interface TabSession {
  owner: Electron.WebContents;
  controller: AbortController;
  ready: Promise<{ version: string }>;
  tab?: ReturnType<typeof createLocalTab>;
  server?: LocalServer;
  loaded?: boolean;
  rect?: Electron.Rectangle | null;
  hidden?: boolean;
}

const APP_TAB_STEP_META = Symbol("appTabStepMeta");

interface AppTabStepMeta {
  readonly step: string;
  readonly stderr?: string | undefined;
}

const MAX_LOG_MESSAGE_CHARS = 240;
const MAX_LOG_STDERR_CHARS = 800;

/** Tags an error from an app runtime with the failing step and optional bounded stderr for local logs. */
export function appTabStepError(step: string, cause: unknown, stderr?: string): Error {
  const existing = readAppTabStepMeta(cause);
  if (existing && (!stderr || existing.stderr)) {
    return cause instanceof Error ? cause : new Error(String(cause), { cause });
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  const wrapped = new Error(message, { cause });
  const code =
    cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string"
      ? cause.code
      : undefined;
  if (code) Object.assign(wrapped, { code });
  Object.defineProperty(wrapped, APP_TAB_STEP_META, {
    value: {
      step: existing?.step ?? step,
      stderr: stderr ?? existing?.stderr,
    } satisfies AppTabStepMeta,
    enumerable: false,
  });
  return wrapped;
}

export function readAppTabStepMeta(error: unknown): AppTabStepMeta | undefined {
  let current: unknown = error;
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth++) {
    if (seen.has(current)) break;
    seen.add(current);
    const meta = (current as Record<PropertyKey, unknown>)[APP_TAB_STEP_META] as
      | AppTabStepMeta
      | undefined;
    if (meta) return meta;
    current = "cause" in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return undefined;
}

function sanitizeLogText(text: string, maxChars: number): string {
  const home = NodeOS.homedir();
  let clean = text.replaceAll(/\p{Cc}/gu, " ");
  if (home && home.length > 1) clean = clean.replaceAll(home, "~");
  clean = clean
    .replaceAll(/\/(?:Users|home)\/[^/\s"'`]+/g, "~")
    .replaceAll(/[A-Za-z]:\\Users\\[^\\\s"'`]+/g, "~")
    // Strip URL userinfo, query strings, and fragments that may hold tokens.
    .replaceAll(/(https?:\/\/)([^\s/@]+@)?([^\s/?#]+)(\/[^\s?#]*)?(?:[?#][^\s"'`)]*)?/gi, "$1$3$4")
    // Redact common credential/token patterns.
    .replaceAll(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replaceAll(
      /\b(token|secret|password|passwd|api[_-]?key|authorization|cookie|set-cookie|x-launch)\s*([:=])\s*[^\s,;'"`]+/gi,
      "$1$2[redacted]",
    )
    .replaceAll(/\b(?:ghp_|gho_|ghs_|github_pat_|sk-)[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replaceAll(/\s+/g, " ")
    .trim();
  if (clean.length > maxChars) return `${clean.slice(0, maxChars - 1)}…`;
  return clean;
}

export function formatAppTabFailureLog(appId: string, cause: unknown): string {
  const meta = readAppTabStepMeta(cause);
  const parts: string[] = [];
  let current: unknown = cause;
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth++) {
    if (typeof current === "object") {
      if (seen.has(current)) break;
      seen.add(current);
    }
    const code =
      typeof current === "object" && "code" in current && typeof current.code === "string"
        ? current.code
        : undefined;
    const rawMessage =
      current instanceof Error
        ? current.message
        : typeof current === "string"
          ? current
          : String(current);
    const firstLine = rawMessage.split(/\r?\n/, 1)[0] ?? "";
    const clean = sanitizeLogText(firstLine, MAX_LOG_MESSAGE_CHARS);
    const entry = code ? `${code}: ${clean}` : clean;
    if (entry && parts.at(-1) !== entry) parts.push(entry);
    current =
      typeof current === "object" && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  const summary = parts.join(" <- ") || "unknown error";
  const stderr = meta?.stderr ? sanitizeLogText(meta.stderr, MAX_LOG_STDERR_CHARS) : "";
  const stepPart = meta?.step ? ` (step: ${meta.step})` : "";
  const stderrPart = stderr ? ` | stderr: ${stderr}` : "";
  return `[app-tab] ${appId} open failed${stepPart}: ${summary}${stderrPart}`;
}

const DOWNLOAD_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ERR_NAME_NOT_RESOLVED",
  "ERR_INTERNET_DISCONNECTED",
  "ERR_NETWORK_CHANGED",
  "ERR_CONNECTION_TIMED_OUT",
  "ERR_CONNECTION_RESET",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "CERT_HAS_EXPIRED",
]);

function classifyAppTabFailure(cause: unknown): "space" | "download" | "general" {
  let current: unknown = cause;
  const seen = new Set<unknown>();
  let download = false;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth++) {
    if (typeof current === "object") {
      if (seen.has(current)) break;
      seen.add(current);
    }
    const code =
      typeof current === "object" && "code" in current && typeof current.code === "string"
        ? current.code
        : undefined;
    const msg =
      current instanceof Error ? current.message : typeof current === "string" ? current : "";
    if (
      code === "ENOSPC" ||
      code === "EDQUOT" ||
      /\bfree \d+\s*(?:mb|gb)\b|not enough (?:free )?space|no space left|disk is (?:almost )?full/i.test(
        msg,
      )
    ) {
      return "space";
    }
    const loopback = /127\.0\.0\.1|localhost|\[::1\]/i.test(msg);
    if (
      !loopback &&
      ((code && DOWNLOAD_CODES.has(code)) ||
        /could not download|tool checksum did not match|tool download is too large|fetch failed|failed to fetch/i.test(
          msg,
        ))
    ) {
      download = true;
    }
    current =
      typeof current === "object" && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return download ? "download" : "general";
}

function appTabDisplayName(app: TabApp): string {
  if ("name" in app) return app.name;
  switch (app.id) {
    case "hyperframes":
      return "HyperFrames";
    case "plannotator":
      return "Plannotator";
    case "opencode":
      return "OpenCode";
    case "drawdb":
      return "drawDB";
    case "worldmonitor":
      return "World Monitor";
  }
}

function appTabFailureMessage(app: TabApp, cause: unknown): string {
  const kind = classifyAppTabFailure(cause);
  const label = appTabDisplayName(app);
  if (kind === "space")
    return `Not enough free space to install ${label}. Free up disk space and try again.`;
  if (kind === "download")
    return `Could not download ${label}. Check your connection and try again.`;
  return "name" in app
    ? `Could not start ${app.name}. Try again.`
    : app.id === "hyperframes"
      ? "Could not start HyperFrames. Check your connection and try again."
      : app.id === "plannotator"
        ? "Could not start Plannotator. Check your connection and try again."
        : app.id === "opencode"
          ? "Could not start OpenCode. Check your connection and try again."
          : app.id === "drawdb"
            ? "Could not open drawDB. Check your connection and try again."
            : "Could not open World Monitor. Check your connection and try again.";
}

// These lose unsaved work when they close, and only answer beforeunload with it. Others may shut
// parts of themselves down on that event, so read an app's handler before adding it.
const asksBeforeLeaving = new Set<string>(["opendaw", "svgedit", "jsoncrack"]);

export function createAppTab(app: TabApp) {
  let current: TabSession | undefined;
  let closing = Promise.resolve();

  function close() {
    const session = current;
    if (!session) return closing;
    current = undefined;
    session.controller.abort();
    session.owner.removeListener("destroyed", ownerGone);
    session.owner.removeListener("render-process-gone", ownerGone);
    session.owner.removeListener("did-navigate", ownerGone);
    session.tab?.detach();
    const contents = session.tab?.view.webContents;
    if (contents && !contents.isDestroyed()) contents.close();
    closing = session.ready.catch(() => {}).then(() => session.server?.stop());
    return closing;
  }
  function ownerGone() {
    void close();
  }

  function layout(session: TabSession) {
    const { rect, owner, tab } = session;
    if (!tab || !session.loaded) return;
    const window = rect && !owner.isDestroyed() && Electron.BrowserWindow.fromWebContents(owner);
    if (window) tab.place(window, rect);
    else tab.detach();
  }

  async function launch(session: TabSession, recovery?: GuestRecovery) {
    const { signal } = session.controller;
    signal.throwIfAborted();
    function forward(selection: string, action: "inline" | "theme" | "route-comment") {
      if (
        app.id !== "code-server" ||
        current !== session ||
        (action !== "theme" && (!session.loaded || !session.rect || session.hidden)) ||
        session.owner.isDestroyed()
      )
        return false;
      // The workbench publishes its colors during startup, before it has visible bounds.
      session.owner.send(LAUNCHER_LOCAL_WEB_SELECTION_CHANNEL, {
        id: app.id,
        action,
        selection,
      });
      return true;
    }
    const server = "start" in app ? await app.start(signal, forward) : undefined;
    if (server) session.server = server;
    signal.throwIfAborted();
    const tab =
      "createView" in app
        ? app.createView(signal)
        : server
          ? server.guest
            ? createLocalTab(server.origin, undefined, server.guest)
            : createLocalTab(server.origin)
          : "profile" in app
            ? createDrawDBTab(app.profile)
            : createWorldMonitorTab();
    session.tab = tab;
    const contents = tab.view.webContents;
    function stopped(feedback?: string) {
      if (current !== session) return;
      void close();
      if (session.owner.isDestroyed()) return;
      if (app.id === "plannotator" && feedback !== undefined)
        session.owner.send(LAUNCHER_TAB_STOPPED_CHANNEL, app.id, feedback);
      else session.owner.send(LAUNCHER_TAB_STOPPED_CHANNEL, app.id);
    }
    if (app.id === "plannotator" && server) {
      // The stock success page assumes a connected agent. After the local CLI accepts
      // a decision, show its actual result in the shell instead. Leave failed sends visible.
      contents.session.webRequest.onHeadersReceived((response, resume) => {
        const url = new URL(response.url);
        if (
          current === session &&
          response.method === "POST" &&
          response.statusCode === 200 &&
          url.origin === server.origin &&
          (url.pathname === "/api/feedback" || url.pathname === "/api/exit")
        ) {
          session.hidden = true;
          tab.view.setVisible(false);
        }
        resume({});
      });
    }
    if ("actions" in app && app.actions?.length) {
      // The selection comes from the host, never from the page. The shell shows it and asks first.
      contents.on("context-menu", (_event, params) => {
        const selection = params.selectionText.trim().slice(0, 8_000);
        if (!selection || current !== session || session.owner.isDestroyed()) return;
        Electron.Menu.buildFromTemplate([
          { role: "copy" },
          { type: "separator" },
          ...app.actions!.map((action) => ({
            label: action.label,
            click: () => {
              if (current === session && !session.owner.isDestroyed())
                session.owner.send(LAUNCHER_LOCAL_WEB_SELECTION_CHANNEL, {
                  id: app.id,
                  action: action.id,
                  selection,
                });
            },
          })),
        ]).popup();
      });
    }
    void server?.exited.then((result) => stopped(typeof result === "string" ? result : undefined));
    contents.once("render-process-gone", () => stopped());
    contents.once("destroyed", () => stopped());
    await tab.ready;
    signal.throwIfAborted();
    if (server) {
      // Chromium can stall a startup view transition for four seconds in a zero-size view.
      // Give the detached guest a viewport while it loads. Only layout() may attach it.
      const window = Electron.BrowserWindow.fromWebContents(session.owner);
      if (window) tab.view.setBounds({ ...window.getContentBounds(), x: 0, y: 0 });
      await loadLocalGuest(contents, server.url, { signal, ...(recovery && { recovery }) });
      await server.onLoaded?.(contents);
    } else {
      await contents.loadURL(
        "createView" in app ? app.url : app.id === "drawdb" ? drawDBUrl : worldMonitorUrl,
      );
    }
    signal.throwIfAborted();
    session.loaded = true;
    if ("name" in app && asksBeforeLeaving.has(app.id)) {
      const host = Electron.BrowserWindow.fromWebContents(session.owner);
      if (host) watchUnsavedView(host, contents, app.name);
    }
    if (session.rect) layout(session);
    return {
      version: server?.version ?? ("createView" in app ? app.version : undefined) ?? "web",
    };
  }

  return {
    async open(owner: Electron.WebContents, recovery?: GuestRecovery) {
      if (owner.isDestroyed()) throw new Error("App window closed.");
      if (current) {
        if (current.owner !== owner) throw new Error("App is open in another window.");
        return current.ready;
      }
      const session: TabSession = {
        owner,
        controller: new AbortController(),
        ready: closing.then(() => launch(session, recovery)),
      };
      current = session;
      owner.once("destroyed", ownerGone);
      owner.once("render-process-gone", ownerGone);
      owner.once("did-navigate", ownerGone);
      try {
        return await session.ready;
      } catch (cause) {
        if (current === session) await close();
        // oxlint-disable-next-line effecttsgo/global-console -- Electron main process diagnostic log outside Effect runtime.
        console.error(formatAppTabFailureLog(app.id, cause));
        throw new Error(appTabFailureMessage(app, cause), { cause });
      }
    },
    bounds(owner: Electron.WebContents, rect: Electron.Rectangle | null) {
      if (!current || current.owner !== owner) {
        if (rect) throw new Error("App is closed.");
        return;
      }
      current.rect = rect;
      layout(current);
    },
    reviewReply(owner: Electron.WebContents, id: string, answer: string) {
      return current?.owner === owner && current.server?.reviewReply?.(id, answer);
    },
    capture(owner: Electron.WebContents): Electron.WebContents | undefined {
      if (!current || current.owner !== owner || current.hidden) return undefined;
      const window = !owner.isDestroyed() && Electron.BrowserWindow.fromWebContents(owner);
      if (!window || !current.tab?.isVisible(window)) return undefined;
      const contents = current.tab.view.webContents;
      return contents.isDestroyed() ? undefined : contents;
    },
    /** "unknown" unless this tab has a loaded guest whose own server can be asked. */
    async health(): Promise<"up" | "down" | "unknown"> {
      const session = current;
      if (!session?.loaded || !session.server?.health) return "unknown";
      const answer = await session.server.health();
      return current === session ? answer : "unknown";
    },
    close,
    remove() {
      if (!("remove" in app) || !app.remove)
        throw new Error("This website has no runtime to remove.");
      if (current) throw new Error("Close the app before removing it.");
      const removal = closing.then(app.remove);
      closing = removal.catch(() => {});
      return removal;
    },
  };
}

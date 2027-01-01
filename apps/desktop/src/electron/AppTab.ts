import { connectionFailure } from "@agent-native/shell/storeDownload";
import * as Electron from "electron";
import { watchesAppEdits } from "@agent-native/shell/unsavedEditors";
import type { LocalWebId } from "@t3tools/shared/localWebApps";
import { actualBudgetSaveNote } from "./ActualBudgetSource.ts";
import { loadLocalGuest, type GuestRecovery } from "./GuestRecovery.ts";
import {
  CODE_SERVER_EDIT_CHANNEL,
  LAUNCHER_LOCAL_WEB_SELECTION_CHANNEL,
  LAUNCHER_TAB_STOPPED_CHANNEL,
  LAUNCHER_T3_WINDOW_CHANNEL,
} from "../ipc/channels.ts";
import {
  checkUnsavedView,
  confirmCloseUnsavedViews,
  flushUnsavedView,
  noteEditorInput,
  watchUnsavedView,
  watchTextAutosave,
  type UnsavedViewTarget,
} from "../window/UnsavedEditors.ts";
import { createGuestWindow } from "./GuestWindow.ts";
import { codeServerWindow } from "./localWeb/codeServerWindow.ts";
import type { LocalWebAssistantAction } from "./LocalWebManifest.ts";
import {
  createDrawDBTab,
  drawDBUrl,
  createLocalTab,
  type LocalGuest,
  createWorldMonitorTab,
  worldMonitorUrl,
} from "./LocalTab.ts";
import { downloadFailed, memoryRequired } from "./ImmichRuntime.ts";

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
      id: "actual-budget" | "affine" | "opendaw" | "pireel";
      version?: string;
      remove?: () => Promise<void>;
      name: string;
      createView: (signal: AbortSignal) => ReturnType<typeof createLocalTab>;
      url: string;
    }
  | { id: "worldmonitor" }
  | { id: "drawdb"; profile: string };

interface TabSession {
  readonly token: symbol;
  owner: Electron.WebContents;
  controller: AbortController;
  ready: Promise<{ version: string }>;
  tab?: ReturnType<typeof createLocalTab>;
  server?: LocalServer;
  loaded?: boolean;
  rect?: Electron.Rectangle | null;
  hidden?: boolean;
  popup?: ReturnType<typeof createGuestWindow>;
  placed?: boolean;
  preferSeparate?: boolean;
}

interface AppTabCloseOptions {
  readonly confirm?: boolean;
  readonly flush?: boolean;
  readonly action?: "close" | "reload";
  readonly expectedSession?: symbol;
}

const APP_TAB_STEP_META = Symbol("appTabStepMeta");

interface AppTabStepMeta {
  readonly step: string;
  readonly stderr?: string | undefined;
}

const MAX_EXEC_STDERR_BYTES = 8_192;

function readErrorStderr(cause: unknown): string | undefined {
  if (!cause || typeof cause !== "object" || !("stderr" in cause)) return undefined;
  const raw = (cause as { stderr?: unknown }).stderr;
  let text: string | undefined;
  if (typeof raw === "string") text = raw;
  else if (Buffer.isBuffer(raw)) text = raw.subarray(0, MAX_EXEC_STDERR_BYTES).toString("utf8");
  if (!text) return undefined;
  if (Buffer.byteLength(text, "utf8") > MAX_EXEC_STDERR_BYTES) {
    text = Buffer.from(text, "utf8").subarray(0, MAX_EXEC_STDERR_BYTES).toString("utf8");
  }
  return text.trim() ? text : undefined;
}

/** Tags an error from an app runtime with the failing step and optional bounded stderr for local logs. */
export function appTabStepError(step: string, cause: unknown, stderr?: string): Error {
  const existing = readAppTabStepMeta(cause);
  const resolvedStderr = stderr ?? existing?.stderr ?? readErrorStderr(cause);
  if (existing && (!resolvedStderr || existing.stderr)) {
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
      stderr: resolvedStderr,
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

const ALLOWED_STEPS = new Set(["node", "npm", "render server", "export tools", "start"]);

const ALLOWED_ERROR_CLASSES = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "DOMException",
  "AbortError",
  "TimeoutError",
]);

const ERROR_CODE_SHAPE = /^(?:E[A-Z0-9_]{2,30}|ERR_[A-Z0-9_]{2,40})$/;

const ALLOWED_ERROR_CODES = new Set([
  "ENOSPC",
  "EDQUOT",
  "EACCES",
  "EPERM",
  "EROFS",
  "ENOENT",
  "EEXIST",
  "EISDIR",
  "ENOTDIR",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EADDRINUSE",
  "EMFILE",
  "ENOMEM",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EBUSY",
  "ENOTEMPTY",
  "EINVAL",
  "ESRCH",
  "E400",
  "E401",
  "E403",
  "E404",
  "E408",
  "E429",
  "E500",
  "E502",
  "E503",
  "E504",
  "EFETCH",
  "ERR_ABORTED",
  "ERR_NAME_NOT_RESOLVED",
  "ERR_INTERNET_DISCONNECTED",
  "ERR_NETWORK_CHANGED",
  "ERR_CONNECTION_TIMED_OUT",
  "ERR_CONNECTION_RESET",
  "ERR_CONNECTION_REFUSED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "ERR_SSL_WRONG_VERSION_NUMBER",
  "ERR_INVALID_URL",
]);

const ALLOWED_SIGNALS = new Set([
  "SIGABRT",
  "SIGALRM",
  "SIGBUS",
  "SIGFPE",
  "SIGHUP",
  "SIGILL",
  "SIGINT",
  "SIGKILL",
  "SIGPIPE",
  "SIGQUIT",
  "SIGSEGV",
  "SIGTERM",
  "SIGTRAP",
]);

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  "nodejs.org",
  "registry.npmjs.org",
  "storage.googleapis.com",
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "raw.githubusercontent.com",
  "127.0.0.1",
  "localhost",
]);

const ALLOWED_SANDBOX_OPS = new Set([
  "file-read-data",
  "file-read-metadata",
  "file-read-xattr",
  "file-write-create",
  "file-write-data",
  "file-write-mode",
  "file-write-owner",
  "file-write-unlink",
  "file-write-xattr",
  "file-ioctl",
  "file-map-executable",
  "network-outbound",
  "network-inbound",
  "network-bind",
  "mach-lookup",
  "mach-register",
  "process-exec",
  "process-fork",
  "sysctl-read",
  "sysctl-write",
  "ipc-posix-shm-read-data",
  "ipc-posix-shm-write-data",
  "forbidden-sandbox-reinit",
]);

function normalizeErrorCode(raw: string): string {
  const upper = raw.toUpperCase();
  return ERROR_CODE_SHAPE.test(upper) && ALLOWED_ERROR_CODES.has(upper) ? upper : "other";
}

function extractAllowedHosts(text: string): string[] {
  const hosts: string[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s"'`)<>]+/gi)) {
    try {
      const hostname = new URL(match[0]).hostname.toLowerCase();
      if (!hostname) continue;
      const mapped = ALLOWED_DOWNLOAD_HOSTS.has(hostname) ? hostname : "other";
      if (!hosts.includes(mapped)) hosts.push(mapped);
    } catch {
      // Ignore malformed URL-like text.
    }
  }
  return hosts;
}

function extractSandboxOps(stderr: string): string[] {
  const ops: string[] = [];
  for (const line of stderr.split(/\r?\n/)) {
    if (!/\bsandbox(?:-exec)?\b|\bdeny\b/i.test(line)) continue;
    for (const match of line.matchAll(/\bdeny(?:\(\d+\))?\s+([a-z0-9_-]{3,40})\b/gi)) {
      const op = match[1]?.toLowerCase();
      if (op && ALLOWED_SANDBOX_OPS.has(op) && !ops.includes(op)) ops.push(op);
    }
    if (/\bforbidden-sandbox-reinit\b/i.test(line) && !ops.includes("forbidden-sandbox-reinit")) {
      ops.push("forbidden-sandbox-reinit");
    }
  }
  return ops;
}

function extractHttpStatuses(text: string): number[] {
  const statuses: number[] = [];
  for (const match of text.matchAll(
    /\b(?:HTTP|status(?:\s+code)?)\s*[:/]?\s*([1-5]\d\d)\b|\bnpm\s+(?:ERR!|error)\s+([45]\d\d)\b/gi,
  )) {
    const num = Number(match[1] ?? match[2]);
    if (Number.isInteger(num) && num >= 100 && num <= 599 && !statuses.includes(num)) {
      statuses.push(num);
    }
  }
  return statuses;
}

interface CauseNode {
  readonly rawCode?: string | undefined;
  readonly exitCode?: number | undefined;
  readonly signal?: string | undefined;
  readonly httpStatus?: number | undefined;
  readonly name?: string | undefined;
  readonly address?: string | undefined;
  readonly message: string;
  readonly stderr?: string | undefined;
}

function collectCauseChain(cause: unknown): CauseNode[] {
  const nodes: CauseNode[] = [];
  let current: unknown = cause;
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth++) {
    if (typeof current === "object") {
      if (seen.has(current)) break;
      seen.add(current);
    }
    const obj = typeof current === "object" ? (current as Record<string, unknown>) : undefined;
    const rawCodeVal = obj?.code;
    const rawCode =
      typeof rawCodeVal === "string" && rawCodeVal.trim() ? rawCodeVal.trim() : undefined;
    const exitCode =
      typeof obj?.exitCode === "number" &&
      Number.isInteger(obj.exitCode) &&
      obj.exitCode > 0 &&
      obj.exitCode < 256
        ? obj.exitCode
        : typeof obj?.status === "number" &&
            Number.isInteger(obj.status) &&
            obj.status > 0 &&
            obj.status < 256
          ? obj.status
          : !(current instanceof DOMException) &&
              typeof rawCodeVal === "number" &&
              Number.isInteger(rawCodeVal) &&
              rawCodeVal > 0 &&
              rawCodeVal < 256
            ? rawCodeVal
            : undefined;
    const signal =
      typeof obj?.signal === "string" && ALLOWED_SIGNALS.has(obj.signal) ? obj.signal : undefined;
    const message =
      current instanceof Error ? current.message : typeof current === "string" ? current : "";
    const statusFromProp =
      typeof obj?.statusCode === "number" &&
      Number.isInteger(obj.statusCode) &&
      obj.statusCode >= 100 &&
      obj.statusCode <= 599
        ? obj.statusCode
        : typeof obj?.status === "number" &&
            Number.isInteger(obj.status) &&
            obj.status >= 400 &&
            obj.status <= 599
          ? obj.status
          : undefined;
    const httpStatus = statusFromProp ?? extractHttpStatuses(message)[0];
    const name = current instanceof Error ? current.name : undefined;
    const address = typeof obj?.address === "string" ? obj.address : undefined;
    const stderr = readErrorStderr(current);
    nodes.push({ rawCode, exitCode, signal, httpStatus, name, address, message, stderr });
    current = obj && "cause" in obj ? obj.cause : undefined;
  }
  return nodes;
}

const ALLOWED_APP_IDS = new Set([
  "hyperframes",
  "plannotator",
  "opencode",
  "drawdb",
  "stackedit",
  "mermaid",
  "chartdb",
  "mazanoke",
  "memos",
  "code-server",
  "syncthing",
  "openclaw",
  "open-webui",
  "comfyui",
  "immich",
  "svgedit",
  "graphviz",
  "jsoncrack",
  "dbgate",
  "actual-budget",
  "affine",
  "opendaw",
  "pireel",
  "worldmonitor",
]);

/** Formats a local diagnostic log line strictly from fixed-form allowlisted fields (zero free text). */
export function formatAppTabFailureLog(appId: string, cause: unknown): string {
  const safeAppId = ALLOWED_APP_IDS.has(appId) ? appId : "own-app";
  const meta = readAppTabStepMeta(cause);
  const nodes = collectCauseChain(cause);
  let rawStderr = meta?.stderr;
  let errorClass: string | undefined;
  const codes: string[] = [];
  const exits: number[] = [];
  const signals: string[] = [];
  const https: number[] = [];
  const hosts: string[] = [];
  const sandboxOps: string[] = [];
  const add = <T>(list: T[], value: T) => {
    if (!list.includes(value)) list.push(value);
  };
  for (const node of nodes) {
    if (!rawStderr && node.stderr) rawStderr = node.stderr;
    if (node.name) {
      const normalized = ALLOWED_ERROR_CLASSES.has(node.name) ? node.name : "other";
      if (!errorClass || (errorClass === "Error" && normalized !== "Error")) {
        errorClass = normalized;
      }
    }
    if (node.rawCode) add(codes, normalizeErrorCode(node.rawCode));
    if (node.exitCode !== undefined) add(exits, node.exitCode);
    if (node.signal) add(signals, node.signal);
    if (node.httpStatus !== undefined) add(https, node.httpStatus);
    for (const host of extractAllowedHosts(node.message)) add(hosts, host);
  }
  if (rawStderr) {
    for (const npmCode of extractNpmStderrCodes(rawStderr)) {
      add(codes, normalizeErrorCode(npmCode));
    }
    for (const status of extractHttpStatuses(rawStderr)) add(https, status);
    for (const host of extractAllowedHosts(rawStderr)) add(hosts, host);
    for (const op of extractSandboxOps(rawStderr)) add(sandboxOps, op);
  }
  const fields: string[] = [];
  if (errorClass) fields.push(`error=${errorClass}`);
  for (const code of codes) fields.push(`code=${code}`);
  for (const exit of exits) fields.push(`exit=${exit}`);
  for (const signal of signals) fields.push(`signal=${signal}`);
  for (const status of https) fields.push(`http=${status}`);
  for (const host of hosts) fields.push(`host=${host}`);
  for (const op of sandboxOps) fields.push(`sandbox=${op}`);
  if (rawStderr) fields.push(`stderrBytes=${Buffer.byteLength(rawStderr, "utf8")}`);
  const summary = fields.join(", ") || "error=other";
  const stepPart = meta?.step && ALLOWED_STEPS.has(meta.step) ? ` (step: ${meta.step})` : "";
  return `[app-tab] ${safeAppId} open failed${stepPart}: ${summary}`;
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
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "E403",
  "E404",
  "E429",
  "E500",
  "E502",
  "E503",
  "E504",
]);

const KNOWN_NON_DOWNLOAD_CODES = new Set([
  "EACCES",
  "EPERM",
  "EROFS",
  "ENOENT",
  "EEXIST",
  "EISDIR",
  "ENOTDIR",
  "EADDRINUSE",
  "ECONNREFUSED",
  "EMFILE",
  "ENOMEM",
  "EBUSY",
  "ENOTEMPTY",
  "EINVAL",
  "ESRCH",
  "ERR_ABORTED",
]);

function extractNpmStderrCodes(stderr: string | undefined): string[] {
  if (!stderr) return [];
  const codes: string[] = [];
  for (const match of stderr.matchAll(/\bnpm\s+(?:ERR!|error)\s+(?:code|errno)\s+([^\s,;]+)/gi)) {
    const code = match[1]?.trim();
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

function isLoopbackNode(node: CauseNode): boolean {
  if (
    node.address &&
    /^(?:127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/i.test(node.address)
  ) {
    return true;
  }
  if (/\b(?:127\.0\.0\.1|localhost)\b|\[::1\]/i.test(node.message)) return true;
  for (const host of extractAllowedHosts(node.message)) {
    if (host === "localhost" || host === "127.0.0.1") {
      return true;
    }
  }
  return false;
}

function classifyAppTabFailure(cause: unknown): "space" | "download" | "general" {
  const meta = readAppTabStepMeta(cause);
  const nodes = collectCauseChain(cause);
  const rawCodes: string[] = [];
  let isLocal = meta?.step === "start";
  for (const node of nodes) {
    if (node.rawCode) rawCodes.push(node.rawCode.toUpperCase());
    for (const npmCode of extractNpmStderrCodes(node.stderr)) {
      rawCodes.push(npmCode.toUpperCase());
    }
    if (isLoopbackNode(node)) isLocal = true;
  }
  for (const npmCode of extractNpmStderrCodes(meta?.stderr)) {
    rawCodes.push(npmCode.toUpperCase());
  }

  // Classify with raw error codes first across the entire cause chain (never through the log list).
  if (rawCodes.some((code) => code === "ENOSPC" || code === "EDQUOT")) return "space";
  if (!isLocal && rawCodes.some((code) => DOWNLOAD_CODES.has(code))) return "download";
  // A known non-download code (such as EACCES) blocks message fallback; an unknown code does not.
  if (rawCodes.some((code) => KNOWN_NON_DOWNLOAD_CODES.has(code))) return "general";

  // Inspect exact host messages when no decisive code matched (wrong-size/checksum stay general).
  for (const node of nodes) {
    if (
      /\bfree \d+\s*(?:mb|gb)\b|not enough (?:free )?space|no space left|disk is (?:almost )?full|free up (?:some )?disk space/i.test(
        node.message,
      )
    ) {
      return "space";
    }
  }
  if (!isLocal) {
    for (const node of nodes) {
      if (
        /^Could not download [^.\n/\\]+\.?$|^(?:fetch failed|Failed to fetch)$/.test(
          node.message.trim(),
        )
      ) {
        return "download";
      }
    }
  }
  return "general";
}

function isCancelledOpen(session: TabSession, cause: unknown): boolean {
  if (session.controller.signal.aborted || session.owner.isDestroyed()) return true;
  const nodes = collectCauseChain(cause);
  if (nodes.some((node) => node.name === "TimeoutError")) return false;
  return nodes.some((node) => node.name === "AbortError" || node.rawCode === "ERR_ABORTED");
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
  // Immich's own reasons say more than "could not start".
  if (app.id === "immich" && cause instanceof Error) {
    if (cause.message === memoryRequired || cause.message === downloadFailed) return cause.message;
  }
  if (cause instanceof Error && connectionFailure(cause.message)) return cause.message;
  const kind = classifyAppTabFailure(cause);
  const label = appTabDisplayName(app);
  if (kind === "space")
    return `Not enough free space to install ${label}. Free up disk space and try again.`;
  if (kind === "download")
    return `Could not download ${label}. Check your connection and try again.`;
  if (app.id === "drawdb") return "Could not open drawDB. Try again.";
  if (app.id === "worldmonitor") return "Could not open World Monitor. Try again.";
  return `Could not start ${label}. Try again.`;
}

export function createAppTab(app: TabApp) {
  let current: TabSession | undefined;
  let closing = Promise.resolve();
  let closingOwner: Electron.WebContents | undefined;
  // Actual can't be asked through beforeunload, so it gets its own check.
  const watchesEdits = watchesAppEdits(app.id) || app.id === "actual-budget";
  const title = appTabDisplayName(app);

  async function stopServer(session: TabSession) {
    try {
      await session.server?.stop();
    } catch {
      // The view is already gone. A failed shutdown must not block the next open.
      // oxlint-disable-next-line effecttsgo/global-console -- Main process diagnostic without server error details.
      console.error("[app-tab] local server failed to stop");
    }
  }

  async function close(options?: AppTabCloseOptions): Promise<boolean> {
    const initial = current;
    if (!initial) {
      await closing;
      return true;
    }
    if (options?.expectedSession && initial.token !== options.expectedSession) {
      return false;
    }
    if (watchesEdits && initial.loaded && initial.tab) {
      const contents = initial.tab.view.webContents;
      if (!contents.isDestroyed()) {
        if (options?.confirm) {
          const host =
            initial.popup?.window ??
            (!initial.owner.isDestroyed() && Electron.BrowserWindow.fromWebContents(initial.owner));
          if (host) {
            const confirmed = await confirmCloseUnsavedViews(
              host,
              [{ contents, title }],
              options.action ?? "close",
            );
            if (!confirmed) return false;
          }
        } else if (options?.flush) {
          await flushUnsavedView(contents);
        }
      }
    }
    const session = current;
    if (!session) {
      await closing;
      return true;
    }
    // A newer session replaced this tab while we were waiting; leave the new one open.
    if (session !== initial) return false;
    closingOwner = session.owner;
    current = undefined;
    session.controller.abort();
    session.owner.removeListener("destroyed", ownerGone);
    session.owner.removeListener("render-process-gone", ownerGone);
    session.owner.removeListener("did-navigate", ownerGone);
    session.tab?.detach();
    session.popup?.window?.destroy();
    const contents = session.tab?.view.webContents;
    if (contents && !contents.isDestroyed()) contents.close();
    closing = session.ready.catch(() => {}).then(() => stopServer(session));
    await closing;
    closingOwner = undefined;
    return true;
  }
  function ownerGone() {
    void close();
  }

  function reportWindow(session: TabSession) {
    if (current === session && !session.owner.isDestroyed())
      session.owner.send(LAUNCHER_T3_WINDOW_CHANNEL, !!session.popup?.window, app.id);
  }

  function layout(session: TabSession) {
    if (current !== session) return;
    const { rect, owner, tab } = session;
    if (!tab || !session.loaded) return;
    if (session.popup?.window) return tab.place(session.popup.window, null);
    if (rect && !session.placed) {
      session.placed = true;
      if (session.preferSeparate && session.popup) return session.popup.show();
    }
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
        (action !== "theme" &&
          (!session.loaded || (!session.rect && !session.popup?.window) || session.hidden)) ||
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
            ? createLocalTab(
                server.origin,
                app.id === "code-server" ? codeServerWindow.preload : undefined,
                server.guest,
              )
            : createLocalTab(server.origin)
          : "profile" in app
            ? createDrawDBTab(app.profile)
            : createWorldMonitorTab();
    session.tab = tab;
    const contents = tab.view.webContents;
    if (app.id === "stackedit")
      contents.on("dom-ready", () => watchTextAutosave(contents.mainFrame, "pre.editor__inner"));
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
    if (app.id === "code-server") {
      session.popup = createGuestWindow(
        app.name,
        () => (current === session ? tab : undefined),
        () => layout(session),
        () => reportWindow(session),
        {
          ...codeServerWindow,
          owner: session.owner,
          async close() {
            const closed = await close({ confirm: true, expectedSession: session.token });
            if (closed && !current && !session.owner.isDestroyed())
              session.owner.send(LAUNCHER_TAB_STOPPED_CHANNEL, app.id, "");
            return closed;
          },
        },
      );
    }
    session.loaded = true;
    if (watchesEdits) {
      const host = Electron.BrowserWindow.fromWebContents(session.owner);
      if (host) {
        if (app.id === "code-server") {
          contents.ipc.on(CODE_SERVER_EDIT_CHANNEL, () => {
            if (current === session) noteEditorInput(host);
          });
        }
        watchUnsavedView(
          host,
          contents,
          title,
          app.id === "code-server"
            ? codeServerWindow.checkDirty
            : app.id === "actual-budget"
              ? actualBudgetSaveNote
              : undefined,
        );
      }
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
      const controller = new AbortController();
      const session: TabSession = {
        token: Symbol("app-tab-session"),
        owner,
        controller,
        ready: Promise.resolve({ version: "" }),
      };
      // Wrap errors on the shared ready promise so a second opener receives the same clean message
      // instead of the raw error, and cancelled starts are not logged as failures.
      const launched = closing.then(() => launch(session, recovery));
      session.ready = launched.catch(async (cause) => {
        const cancelled = isCancelledOpen(session, cause);
        if (current === session) {
          current = undefined;
          session.controller.abort();
          session.owner.removeListener("destroyed", ownerGone);
          session.owner.removeListener("render-process-gone", ownerGone);
          session.owner.removeListener("did-navigate", ownerGone);
          session.tab?.detach();
          session.popup?.window?.destroy();
          const contents = session.tab?.view.webContents;
          if (contents && !contents.isDestroyed()) contents.close();
          closing = stopServer(session);
          await closing;
        }
        if (!cancelled) {
          // oxlint-disable-next-line effecttsgo/global-console -- Electron main process diagnostic log outside Effect runtime.
          console.error(formatAppTabFailureLog(app.id, cause));
        }
        throw new Error(appTabFailureMessage(app, cause), { cause });
      });
      current = session;
      owner.once("destroyed", ownerGone);
      owner.once("render-process-gone", ownerGone);
      owner.once("did-navigate", ownerGone);
      return session.ready;
    },
    setSeparate(owner: Electron.WebContents, separate: boolean) {
      if (!current || current.owner !== owner || !current.popup) throw new Error("App is closed.");
      current.placed = true;
      if (separate) current.popup.show();
      else current.popup.dock();
    },
    // Safety decisions target the exact running session, independent of which
    // window requested a restore. Never transfer ownership or close unsaved work.
    hideSession(token: symbol) {
      if (current?.token !== token) return;
      current.rect = null;
      layout(current);
    },
    bounds(owner: Electron.WebContents, rect: Electron.Rectangle | null, separate = false) {
      if (!current || current.owner !== owner) {
        if (rect && owner !== closingOwner) throw new Error("App is closed.");
        return;
      }
      if (rect && !current.rect && current.placed && current.popup) reportWindow(current);
      current.preferSeparate = separate;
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
    /** Current session identity token, so callers never close a replacement session. */
    sessionToken(): symbol | undefined {
      return current?.token;
    },
    /** Returns the loaded view target for batched unload confirmation, when this app is watched. */
    unsavedTarget(): UnsavedViewTarget | undefined {
      if (!watchesEdits || !current?.loaded || !current.tab) return undefined;
      const contents = current.tab.view.webContents;
      return contents.isDestroyed() ? undefined : { contents, title };
    },
    /** Checks for edits without showing a dialog; true if the app objects, undefined if it hangs. */
    async checkUnsaved(): Promise<boolean | undefined> {
      if (!watchesEdits || !current?.loaded || !current.tab) return false;
      const contents = current.tab.view.webContents;
      if (contents.isDestroyed()) return false;
      return checkUnsavedView(contents);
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

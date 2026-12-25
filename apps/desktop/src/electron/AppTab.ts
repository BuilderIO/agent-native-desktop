import * as Electron from "electron";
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

const MAX_EXEC_STDERR_BYTES = 8_192;
const MAX_FILTERED_STDERR_LINES = 4;
const MAX_FILTERED_STDERR_CHARS = 500;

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

const KNOWN_SAFE_MESSAGES = new Set([
  "Studio stopped before opening.",
  "Unexpected Studio server.",
  "Unexpected Studio URL.",
  "Unexpected Studio project.",
  "Unexpected Studio render server.",
  "Invalid Studio directory.",
  "No free Studio port.",
  "Free 600 MB to install Studio export tools.",
  "The tool checksum did not match.",
  "The tool download is too large.",
  "Could not download Node.js.",
  "Could not download Node.js 24.",
  "Could not download Chrome Headless Shell.",
  "Could not download FFmpeg.",
  "Could not download pnpm.",
  "Could not download Git.",
  "The local app did not finish opening.",
  "App location changed.",
  "fetch failed",
]);

const KNOWN_STDERR_LINE =
  /^\s*npm\s+(?:ERR!|error)\s+(?:code|errno|syscall|status|network|E[A-Z0-9_]+|403|404|429|500|502|503|504)\b|\bsandbox(?:-exec)?\b.*\bdeny\b|\bdeny\(\d+\)\s+[a-z0-9_*-]+|\bdeny\s+(?:file-|network-|mach-|process-|sysctl-)[a-z0-9_*-]*|\bdyld(?:\[\d+\])?:|\b(?:ENOSPC|EDQUOT|EACCES|EPERM|EROFS|ENOENT|EEXIST|EISDIR|ENOTDIR|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EADDRINUSE|EMFILE|ENOMEM|EPIPE|EHOSTUNREACH|ENETUNREACH|ERR_TLS_[A-Z0-9_]+|CERT_[A-Z0-9_]+|UNABLE_TO_VERIFY_LEAF_SIGNATURE|SIGKILL|SIGSEGV|SIGABRT|Killed:\s*9|HTTP\s+[45]\d\d)\b/i;

function extractHostnames(text: string): string[] {
  const hosts: string[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s"'`)<>]+/gi)) {
    try {
      const hostname = new URL(match[0]).hostname;
      if (hostname && !hosts.includes(hostname)) hosts.push(hostname);
    } catch {
      // Ignore malformed URL-like text.
    }
  }
  return hosts;
}

function scrubStderrLine(line: string): string {
  return (
    line
      .replaceAll(/\p{Cc}/gu, " ")
      // Replace every quoted string first so tokens, filenames, or document text in quotes never survive.
      .replaceAll(/"[^"]*"|'[^']*'|`[^`]*`/g, '"[redacted]"')
      // Replace every URL with hostname only (no userinfo, path, query, or fragment).
      .replaceAll(/https?:\/\/[^\s,;)<>]+/gi, (raw) => {
        try {
          const host = new URL(raw).hostname;
          return host || "<url>";
        } catch {
          return "<url>";
        }
      })
      // Replace filesystem paths (absolute, home-relative, relative, dyld @rpath, or Windows paths).
      .replaceAll(/(?:~|\.{1,2}|[A-Za-z]:|@[A-Za-z_]+)?(?:\/|\\)[^\s:;,)\]]+/g, "<path>")
      // Replace standalone filenames with common extensions.
      .replaceAll(
        /\b[\w.-]+\.(?:docx?|xlsx?|pptx?|pdf|txt|md|json|ya?ml|png|jpe?g|mp4|mov|eml|mbox|mailcraft|tgz|tar\.gz|zip|key|pem|env|db|sqlite|dylib|so|node|js|mjs|cjs)\b/gi,
        "<path>",
      )
      .replaceAll(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
      .replaceAll(
        /\b(token|secret|password|passwd|api[_-]?key|authorization|cookie|set-cookie|x-launch)\s*([:=])\s*[^\s,;'"`]+/gi,
        "$1$2[redacted]",
      )
      .replaceAll(/\s+/g, " ")
      .trim()
  );
}

function filterKnownStderr(raw: string): string {
  const totalBytes = Buffer.byteLength(raw, "utf8");
  const matched: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!KNOWN_STDERR_LINE.test(line)) continue;
    const scrubbed = scrubStderrLine(line);
    if (scrubbed && !matched.includes(scrubbed)) matched.push(scrubbed);
    if (matched.length >= MAX_FILTERED_STDERR_LINES) break;
  }
  if (matched.length === 0) return `unrecognized output, ${totalBytes} bytes`;
  const joined = matched.join("; ");
  return joined.length > MAX_FILTERED_STDERR_CHARS
    ? `${joined.slice(0, MAX_FILTERED_STDERR_CHARS - 1)}…`
    : joined;
}

interface CauseNode {
  readonly code?: string | undefined;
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
    const rawCode = obj?.code;
    const code =
      typeof rawCode === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(rawCode) ? rawCode : undefined;
    const rawExit =
      typeof obj?.exitCode === "number"
        ? obj.exitCode
        : typeof obj?.status === "number" && obj.status > 0 && obj.status < 256
          ? obj.status
          : typeof rawCode === "number" && Number.isInteger(rawCode) && rawCode > 0 && rawCode < 256
            ? rawCode
            : undefined;
    const signal =
      typeof obj?.signal === "string" && /^SIG[A-Z0-9]{1,12}$/.test(obj.signal)
        ? obj.signal
        : undefined;
    const message =
      current instanceof Error ? current.message : typeof current === "string" ? current : "";
    const statusFromProp =
      typeof obj?.statusCode === "number" && obj.statusCode >= 100 && obj.statusCode <= 599
        ? obj.statusCode
        : typeof obj?.status === "number" && obj.status >= 400 && obj.status <= 599
          ? obj.status
          : undefined;
    const statusFromMsg = /\b(?:HTTP|status(?:\s+code)?)\s*[:/]?\s*([45]\d\d)\b/i.exec(
      message,
    )?.[1];
    const httpStatus = statusFromProp ?? (statusFromMsg ? Number(statusFromMsg) : undefined);
    const name = current instanceof Error ? current.name : undefined;
    const address = typeof obj?.address === "string" ? obj.address : undefined;
    const stderr = readErrorStderr(current);
    nodes.push({ code, exitCode: rawExit, signal, httpStatus, name, address, message, stderr });
    current = obj && "cause" in obj ? obj.cause : undefined;
  }
  return nodes;
}

export function formatAppTabFailureLog(appId: string, cause: unknown): string {
  const meta = readAppTabStepMeta(cause);
  const nodes = collectCauseChain(cause);
  const fields: string[] = [];
  const pushUnique = (item: string) => {
    if (!fields.includes(item)) fields.push(item);
  };
  let rawStderr = meta?.stderr;
  for (const node of nodes) {
    if (!rawStderr && node.stderr) rawStderr = node.stderr;
    if (node.code) pushUnique(`code=${node.code}`);
    if (node.exitCode !== undefined) pushUnique(`exit=${node.exitCode}`);
    if (node.signal) pushUnique(`signal=${node.signal}`);
    if (node.httpStatus !== undefined) pushUnique(`http=${node.httpStatus}`);
    for (const host of extractHostnames(node.message)) pushUnique(`host=${host}`);
    if (KNOWN_SAFE_MESSAGES.has(node.message)) pushUnique(`reason=${node.message}`);
    else if (node.name === "TimeoutError") pushUnique("reason=TimeoutError");
  }
  if (rawStderr) {
    for (const npmCode of extractNpmStderrCodes(rawStderr)) pushUnique(`code=${npmCode}`);
    for (const host of extractHostnames(rawStderr)) pushUnique(`host=${host}`);
  }
  const summary = fields.join(", ") || "unrecognized error";
  const stepPart = meta?.step ? ` (step: ${meta.step})` : "";
  const stderrPart = rawStderr ? ` | stderr: ${filterKnownStderr(rawStderr)}` : "";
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
  "E403",
  "E404",
  "E429",
  "E500",
  "E502",
  "E503",
  "E504",
]);

function extractNpmStderrCodes(stderr: string | undefined): string[] {
  if (!stderr) return [];
  const codes: string[] = [];
  for (const match of stderr.matchAll(
    /\bnpm\s+(?:ERR!|error)\s+code\s+([A-Z][A-Z0-9_]{1,40})\b/gi,
  )) {
    const code = match[1]?.toUpperCase();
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
  for (const host of extractHostnames(node.message)) {
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
      return true;
    }
  }
  return false;
}

function classifyAppTabFailure(cause: unknown): "space" | "download" | "general" {
  const meta = readAppTabStepMeta(cause);
  const nodes = collectCauseChain(cause);
  const codes: string[] = [];
  let isLocal = meta?.step === "start";
  for (const node of nodes) {
    if (node.code) codes.push(node.code);
    for (const npmCode of extractNpmStderrCodes(node.stderr)) codes.push(npmCode);
    if (isLoopbackNode(node)) isLocal = true;
  }
  for (const npmCode of extractNpmStderrCodes(meta?.stderr)) codes.push(npmCode);

  // Classify by error code first across the entire cause chain.
  if (codes.some((code) => code === "ENOSPC" || code === "EDQUOT")) return "space";
  if (codes.length > 0) {
    if (!isLocal && codes.some((code) => DOWNLOAD_CODES.has(code))) return "download";
    return "general";
  }

  // Only inspect message text when no error code is present in the chain.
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
        /could not download|tool checksum did not match|tool download is too large|fetch failed|failed to fetch/i.test(
          node.message,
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
  return nodes.some((node) => node.name === "AbortError" || node.code === "ERR_ABORTED");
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
      const controller = new AbortController();
      const session: TabSession = {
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
          const contents = session.tab?.view.webContents;
          if (contents && !contents.isDestroyed()) contents.close();
          const stopping = Promise.resolve().then(() => session.server?.stop());
          closing = stopping;
          await stopping;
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

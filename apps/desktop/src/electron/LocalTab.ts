// oxlint-disable effecttsgo/node-builtin-import -- Resolve the sandboxed save preload beside the main bundle.
import * as NodePath from "node:path";
import * as Electron from "electron";
import { attachAppView } from "../window/WorkspaceAppShortcuts.ts";
import { localAppOrigin } from "../preview/customAppOrigin.ts";
import {
  localSave,
  showDownloadRefusal,
  type DataDownloads,
  type ServerDownloads,
} from "./LocalSave.ts";
import type { ServerDownload } from "./LocalWebManifest.ts";
import type { LocalAppCapabilities, LocalAppPermission } from "./LocalApps.ts";

export const webPreferences = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webviewTag: false,
};

let nextPartition = 0;

// A guest whose browser storage outlives the tab. The session lives in its own folder, so one
// profile's pages never see another's, and the headers go on every request and socket to the
// guest's origin from outside the page, so the page never holds them.
export interface LocalGuest {
  readonly storage: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly serverDownload?: ServerDownload;
  readonly imageDataExtensions?: readonly ("png" | "jpeg" | "svg")[];
  readonly dataPrefixes?: DataDownloads["prefixes"];
  readonly downloadFilenames?: readonly string[];
  readonly allowBlobExport?: (name: string, mimeType: string) => boolean;
  readonly savePicker?: { extension?: string | undefined };
  readonly exportExtensions?: readonly string[];
  readonly blobUrls?: boolean;
  readonly allowedReadOrigins?: readonly string[];
}

// Copy buttons need the browser clipboard. Reading what the person copied elsewhere stays denied.
function copyOnly(origin: string) {
  const allow = (permission: string, requestingOrigin: string) =>
    permission === "clipboard-sanitized-write" && URL.parse(requestingOrigin)?.origin === origin;
  return { check: allow, request: allow };
}

export function createLocalTab(origin: string, preload?: string, guest?: LocalGuest) {
  if (localAppOrigin(origin) !== origin) throw new Error("Expected a loopback origin.");
  const imagePrefixes = {
    svg: "data:image/svg+xml;charset=utf-8,",
    jpeg: "data:image/jpeg;base64,",
    png: "data:image/png;base64,",
  };
  const prefixes =
    guest?.dataPrefixes ??
    (guest?.imageDataExtensions?.length
      ? Object.fromEntries(guest.imageDataExtensions.map((ext) => [ext, imagePrefixes[ext]]))
      : undefined);
  const socketOrigin = origin.replace("http:", "ws:");
  const readOrigins = new Set(
    (guest?.allowedReadOrigins ?? []).flatMap((entry) => {
      const parsed = URL.parse(entry);
      return parsed && parsed.protocol === "https:" && !parsed.username && !parsed.password
        ? [parsed.origin]
        : [];
    }),
  );
  return isolatedView(
    (url) => localAppOrigin(url) === origin,
    (url, method) => {
      if (url.protocol === "data:") return true;
      if (url.protocol === "blob:") return guest?.blobUrls !== false && url.origin === origin;
      if (
        (url.protocol === "http:" && url.origin === origin) ||
        (url.protocol === "ws:" && url.origin === socketOrigin)
      )
        return true;
      return (
        readOrigins.size > 0 &&
        (method === "GET" || method === "HEAD") &&
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        readOrigins.has(url.origin)
      );
    },
    preload,
    guest && {
      session: Electron.session.fromPath(guest.storage),
      permissions: copyOnly(origin),
      ...(guest.serverDownload
        ? { server: { origin, rule: guest.serverDownload, headers: guest.headers } }
        : {}),
      ...(guest.savePicker ? { savePicker: guest.savePicker } : {}),
      ...(guest.allowBlobExport ? { stageDownloads: true } : {}),
      ...(prefixes ? { data: { origin, prefixes } } : {}),
      download(event, item) {
        const url = URL.parse(item.getURL());
        if (url?.protocol !== "blob:" || url.origin !== origin) return blockDownload(event);
        const name = item.getFilename();
        if (
          guest.downloadFilenames?.includes(name) ||
          guest.exportExtensions?.some((ext) => name.toLowerCase().endsWith("." + ext))
        )
          return;
        if (
          guest.allowBlobExport &&
          item.getURLChain().length === 1 &&
          guest.allowBlobExport(name, item.getMimeType())
        )
          return;
        blockDownload(event);
      },
      stamp: { origins: new Set([origin, socketOrigin]), headers: guest.headers },
    },
  );
}

const dashboard = "https://www.worldmonitor.app";
const api = "https://api.worldmonitor.app";
export const worldMonitorUrl = dashboard + "/dashboard";
const resources = new Set([
  dashboard,
  api,
  "https://maps.worldmonitor.app",
  "https://tiles.openfreemap.org",
  "https://protomaps.github.io",
]);

export function worldMonitorRequest(url: URL, method: string) {
  if (url.protocol === "data:") return true;
  if (url.protocol === "blob:") return url.origin === dashboard;
  if (url.protocol !== "https:" || url.username || url.password || !resources.has(url.origin))
    return false;
  // Public dashboard data needs an anonymous session. Account and telemetry endpoints stay outside this guest.
  return (
    method === "GET" ||
    method === "HEAD" ||
    method === "OPTIONS" ||
    (method === "POST" && url.origin === api && url.pathname === "/api/wm-session")
  );
}

export function createWorldMonitorTab() {
  return isolatedView((url) => {
    const target = URL.parse(url);
    return (
      target?.origin === dashboard &&
      target.pathname === "/dashboard" &&
      !target.username &&
      !target.password
    );
  }, worldMonitorRequest);
}

const drawDBOrigin = "https://www.drawdb.app";
export const drawDBUrl = drawDBOrigin + "/editor";

export function drawDBRequest(url: URL, method: string) {
  if (method !== "GET" && method !== "HEAD") return false;
  if (url.protocol === "data:") return true;
  return url.origin === drawDBOrigin && !url.username && !url.password;
}

export const drawDBExportExtensions = [
  "sql",
  "json",
  "dbml",
  "md",
  "png",
  "jpg",
  "jpeg",
  "svg",
  "pdf",
] as const;

export function allowDrawDBExport(url: string, name: string) {
  const source = URL.parse(url);
  return (
    source?.protocol === "blob:" &&
    source.origin === drawDBOrigin &&
    drawDBExportExtensions.some((extension) => name.toLowerCase().endsWith("." + extension))
  );
}

function saveDrawDBExport(event: Electron.Event, item: Electron.DownloadItem) {
  if (!allowDrawDBExport(item.getURL(), item.getFilename())) event.preventDefault();
}

export function createDrawDBTab(profile: string) {
  // drawDB stores the user's diagrams in IndexedDB. Never share the shell's session.
  return isolatedView(
    (url) => {
      const target = URL.parse(url);
      return (
        !!target &&
        target.protocol === "https:" &&
        drawDBRequest(target, "GET") &&
        (target.pathname === "/editor" || target.pathname.startsWith("/editor/"))
      );
    },
    drawDBRequest,
    undefined,
    {
      session: Electron.session.fromPath(profile),
      download: saveDrawDBExport,
      permissions: copyOnly(drawDBOrigin),
    },
  );
}

function originKey(url: string) {
  const parsed = URL.parse(url);
  if (!parsed || !parsed.host || parsed.username || parsed.password) return undefined;
  return `${parsed.protocol}//${parsed.host}`;
}

export function isLocalAppPermissionAllowed(
  permission: string,
  requestingOrigin: string,
  expectedOrigin: string,
  capabilities?: LocalAppCapabilities,
  mediaTypes?: readonly string[],
): boolean {
  const granted = capabilities?.permissions;
  if (!granted?.length) return false;
  if (originKey(requestingOrigin) !== expectedOrigin) return false;
  const set = new Set<LocalAppPermission>(granted);
  switch (permission) {
    case "midi":
    case "midiSysex":
      return set.has("midi");
    case "media": {
      if (!mediaTypes?.length) return set.has("microphone") || set.has("camera");
      return mediaTypes.every((kind) =>
        kind === "audio" ? set.has("microphone") : kind === "video" ? set.has("camera") : false,
      );
    }
    case "clipboard-read":
      return set.has("clipboard-read");
    case "clipboard-sanitized-write":
      return set.has("clipboard-write");
    case "fullscreen":
      return set.has("fullscreen");
    case "screen-wake-lock":
      return set.has("screen-wake-lock");
    default:
      return false;
  }
}

const localAppHostPattern = /^(app-[a-f0-9]{24})-(saved|v[a-f0-9]{24})\.localapp\.invalid$/;

export interface LocalAppViewOptions {
  readonly url: string;
  readonly serve: (request: Request) => Promise<Response>;
  readonly capabilities?: LocalAppCapabilities | undefined;
  readonly storage?: string | undefined;
}

export function createLocalAppView(options: LocalAppViewOptions) {
  const target = URL.parse(options.url);
  if (!target || !localAppHostPattern.test(target.host) || target.username || target.password) {
    throw new Error("Expected a local app URL.");
  }
  const scheme = target.protocol.slice(0, -1);
  const expectedOrigin = `${target.protocol}//${target.host}`;
  const connectOrigins = new Set(
    (options.capabilities?.connect ?? []).flatMap((entry) => {
      const parsed = URL.parse(entry);
      return parsed && parsed.protocol === "https:" && !parsed.username && !parsed.password
        ? [parsed.origin]
        : [];
    }),
  );
  const allowBlob = (url: URL) =>
    url.protocol === "blob:" &&
    (url.origin === expectedOrigin || url.pathname.startsWith(`${expectedOrigin}/`));
  const allowSameOrigin = (url: URL) =>
    url.protocol === target.protocol && url.host === target.host && !url.username && !url.password;
  const allowDownload = (event: Electron.Event, item: Electron.DownloadItem) => {
    if (options.capabilities?.downloads !== true) {
      event.preventDefault();
      return;
    }
    const parsed = URL.parse(item.getURL());
    if (!parsed || (!allowBlob(parsed) && !allowSameOrigin(parsed))) {
      event.preventDefault();
    }
  };
  return isolatedView(
    (url) => {
      const parsed = URL.parse(url);
      return Boolean(parsed && allowSameOrigin(parsed));
    },
    (url, method) => {
      if (url.protocol === "data:") return true;
      if (allowBlob(url)) return true;
      if (allowSameOrigin(url)) return method === "GET" || method === "HEAD";
      return (
        connectOrigins.size > 0 &&
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        connectOrigins.has(url.origin)
      );
    },
    undefined,
    {
      session: options.storage
        ? Electron.session.fromPath(options.storage)
        : Electron.session.fromPartition(`local-app-${++nextPartition}`),
      download: allowDownload,
      protocol: { scheme, serve: options.serve },
      permissions: {
        check: (permission, requestingOrigin, mediaType) =>
          isLocalAppPermissionAllowed(
            permission,
            requestingOrigin,
            expectedOrigin,
            options.capabilities,
            mediaType ? [mediaType] : undefined,
          ),
        request: (permission, requestingOrigin, mediaTypes) =>
          isLocalAppPermissionAllowed(
            permission,
            requestingOrigin,
            expectedOrigin,
            options.capabilities,
            mediaTypes,
          ),
      },
      clearCache: Boolean(options.storage),
    },
  );
}

function blockDownload(event: Electron.Event) {
  event.preventDefault();
}

const sessionDownloads = new WeakMap<Electron.Session, ReturnType<typeof localSave>>();

export function isolatedView(
  canNavigate: (url: string) => boolean,
  allow: (url: URL, method: string) => boolean,
  preload?: string,
  website?: {
    session: Electron.Session;
    download: typeof saveDrawDBExport;
    savePicker?: LocalGuest["savePicker"];
    stageDownloads?: boolean;
    data?: DataDownloads;
    server?: ServerDownloads;
    stamp?: { origins: ReadonlySet<string>; headers: Readonly<Record<string, string>> };
    protocol?: { scheme: string; serve: (request: Request) => Promise<Response> };
    permissions?: {
      check: (permission: string, requestingOrigin: string, mediaType?: string) => boolean;
      request: (
        permission: string,
        requestingOrigin: string,
        mediaTypes?: readonly string[],
      ) => boolean;
    };
    clearCache?: boolean;
  },
) {
  // Cookies ignore ports. A replacement server must never receive its predecessor's cookie.
  const session =
    website?.session ?? Electron.session.fromPartition(`local-tab-${++nextPartition}`);
  if (website?.protocol) {
    const { scheme, serve } = website.protocol;
    if (session.protocol.isProtocolHandled(scheme)) session.protocol.unhandle(scheme);
    session.protocol.handle(scheme, serve);
  }
  const check = website?.download ?? blockDownload;
  const download =
    website?.savePicker || website?.stageDownloads || website?.data || website?.server
      ? localSave(check, website.data, website.server)
      : (event: Electron.Event, item: Electron.DownloadItem, contents: Electron.WebContents) => {
          check(event, item);
          if (event.defaultPrevented) showDownloadRefusal(contents);
        };
  if (website?.permissions) {
    const { check, request } = website.permissions;
    session.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) =>
      check(
        permission,
        requestingOrigin,
        typeof details?.mediaType === "string" ? details.mediaType : undefined,
      ),
    );
    session.setPermissionRequestHandler((contents, permission, answer, details) => {
      const origin =
        typeof details?.requestingUrl === "string" && details.requestingUrl
          ? details.requestingUrl
          : contents.getURL();
      const mediaTypes =
        details && "mediaTypes" in details && Array.isArray(details.mediaTypes)
          ? (details.mediaTypes as readonly string[])
          : undefined;
      answer(request(permission, origin, mediaTypes));
    });
  } else {
    session.setPermissionCheckHandler(() => false);
    session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  }
  // Only a reused website profile can have a handler from an earlier tab.
  if (website?.session) {
    const previousDownload = sessionDownloads.get(website.session);
    if (previousDownload) website.session.off("will-download", previousDownload);
    website.session.off("will-download", download);
    sessionDownloads.set(website.session, download);
  }
  session.on("will-download", download);
  session.webRequest.onBeforeRequest(({ url, method, resourceType }, answer) => {
    const target = URL.parse(url);
    // DownloadItem does not expose the request method. Gate it before the request leaves.
    const server = website?.server;
    if (
      server &&
      target?.origin === server.origin &&
      target.pathname === server.rule.path &&
      method !== "GET"
    ) {
      answer({ cancel: true });
      return showDownloadRefusal(contents);
    }
    answer({
      cancel:
        !target || !allow(target, method) || (resourceType === "mainFrame" && !canNavigate(url)),
    });
  });
  const stamp = website?.stamp;
  if (stamp)
    session.webRequest.onBeforeSendHeaders(({ url, requestHeaders }, answer) => {
      const target = URL.parse(url);
      answer({
        requestHeaders:
          target && stamp.origins.has(target.origin)
            ? { ...requestHeaders, ...stamp.headers }
            : requestHeaders,
      });
    });
  // A kept or rolled-back edition must not be served from the previous launch's cached files.
  const ready = stamp || website?.clearCache ? session.clearCache() : Promise.resolve();

  const view = new Electron.WebContentsView({
    webPreferences: {
      ...webPreferences,
      session,
      // The native Save picker can truncate a file before the session denies the write.
      disableBlinkFeatures: "FileSystemAccessLocal",
      ...(website?.savePicker
        ? {
            preload: NodePath.join(__dirname, "local-save-preload.cjs"),
            additionalArguments: website.savePicker.extension
              ? ["--local-save-extension=." + website.savePicker.extension]
              : [],
          }
        : preload
          ? { preload }
          : {}),
    },
  });
  const contents = view.webContents;
  contents.once("destroyed", () => {
    session.off("will-download", download);
    if (sessionDownloads.get(session) === download) sessionDownloads.delete(session);
  });
  contents.on("will-navigate", (event) => {
    if (!canNavigate(event.url)) event.preventDefault();
  });
  contents.on("will-redirect", (event) => {
    if (event.isMainFrame && !canNavigate(event.url)) event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  let attached: Electron.BrowserWindow | undefined;
  function detach() {
    if (attached && !attached.isDestroyed()) attached.contentView.removeChildView(view);
    attached = undefined;
  }
  return {
    view,
    detach,
    ready,
    focused: () => attached?.isFocused(),
    isVisible(window?: Electron.BrowserWindow) {
      if (contents.isDestroyed() || !attached || attached.isDestroyed()) return false;
      if (window && attached !== window) return false;
      const bounds = view.getBounds();
      return bounds.width > 0 && bounds.height > 0;
    },
    place(window: Electron.BrowserWindow, slot: Electron.Rectangle | null) {
      if (contents.isDestroyed() || window.isDestroyed()) return detach();
      const rect = slot
        ? embeddedBounds(window, slot)
        : { ...window.getContentBounds(), x: 0, y: 0 };
      if (!(rect.width > 0 && rect.height > 0)) return detach();
      if (attached !== window) {
        detach();
        attachAppView(window, view);
        attached = window;
      }
      view.setBounds(rect);
      const zoom = window.webContents.getZoomFactor();
      if (contents.getZoomFactor() !== zoom) contents.setZoomFactor(zoom);
    },
  };
}

function embeddedBounds(window: Electron.BrowserWindow, rect: Electron.Rectangle) {
  const { width, height } = window.getContentBounds();
  const zoom = window.webContents.getZoomFactor();
  const x = Math.max(0, Math.round(rect.x * zoom));
  const y = Math.max(0, Math.round(rect.y * zoom));
  return {
    x,
    y,
    width: Math.min(width, Math.round((rect.x + rect.width) * zoom)) - x,
    height: Math.min(height, Math.round((rect.y + rect.height) * zoom)) - y,
  };
}

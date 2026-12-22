// oxlint-disable effecttsgo/node-builtin-import -- Captures bounded verification screenshots into the local app workspace.
// oxlint-disable effecttsgo/global-timers -- Bounds disposable preview load and settle waits outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Electron from "electron";
import type { createLocalApps, LocalAppCapabilities } from "./LocalApps.ts";
import { createLocalAppView } from "./LocalTab.ts";

const MAX_DIAGNOSTIC_ITEMS = 20;
const MAX_DIAGNOSTIC_CHARS = 300;
const DEFAULT_WAIT_MS = 3_000;
const MIN_WAIT_MS = 500;
const MAX_WAIT_MS = 15_000;
const LOAD_TIMEOUT_MS = 20_000;

export interface LocalAppVerificationResult {
  readonly status: "ready" | "repairable" | "blocked";
  readonly message: string;
  readonly appId: string;
  readonly previewUrl?: string | undefined;
  readonly crossOriginIsolated?: boolean | undefined;
  readonly hasSharedArrayBuffer?: boolean | undefined;
  readonly blank?: boolean | undefined;
  readonly snapshotError?: string | undefined;
  readonly consoleErrors?: readonly string[] | undefined;
  readonly pageErrors?: readonly string[] | undefined;
  readonly failedRequests?: readonly string[] | undefined;
  readonly cspViolations?: readonly string[] | undefined;
  readonly screenshotPath?: string | undefined;
}

export interface LocalAppProbeInput {
  readonly url: string;
  readonly serve: (request: Request) => Promise<Response>;
  readonly capabilities?: LocalAppCapabilities | undefined;
  readonly waitMs: number;
  readonly screenshotPath: string | undefined;
}

export interface LocalAppProbeOutput {
  readonly crossOriginIsolated: boolean;
  readonly hasSharedArrayBuffer: boolean;
  readonly blank: boolean;
  readonly consoleErrors: readonly string[];
  readonly pageErrors: readonly string[];
  readonly failedRequests: readonly string[];
  readonly sameOriginFailedRequests: readonly string[];
  readonly cspViolations: readonly string[];
  readonly dialogs: readonly string[];
  readonly screenshotPath?: string | undefined;
  readonly fatalError?: string | undefined;
}

export type LocalAppProbe = (input: LocalAppProbeInput) => Promise<LocalAppProbeOutput>;

function clip(value: string, max = MAX_DIAGNOSTIC_CHARS): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > max ? `${normalized.slice(0, max - 3)}...` : normalized;
}

function pushBounded(target: string[], item: string) {
  const clean = clip(item);
  if (!clean || target.length >= MAX_DIAGNOSTIC_ITEMS || target.includes(clean)) return;
  target.push(clean);
}

function isExternalCspConsoleNoise(message: string, expectedOrigin: string): boolean {
  const lower = message.toLowerCase();
  const isCspOrFetchBlock =
    lower.includes("content security policy") ||
    lower.includes("refused to connect") ||
    lower.includes("fetch api cannot load");
  if (!isCspOrFetchBlock) return false;
  if (lower.includes(expectedOrigin.toLowerCase())) return false;
  return /https?:\/\//i.test(message);
}

function clampWaitMs(waitMs?: number): number {
  if (typeof waitMs !== "number" || !Number.isFinite(waitMs)) return DEFAULT_WAIT_MS;
  return Math.max(MIN_WAIT_MS, Math.min(MAX_WAIT_MS, Math.round(waitMs)));
}

function delay(ms: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

const diagnosticBootstrapScript = `(() => {
  if (window.__anVerifyInstalled) return;
  window.__anVerifyInstalled = true;
  window.__anVerify = { pageErrors: [], cspViolations: [], dialogs: [] };
  window.addEventListener("error", (event) => {
    const text = event.error?.message || event.message || "Uncaught error";
    if (window.__anVerify.pageErrors.length < 20) window.__anVerify.pageErrors.push(String(text));
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    const text = reason instanceof Error ? reason.message : String(reason ?? "Unhandled rejection");
    if (window.__anVerify.pageErrors.length < 20) window.__anVerify.pageErrors.push(text);
  });
  document.addEventListener("securitypolicyviolation", (event) => {
    if (window.__anVerify.cspViolations.length < 20) {
      window.__anVerify.cspViolations.push(event.effectiveDirective + ": " + (event.blockedURI || "inline"));
    }
  });
  window.alert = (msg) => {
    if (window.__anVerify.dialogs.length < 10) window.__anVerify.dialogs.push(String(msg ?? ""));
  };
})()`;

const diagnosticReadScript = `(() => {
  const body = document.body;
  const textLength = (body?.innerText ?? "").trim().length;
  const elements = body ? body.querySelectorAll("*").length : 0;
  let visibleMedia = 0;
  if (body) {
    for (const node of body.querySelectorAll("canvas, svg, img, video")) {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) visibleMedia++;
    }
  }
  const state = window.__anVerify || { pageErrors: [], cspViolations: [], dialogs: [] };
  return {
    crossOriginIsolated: window.crossOriginIsolated === true,
    hasSharedArrayBuffer: typeof SharedArrayBuffer !== "undefined",
    textLength,
    elements,
    visibleMedia,
    pageErrors: state.pageErrors || [],
    cspViolations: state.cspViolations || [],
    dialogs: state.dialogs || [],
  };
})()`;

async function serveWithoutModals(
  serve: (request: Request) => Promise<Response>,
  request: Request,
): Promise<Response> {
  const response = await serve(request);
  const csp = response.headers.get("Content-Security-Policy");
  if (!csp || !csp.includes("allow-modals")) return response;
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", csp.replace(/\s*allow-modals\b/g, ""));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function probeLocalAppInElectron(input: LocalAppProbeInput): Promise<LocalAppProbeOutput> {
  const parsed = new URL(input.url);
  const tab = createLocalAppView({
    url: input.url,
    serve: (request) => serveWithoutModals(input.serve, request),
    capabilities: input.capabilities,
  });
  const win = new Electron.BrowserWindow({
    show: false,
    opacity: 0,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    paintWhenInitiallyHidden: true,
    width: 1280,
    height: 800,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  const contents = tab.view.webContents;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  const sameOriginFailedRequests: string[] = [];
  const cspViolations: string[] = [];
  const dialogs: string[] = [];
  let fatalError: string | undefined;

  const isCriticalSameOriginFailure = (raw: string, statusCode?: number) => {
    const u = URL.parse(raw);
    if (!u || u.protocol !== parsed.protocol || u.host !== parsed.host) return false;
    if (u.pathname === "/favicon.ico") return false;
    if (statusCode === undefined || statusCode >= 500) return true;
    return /\.(?:m?js|cjs|wasm|css|html?|svg|png|jpe?g|webp|woff2?|ttf|otf)$/i.test(u.pathname);
  };

  contents.on("console-message", (...args: unknown[]) => {
    let isError = false;
    let message = "";
    const first = args[0] as { level?: unknown; message?: unknown } | undefined;
    if (first && typeof first.level === "string" && typeof first.message === "string") {
      isError = first.level === "error";
      message = first.message;
    } else if (typeof args[1] === "number" && typeof args[2] === "string") {
      isError = args[1] >= 3;
      message = args[2];
    }
    if (isError && message) pushBounded(consoleErrors, message);
  });

  contents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame && errorCode !== -3) {
      fatalError = `Main frame failed to load (${errorCode}): ${errorDescription || validatedURL}`;
    }
  });

  contents.on("render-process-gone", (_event, details) => {
    fatalError = `Preview renderer crashed (${details.reason}).`;
  });

  contents.on("dom-ready", () => {
    void contents.executeJavaScript(diagnosticBootstrapScript).catch(() => {});
  });

  contents.session.webRequest.onErrorOccurred(({ url, error }) => {
    if (error === "net::ERR_ABORTED") return;
    const entry = `${error}: ${url}`;
    pushBounded(failedRequests, entry);
    if (isCriticalSameOriginFailure(url)) pushBounded(sameOriginFailedRequests, entry);
  });

  contents.session.webRequest.onCompleted(({ url, statusCode }) => {
    if (statusCode < 400) return;
    const entry = `HTTP ${statusCode}: ${url}`;
    pushBounded(failedRequests, entry);
    if (isCriticalSameOriginFailure(url, statusCode)) pushBounded(sameOriginFailedRequests, entry);
  });

  try {
    await tab.ready;
    tab.place(win, { x: 0, y: 0, width: 1280, height: 800 });
    win.showInactive();

    await Promise.race([
      contents.loadURL(input.url),
      delay(LOAD_TIMEOUT_MS).then(() => {
        throw new Error(`Preview load timed out after ${LOAD_TIMEOUT_MS / 1000}s.`);
      }),
    ]);

    await contents.executeJavaScript(diagnosticBootstrapScript).catch(() => {});
    await delay(input.waitMs);

    if (fatalError) {
      return {
        crossOriginIsolated: false,
        hasSharedArrayBuffer: false,
        blank: true,
        consoleErrors,
        pageErrors,
        failedRequests,
        sameOriginFailedRequests,
        cspViolations,
        dialogs,
        fatalError,
      };
    }

    const dom = (await contents.executeJavaScript(diagnosticReadScript).catch(() => null)) as {
      crossOriginIsolated?: boolean;
      hasSharedArrayBuffer?: boolean;
      textLength?: number;
      elements?: number;
      visibleMedia?: number;
      pageErrors?: string[];
      cspViolations?: string[];
      dialogs?: string[];
    } | null;

    for (const item of dom?.pageErrors ?? []) pushBounded(pageErrors, item);
    for (const item of dom?.cspViolations ?? []) pushBounded(cspViolations, item);
    for (const item of dom?.dialogs ?? []) pushBounded(dialogs, item);

    let screenshotPath: string | undefined;
    if (input.screenshotPath) {
      try {
        const image = await Promise.race([
          contents.capturePage(),
          delay(5_000).then(() => undefined),
        ]);
        const png = image && !image.isEmpty() ? image.toPNG() : undefined;
        if (png && png.byteLength > 0) {
          await NodeFSP.writeFile(input.screenshotPath, png);
          screenshotPath = input.screenshotPath;
        }
      } catch {}
    }

    const blank =
      !dom ||
      (dom.elements ?? 0) === 0 ||
      ((dom.textLength ?? 0) === 0 && (dom.visibleMedia ?? 0) === 0);

    return {
      crossOriginIsolated: dom?.crossOriginIsolated === true,
      hasSharedArrayBuffer: dom?.hasSharedArrayBuffer === true,
      blank,
      consoleErrors,
      pageErrors,
      failedRequests,
      sameOriginFailedRequests,
      cspViolations,
      dialogs,
      screenshotPath,
    };
  } catch (error) {
    return {
      crossOriginIsolated: false,
      hasSharedArrayBuffer: false,
      blank: true,
      consoleErrors,
      pageErrors,
      failedRequests,
      sameOriginFailedRequests,
      cspViolations,
      dialogs,
      fatalError: error instanceof Error ? error.message : String(error),
    };
  } finally {
    tab.detach();
    if (!contents.isDestroyed()) contents.close();
    if (!win.isDestroyed()) win.destroy();
  }
}

export function classifyLocalAppVerification(
  appId: string,
  previewUrl: string,
  capabilities: LocalAppCapabilities | undefined,
  probe: LocalAppProbeOutput,
): LocalAppVerificationResult {
  const parsed = URL.parse(previewUrl);
  const expectedOrigin = parsed ? `${parsed.protocol}//${parsed.host}` : previewUrl;
  const dialogErrors = probe.dialogs.map((d) => `alert(): ${d}`);
  const allConsoleErrors = [...probe.consoleErrors, ...dialogErrors].slice(0, MAX_DIAGNOSTIC_ITEMS);
  const actionableConsoleErrors = allConsoleErrors.filter(
    (entry) => !isExternalCspConsoleNoise(entry, expectedOrigin),
  );
  const coiMissingWhenRequested =
    capabilities?.crossOriginIsolated === true && !probe.crossOriginIsolated;

  const base = {
    appId,
    crossOriginIsolated: probe.crossOriginIsolated,
    hasSharedArrayBuffer: probe.hasSharedArrayBuffer,
    blank: probe.blank,
    consoleErrors: allConsoleErrors,
    pageErrors: probe.pageErrors,
    failedRequests: probe.failedRequests,
    cspViolations: probe.cspViolations,
    ...(probe.screenshotPath ? { screenshotPath: probe.screenshotPath } : {}),
  };

  if (probe.fatalError) {
    return {
      ...base,
      status: "blocked",
      message: `Preview failed to boot: ${probe.fatalError}`,
    };
  }

  const repairReasons: string[] = [];
  if (coiMissingWhenRequested) {
    repairReasons.push(
      "crossOriginIsolated is false despite app.json capabilities.crossOriginIsolated: true",
    );
  }
  if (probe.blank) {
    repairReasons.push("preview rendered blank");
  }
  if (probe.dialogs.length > 0) {
    repairReasons.push(`app raised alert(): ${probe.dialogs[0]}`);
  }
  if (probe.pageErrors.length > 0) {
    repairReasons.push(`${probe.pageErrors.length} uncaught page error(s)`);
  }
  if (probe.sameOriginFailedRequests.length > 0) {
    repairReasons.push(
      `${probe.sameOriginFailedRequests.length} failed same-origin asset request(s)`,
    );
  }
  if (actionableConsoleErrors.length > 0) {
    repairReasons.push(`${actionableConsoleErrors.length} runtime console error(s)`);
  }

  if (repairReasons.length > 0) {
    return {
      ...base,
      status: "repairable",
      message: `Preview needs fixes: ${repairReasons.join("; ")}.`,
    };
  }

  const externalNote =
    probe.cspViolations.length > 0
      ? ` Note: ${probe.cspViolations.length} external origin request(s) were blocked by CSP; add required asset origins to app.json capabilities.connect if needed.`
      : "";
  return {
    ...base,
    previewUrl,
    status: "ready",
    message: `Preview verified and staged for the user to inspect and Keep.${externalNote}`,
  };
}

export async function verifyLocalApp(options: {
  readonly apps: ReturnType<typeof createLocalApps>;
  readonly id: string;
  readonly waitMs?: number | undefined;
  readonly probe?: LocalAppProbe | undefined;
  readonly background?: boolean | undefined;
}): Promise<LocalAppVerificationResult> {
  const { apps, id } = options;
  const workspace = await apps.workspace(id);
  let previewUrl: string;
  try {
    previewUrl = await apps.preview(id, { preservePreview: options.background === true });
  } catch (error) {
    const snapshotError = error instanceof Error ? error.message : String(error);
    return {
      status: "repairable",
      appId: id,
      snapshotError,
      message: `Snapshot failed before preview could launch: ${snapshotError}`,
    };
  }
  const capabilities = await apps.capabilities(id, previewUrl);
  const screenshotPath = options.background
    ? undefined
    : NodePath.join(workspace, ".verify-preview.png");
  const probe = await (options.probe ?? probeLocalAppInElectron)({
    url: previewUrl,
    serve: (request) => apps.serve(request),
    capabilities: options.background
      ? { crossOriginIsolated: capabilities?.crossOriginIsolated }
      : capabilities,
    waitMs: clampWaitMs(options.waitMs),
    screenshotPath,
  });
  return classifyLocalAppVerification(id, previewUrl, capabilities, probe);
}

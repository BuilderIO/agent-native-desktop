// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- This imperative Electron transport owns cancellable per-operation deadlines outside any Effect fiber.
import type { BrowserWindow, Session } from "electron";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_REQUEST_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_CONCURRENCY = 4;
const READ_CHUNK_BYTES = 64 * 1024;
const MULTIPART_FIELD_OVERHEAD = 512;
const INERT_HTML = "<!doctype html><title>Native HTTP transport</title>";
const INERT_CSP = "default-src 'none'";
// A POST is sent by fetch() from this inert document at the app origin: a browser-initiated
// navigation POST carries "Sec-Fetch-Site: none" and "Origin: null", and app origins refuse both.
const BOOTSTRAP_PATH = "/__agent-native-native-transport";
const BOOTSTRAP_CSP = "default-src 'none'; connect-src 'self'";

export type NativeCookieWindowOptions = Electron.BrowserWindowConstructorOptions & {
  show: false;
  webPreferences: NonNullable<Electron.BrowserWindowConstructorOptions["webPreferences"]> & {
    session: Session;
    javascript: false;
    sandbox: true;
    contextIsolation: true;
    nodeIntegration: false;
    webviewTag: false;
  };
};

export type CreateNativeCookieWindow = (options: NativeCookieWindowOptions) => BrowserWindow;

export interface NativeCookieFetchOptions {
  session: Session;
  origin: string;
  createWindow: CreateNativeCookieWindow;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxRequestBytes?: number;
  maxConcurrency?: number;
}

export interface NativeCookieFetch {
  fetch(url: string, init?: RequestInit): Promise<Response>;
  dispose(): void;
}

interface CapturedResponse {
  status: number;
  statusText: string;
  headers: Headers;
  body: Buffer;
}

interface QueueItem {
  url: URL;
  init?: RequestInit | undefined;
  started: boolean;
  aborted: boolean;
  settled: boolean;
  deadline: number;
  timer?: ReturnType<typeof setTimeout> | undefined;
  controller: AbortController;
  destroy?: (() => void) | undefined;
  finish?: ((error?: Error, response?: Response) => void) | undefined;
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
]);
const FORBIDDEN = new Set(["cookie", "cookie2", "host", "origin", "referer"]);

const isForbiddenHeader = (name: string): boolean => {
  const lower = name.toLowerCase();
  return FORBIDDEN.has(lower) || HOP_BY_HOP.has(lower) || lower.startsWith("sec-");
};

interface SafeError extends Error {
  nativeSafe: true;
}

const nativeError = (message: string): SafeError =>
  Object.assign(new Error(message), { nativeSafe: true as const });

const safeError = (error: unknown): Error =>
  error instanceof Error && (error as { nativeSafe?: boolean }).nativeSafe
    ? error
    : nativeError("Native HTTP request failed");

const abortError = (): Error => {
  const error = nativeError("The native HTTP operation was aborted.");
  error.name = "AbortError";
  return error;
};

// Release the operation even when an Electron command never acknowledges cancellation.
const awaitLive = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    if (signal.aborted) {
      // The command may already have been issued to a destroyed target.
      // Consume its rejection even though cancellation wins immediately.
      void work.catch(() => undefined);
      reject(abortError());
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) reject(abortError());
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });

// Electron parses `extraHeaders` as newline-delimited lines, so a value containing
// CR/LF would inject an extra header and defeat the credential blocklist. `Headers`
// is the platform validator for both names and values; derive entries from it.
const validateHeaders = (raw: HeadersInit | undefined): Array<[string, string]> => {
  if (!raw) return [];
  const headers = new Headers();
  try {
    if (typeof Headers !== "undefined" && raw instanceof Headers) {
      for (const [name, value] of raw) headers.append(name, value);
    } else if (Array.isArray(raw)) {
      for (const [name, value] of raw) headers.append(String(name), String(value));
    } else {
      for (const [name, value] of Object.entries(raw))
        if (value !== undefined) headers.append(name, String(value));
    }
  } catch {
    throw nativeError("Invalid native HTTP header");
  }
  return [...headers.entries()];
};

const serializeHeaders = (entries: readonly (readonly [string, string])[]): string =>
  entries.map(([name, value]) => `${name}: ${value}`).join("\n");

interface SerializedBody {
  body: Buffer;
  contentType?: string;
}

const serializePostBody = async (
  body: BodyInit | null | undefined,
  maxRequestBytes: number,
  signal: AbortSignal,
): Promise<SerializedBody> => {
  const bound = (size: number) => {
    if (size > maxRequestBytes) throw nativeError("Native HTTP request exceeded its bound");
  };
  if (body === null || body === undefined) return { body: Buffer.from(new Uint8Array()) };
  if (typeof body === "string") {
    bound(Buffer.byteLength(body, "utf8"));
    return { body: Buffer.from(body) };
  }
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
    const text = body.toString();
    bound(Buffer.byteLength(text, "utf8"));
    return {
      body: Buffer.from(text),
      contentType: "application/x-www-form-urlencoded;charset=UTF-8",
    };
  }
  if (typeof Blob !== "undefined" && body instanceof Blob) {
    bound(body.size);
    const buffer = Buffer.from(await awaitLive(body.arrayBuffer(), signal));
    bound(buffer.length);
    return { body: buffer, ...(body.type ? { contentType: body.type } : {}) };
  }
  if (body instanceof ArrayBuffer) {
    bound(body.byteLength);
    return { body: Buffer.from(new Uint8Array(body)) };
  }
  if (ArrayBuffer.isView(body)) {
    bound(body.byteLength);
    return { body: Buffer.from(new Uint8Array(body.buffer, body.byteOffset, body.byteLength)) };
  }
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    let estimate = 0;
    for (const [name, value] of body) {
      if (signal.aborted) throw abortError();
      // Bound all encoded header metadata before Request constructs multipart headers.
      const filename = typeof value !== "string" && "name" in value ? String(value.name) : "blob";
      estimate +=
        Buffer.byteLength(name, "utf8") * 3 +
        (typeof value === "string"
          ? Buffer.byteLength(value, "utf8")
          : value.size +
            Buffer.byteLength(filename, "utf8") * 3 +
            Buffer.byteLength(value.type, "utf8")) +
        MULTIPART_FIELD_OVERHEAD;
      bound(estimate);
    }
    const request = new Request("https://native.invalid/", { method: "POST", body });
    const stream = request.body;
    if (!stream) throw nativeError("Unsupported native HTTP request body");
    const contentType = request.headers.get("content-type");
    const reader = stream.getReader();
    const cancelReader = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal.addEventListener("abort", cancelReader, { once: true });
    if (signal.aborted) cancelReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await awaitLive(reader.read(), signal);
        if (done) break;
        total += value.byteLength;
        if (total > maxRequestBytes) {
          await reader.cancel().catch(() => undefined);
          throw nativeError("Native HTTP request exceeded its bound");
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      signal.removeEventListener("abort", cancelReader);
      reader.releaseLock();
    }
    return { body: Buffer.concat(chunks), ...(contentType ? { contentType } : {}) };
  }
  if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream)
    throw nativeError("Unbounded native HTTP request body is unsupported");
  throw nativeError("Unsupported native HTTP request body");
};

type PreparedRequest =
  | { method: "GET"; extraHeaders: string }
  | { method: "POST"; headers: Array<[string, string]>; body: Buffer };

const prepareRequest = async (
  init: RequestInit | undefined,
  maxRequestBytes: number,
  signal: AbortSignal,
): Promise<PreparedRequest> => {
  const method = String(init?.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "POST") throw nativeError("Unsupported native HTTP method");
  if (init?.credentials === "omit") throw nativeError("Native HTTP credentials cannot be omitted");
  const entries = validateHeaders(init?.headers);
  for (const [name] of entries)
    if (isForbiddenHeader(name)) throw nativeError("Forbidden native HTTP header");
  if (method === "GET") {
    if (init?.body !== null && init?.body !== undefined)
      throw nativeError("Native HTTP GET requests cannot carry a body");
    return { method, extraHeaders: serializeHeaders(entries) };
  }
  const serialized = await serializePostBody(init?.body ?? null, maxRequestBytes, signal);
  if (serialized.contentType && !entries.some(([name]) => name.toLowerCase() === "content-type"))
    entries.push(["Content-Type", serialized.contentType]);
  return { method, headers: entries, body: serialized.body };
};

const toResponse = (captured: CapturedResponse): Response =>
  captured.status === 204 || captured.status === 205 || captured.status === 304
    ? new Response(null, {
        status: captured.status,
        statusText: captured.statusText,
        headers: captured.headers,
      })
    : new Response(new Uint8Array(captured.body), {
        status: captured.status,
        statusText: captured.statusText,
        headers: captured.headers,
      });

export function createNativeCookieFetch(options: NativeCookieFetchOptions): NativeCookieFetch {
  const { session, origin, createWindow } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const maxRequestBytes = options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  const maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY));
  const base = new URL(origin);
  const queue: QueueItem[] = [];
  const active = new Set<QueueItem>();
  let disposed = false;

  const dead = (item: QueueItem): boolean => item.aborted || item.settled || disposed;

  // Entire-operation cancellation: one terminal path shared by abort, timeout,
  // dispose and normal completion. It destroys the own window and aborts the
  // controller that fences every async completion in the operation.
  const terminate = (item: QueueItem, error: Error) => {
    if (item.settled) return;
    item.aborted = true;
    item.controller.abort();
    try {
      item.destroy?.();
    } catch {
      // The own target is already gone.
    }
    const index = queue.indexOf(item);
    if (index >= 0) queue.splice(index, 1);
    item.finish?.(error);
  };

  const pump = () => {
    if (disposed) return;
    while (active.size < maxConcurrency && queue.length > 0) {
      const item = queue[0]!;
      if (item.settled) {
        queue.shift();
        continue;
      }
      if (Date.now() > item.deadline) {
        queue.shift();
        terminate(item, nativeError("Native HTTP request timed out"));
        continue;
      }
      queue.shift();
      item.started = true;
      active.add(item);
      void runOperation(item)
        .then((response) => item.finish?.(undefined, response))
        .catch((error) => item.finish?.(safeError(error)))
        .finally(() => {
          active.delete(item);
          pump();
        });
    }
  };

  const runOperation = async (item: QueueItem): Promise<Response> => {
    const signal = item.controller.signal;
    const step = <T>(work: Promise<T>) => awaitLive(work, signal);
    const prepared = await step(prepareRequest(item.init, maxRequestBytes, signal));
    if (dead(item)) throw abortError();
    const target = item.url.href;
    const bootstrap = new URL(BOOTSTRAP_PATH, base).href;
    let win: BrowserWindow | undefined;
    let detach = () => {};
    const cleanup: Array<() => void> = [];
    const destroy = () => {
      try {
        if (win && !win.isDestroyed()) win.destroy();
      } catch {
        // The own target is already gone.
      }
    };
    item.destroy = destroy;
    try {
      win = createWindow({
        show: false,
        webPreferences: {
          session,
          javascript: false,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webviewTag: false,
        },
      });
      if (dead(item)) throw abortError();
      await step(win.loadURL("about:blank"));
      if (dead(item)) throw abortError();
      const contents = win.webContents;
      const debuggerInstance = contents.debugger;
      debuggerInstance.attach("1.3");
      detach = () => {
        try {
          if (debuggerInstance.isAttached()) debuggerInstance.detach();
        } catch {
          // The own target is already gone.
        }
      };
      await step(debuggerInstance.sendCommand("Network.enable"));
      if (dead(item)) throw abortError();
      await step(debuggerInstance.sendCommand("Network.setCacheDisabled", { cacheDisabled: true }));
      if (dead(item)) throw abortError();
      await step(debuggerInstance.sendCommand("Network.setBypassServiceWorker", { bypass: true }));
      if (dead(item)) throw abortError();
      const tree = await step(debuggerInstance.sendCommand("Page.getFrameTree"));
      if (dead(item)) throw abortError();
      const rootFrameId = String(tree?.frameTree?.frame?.id ?? "");
      if (!rootFrameId) throw nativeError("Native HTTP transport could not resolve its frame");
      await step(
        debuggerInstance.sendCommand("Fetch.enable", {
          patterns: [
            { urlPattern: "*", requestStage: "Request" },
            { urlPattern: "*", requestStage: "Response" },
          ],
        }),
      );
      if (dead(item)) throw abortError();

      const captured = await new Promise<CapturedResponse>((resolve, reject) => {
        let settled = false;
        const settle = (fn: () => void) => {
          if (settled) return;
          settled = true;
          fn();
        };
        const onTerminate = () => settle(() => reject(abortError()));
        item.controller.signal.addEventListener("abort", onTerminate, { once: true });
        cleanup.push(() => item.controller.signal.removeEventListener("abort", onTerminate));

        let bootstrapped = false;
        let networkId: string | undefined;
        let requestId: string | undefined;
        let sawRequest = false;
        let sawResponse = false;
        const failPaused = (id: string) => {
          void debuggerInstance
            .sendCommand("Fetch.failRequest", { requestId: id, errorReason: "BlockedByClient" })
            .catch(() => undefined);
        };
        const handlePaused = async (params: {
          requestId: string;
          frameId?: string;
          networkId?: string;
          resourceType?: string;
          request?: { url?: string; method?: string };
          responseStatusCode?: number;
          responseStatusText?: string;
          responseHeaders?: Array<{ name: string; value: string }>;
        }) => {
          try {
            if (settled || dead(item)) {
              failPaused(params.requestId);
              return;
            }
            if (
              prepared.method === "POST" &&
              !bootstrapped &&
              params.responseStatusCode === undefined &&
              params.frameId === rootFrameId &&
              params.resourceType === "Document" &&
              params.request?.url === bootstrap
            ) {
              bootstrapped = true;
              await step(
                debuggerInstance.sendCommand("Fetch.fulfillRequest", {
                  requestId: params.requestId,
                  responseCode: 200,
                  responseHeaders: [
                    { name: "Content-Type", value: "text/html" },
                    { name: "Content-Security-Policy", value: BOOTSTRAP_CSP },
                  ],
                  body: Buffer.from(INERT_HTML).toString("base64"),
                }),
              );
              return;
            }
            const isTargetFrame =
              params.frameId === rootFrameId &&
              (prepared.method === "POST"
                ? bootstrapped && (params.resourceType === "Fetch" || params.resourceType === "XHR")
                : params.resourceType === "Document");
            const sameUrl = params.request?.url === target;
            const sameMethod =
              String(params.request?.method ?? "").toUpperCase() === prepared.method;
            if (!isTargetFrame || !sameUrl || !sameMethod) {
              failPaused(params.requestId);
              return;
            }
            const isResponse = params.responseStatusCode !== undefined;
            if (!isResponse) {
              if (sawRequest) {
                failPaused(params.requestId);
                return;
              }
              if (typeof params.networkId !== "string" || params.networkId.length === 0) {
                failPaused(params.requestId);
                return;
              }
              sawRequest = true;
              requestId = params.requestId;
              networkId = params.networkId;
              if (dead(item)) {
                failPaused(params.requestId);
                return;
              }
              await step(
                debuggerInstance.sendCommand("Fetch.continueRequest", {
                  requestId: params.requestId,
                  ...(prepared.method === "POST"
                    ? { postData: prepared.body.toString("base64") }
                    : {}),
                }),
              );
              return;
            }
            if (!sawRequest || sawResponse) {
              failPaused(params.requestId);
              return;
            }
            if (params.requestId !== requestId) {
              failPaused(params.requestId);
              return;
            }
            if (
              typeof params.networkId !== "string" ||
              params.networkId.length === 0 ||
              params.networkId !== networkId
            ) {
              failPaused(params.requestId);
              return;
            }
            sawResponse = true;
            const status = Number(params.responseStatusCode);
            if (status >= 300 && status < 400) {
              failPaused(params.requestId);
              settle(() => reject(nativeError("Native HTTP redirect is not permitted")));
              return;
            }
            if (dead(item)) {
              failPaused(params.requestId);
              return;
            }
            const stream = (await step(
              debuggerInstance.sendCommand("Fetch.takeResponseBodyAsStream", {
                requestId: params.requestId,
              }),
            )) as { stream: string };
            if (dead(item)) {
              failPaused(params.requestId);
              return;
            }
            const chunks: Buffer[] = [];
            let total = 0;
            try {
              for (;;) {
                if (dead(item)) throw abortError();
                const read = (await step(
                  debuggerInstance.sendCommand("IO.read", {
                    handle: stream.stream,
                    size: READ_CHUNK_BYTES,
                  }),
                )) as { data: string; base64Encoded?: boolean; eof?: boolean };
                if (dead(item)) throw abortError();
                const bytes = Buffer.from(read.data, read.base64Encoded ? "base64" : "utf8");
                if (bytes.length === 0 && !read.eof)
                  throw nativeError("Native HTTP response stream stalled");
                total += bytes.length;
                if (total > maxResponseBytes)
                  throw nativeError("Native HTTP response exceeded its bound");
                chunks.push(bytes);
                if (read.eof) break;
              }
            } finally {
              await step(debuggerInstance.sendCommand("IO.close", { handle: stream.stream })).catch(
                () => undefined,
              );
            }
            if (dead(item)) {
              failPaused(params.requestId);
              return;
            }
            await step(
              debuggerInstance.sendCommand("Fetch.fulfillRequest", {
                requestId: params.requestId,
                responseCode: 200,
                responseHeaders: [
                  { name: "Content-Type", value: "text/html" },
                  { name: "Content-Security-Policy", value: INERT_CSP },
                ],
                body: Buffer.from(INERT_HTML).toString("base64"),
              }),
            );
            if (dead(item)) throw abortError();
            const headers = new Headers();
            for (const header of params.responseHeaders ?? []) {
              const lower = header.name.toLowerCase();
              if (
                lower === "set-cookie" ||
                lower === "set-cookie2" ||
                lower === "cookie2" ||
                lower === "content-encoding" ||
                lower === "content-length"
              )
                continue;
              try {
                headers.append(header.name, header.value);
              } catch {
                // Ignore headers the platform refuses to model.
              }
            }
            settle(() =>
              resolve({
                status,
                statusText: params.responseStatusText ?? "",
                headers,
                body: Buffer.concat(chunks),
              }),
            );
          } catch (error) {
            settle(() => reject(safeError(error)));
          }
        };
        const onMessage = (_event: Electron.Event, method: string, params: unknown) => {
          if (method !== "Fetch.requestPaused") return;
          void handlePaused(params as Parameters<typeof handlePaused>[0]);
        };
        debuggerInstance.on("message", onMessage);
        cleanup.push(() => debuggerInstance.removeListener("message", onMessage));

        const onWillNavigate = (event: Electron.Event, url: string) => {
          if (url !== target) event.preventDefault();
        };
        const onWillRedirect = (event: Electron.Event) => {
          event.preventDefault();
          settle(() => reject(nativeError("Native HTTP redirect is not permitted")));
        };
        contents.on("will-navigate", onWillNavigate);
        contents.on("will-redirect", onWillRedirect);
        cleanup.push(() => contents.removeListener("will-navigate", onWillNavigate));
        cleanup.push(() => contents.removeListener("will-redirect", onWillRedirect));
        contents.setWindowOpenHandler(() => ({ action: "deny" }));

        const failed = () =>
          settle(() =>
            reject(dead(item) ? abortError() : nativeError("Native HTTP request failed")),
          );
        if (prepared.method === "GET") {
          void win!
            .loadURL(target, prepared.extraHeaders ? { extraHeaders: prepared.extraHeaders } : {})
            .catch(failed);
        } else {
          const init = {
            method: "POST",
            credentials: "include",
            cache: "no-store",
            redirect: "manual",
            headers: prepared.headers,
          };
          void win!
            .loadURL(bootstrap)
            .then(() => {
              if (dead(item)) throw abortError();
              return debuggerInstance.sendCommand("Runtime.evaluate", {
                expression: `void fetch(${JSON.stringify(target)}, ${JSON.stringify(init)})`,
              });
            })
            .catch(failed);
        }
      });
      return toResponse(captured);
    } catch (error) {
      throw dead(item) ? abortError() : safeError(error);
    } finally {
      item.destroy = undefined;
      for (const fn of cleanup) {
        try {
          fn();
        } catch {
          // Best-effort cleanup.
        }
      }
      detach();
      destroy();
    }
  };

  const fetchWith = (url: string, init?: RequestInit): Promise<Response> => {
    if (disposed) return Promise.reject(nativeError("Native HTTP transport is closed"));
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return Promise.reject(nativeError("Invalid native HTTP URL"));
    }
    if (parsed.origin !== base.origin)
      return Promise.reject(nativeError("Native HTTP request crossed its origin"));
    if (parsed.username || parsed.password)
      return Promise.reject(nativeError("Invalid native HTTP URL"));
    if (parsed.hash) return Promise.reject(nativeError("Native HTTP fragments are unsupported"));
    const signal = init?.signal ?? undefined;
    if (signal?.aborted) return Promise.reject(abortError());
    const deadline = Date.now() + timeoutMs;
    return new Promise<Response>((resolve, reject) => {
      const item: QueueItem = {
        url: parsed,
        init,
        started: false,
        aborted: false,
        settled: false,
        deadline,
        controller: new AbortController(),
      };
      const finish = (error?: Error, response?: Response) => {
        if (item.settled) return;
        item.settled = true;
        if (item.timer !== undefined) clearTimeout(item.timer);
        signal?.removeEventListener("abort", onAbort);
        if (error) reject(error);
        else resolve(response!);
      };
      item.finish = finish;
      const onAbort = () => terminate(item, abortError());
      item.timer = setTimeout(
        () => terminate(item, nativeError("Native HTTP request timed out")),
        timeoutMs,
      );
      signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(item);
      pump();
    });
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const item of queue.splice(0))
      terminate(item, nativeError("Native HTTP transport is closed"));
    for (const item of active) terminate(item, nativeError("Native HTTP transport is closed"));
  };

  return { fetch: fetchWith, dispose };
}

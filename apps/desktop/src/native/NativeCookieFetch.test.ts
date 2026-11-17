// @effect-diagnostics nodeBuiltinImport:off - Exercises the shipped native HTTP broker protocol.
import * as NodeEvents from "node:events";
import { expect, it, vi } from "vite-plus/test";
import { createNativeCookieFetch } from "./NativeCookieFetch.ts";
import type { BrowserWindow, Session } from "electron";

type Paused = Record<string, unknown>;

interface TargetConfig {
  rootFrameId?: string;
  status?: number;
  statusText?: string;
  responseHeaders?: Array<{ name: string; value: string }>;
  responseNetworkId?: string;
  body?: string;
  extraRequests?: Paused[];
  onContinue?: (emit: (payload: Paused) => void) => void;
  onDestroy?: () => void;
  read?: () => Promise<{ data: string; base64Encoded?: boolean; eof?: boolean }>;
}

const documentRequest = (
  requestId: string,
  networkId: string,
  url: string,
  method: string,
  frameId = "root",
  resourceType = "Document",
): Paused => ({ requestId, networkId, frameId, resourceType, request: { url, method } });

function createTarget(config: TargetConfig = {}) {
  const listeners = new Set<(event: unknown, method: string, params: Paused) => void>();
  const commands: Array<{ method: string; params: Record<string, unknown> }> = [];
  const failCalls: Array<Record<string, unknown>> = [];
  const fulfillCalls: Array<Record<string, unknown>> = [];
  const fetches: Array<{ url: string; init: { headers: Array<[string, string]> } }> = [];
  const events = new NodeEvents.EventEmitter();
  let attached = false;
  let continueHandler: (() => void) | undefined;
  const emit = (params: Paused) => {
    for (const listener of listeners) listener({}, "Fetch.requestPaused", params);
  };
  const request = (url: string, method: string, resourceType: string) => {
    const paused = documentRequest("req-1", "net-1", url, method, "root", resourceType);
    continueHandler = () =>
      emit({
        ...paused,
        networkId: config.responseNetworkId ?? "net-1",
        responseStatusCode: config.status ?? 200,
        responseStatusText: config.statusText ?? "OK",
        responseHeaders: config.responseHeaders ?? [],
      });
    emit(paused);
  };
  const debuggerInstance = {
    attach: vi.fn(() => {
      attached = true;
    }),
    isAttached: () => attached,
    detach: vi.fn(() => {
      attached = false;
    }),
    on: (_event: unknown, listener: (event: unknown, method: string, params: Paused) => void) => {
      listeners.add(listener);
    },
    removeListener: (
      _event: unknown,
      listener: (event: unknown, method: string, params: Paused) => void,
    ) => {
      listeners.delete(listener);
    },
    sendCommand: vi.fn(async (method: string, params: Record<string, unknown>) => {
      commands.push({ method, params });
      if (method === "Page.getFrameTree")
        return { frameTree: { frame: { id: config.rootFrameId ?? "root" } } };
      if (method === "Fetch.takeResponseBodyAsStream") return { stream: "io-1" };
      if (method === "IO.read")
        return config.read
          ? await config.read()
          : {
              data: Buffer.from(config.body ?? "").toString("base64"),
              base64Encoded: true,
              eof: true,
            };
      if (method === "Fetch.failRequest") {
        failCalls.push(params);
        return {};
      }
      if (method === "Fetch.fulfillRequest") {
        fulfillCalls.push(params);
        return {};
      }
      if (method === "Fetch.continueRequest") {
        config.onContinue?.(emit);
        continueHandler?.();
        return {};
      }
      if (method === "Runtime.evaluate") {
        const [, url, init] = /^void fetch\((".*?"), (\{.*\})\)$/s.exec(String(params.expression))!;
        fetches.push({ url: JSON.parse(url!), init: JSON.parse(init!) });
        request(JSON.parse(url!), "POST", "Fetch");
        return {};
      }
      return {};
    }),
  };
  const contents = {
    debugger: debuggerInstance,
    on: events.on.bind(events),
    removeListener: events.removeListener.bind(events),
    emit: events.emit.bind(events),
    setWindowOpenHandler: vi.fn(),
  };
  const win = {
    webContents: contents,
    destroy: vi.fn(() => config.onDestroy?.()),
    isDestroyed: () => false,
    loadURL: vi.fn(async (url: string) => {
      if (url === "about:blank") return;
      for (const extra of config.extraRequests ?? []) emit(extra);
      if (url.endsWith("/__agent-native-native-transport"))
        emit(documentRequest("boot-1", "boot-net", url, "GET"));
      else request(url, "GET", "Document");
    }),
  };
  return {
    win: win as unknown as BrowserWindow,
    createWindow: vi.fn(() => win as unknown as BrowserWindow),
    debuggerInstance,
    contents,
    commands,
    failCalls,
    fulfillCalls,
    fetches,
    emit,
  };
}

const SESSION = {} as Session;
const ORIGIN = "https://beta.voice-2.agent-native.com";
const URL = `${ORIGIN}/_agent-native/auth/session`;

const brokerFor = (
  target: ReturnType<typeof createTarget>,
  overrides: Record<string, unknown> = {},
) =>
  createNativeCookieFetch({
    session: SESSION,
    origin: ORIGIN,
    createWindow: target.createWindow,
    maxConcurrency: 1,
    ...overrides,
  });

it("captures a GET through the hidden javascript-disabled own target and returns original headers", async () => {
  const target = createTarget({
    responseHeaders: [
      { name: "Content-Type", value: "application/json" },
      { name: "Set-Cookie", value: "qa=secret" },
      { name: "Content-Encoding", value: "gzip" },
      { name: "Content-Length", value: "14" },
    ],
    body: '{"userId":"qa"}',
  });
  const broker = brokerFor(target);
  const response = await broker.fetch(URL, { credentials: "include", redirect: "error" });
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('{"userId":"qa"}');
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("content-encoding")).toBeNull();
  expect(response.headers.get("content-length")).toBeNull();
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(target.createWindow).toHaveBeenCalledWith(
    expect.objectContaining({
      show: false,
      webPreferences: expect.objectContaining({
        session: SESSION,
        javascript: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
      }),
    }),
  );
  expect(target.win.loadURL).toHaveBeenNthCalledWith(1, "about:blank");
  const fulfilled = target.fulfillCalls[0]!;
  expect(Buffer.from(String(fulfilled.body), "base64").toString()).toContain("<!doctype html>");
  expect(fulfilled.responseCode).toBe(200);
  expect(fulfilled.responseHeaders).toEqual([
    { name: "Content-Type", value: "text/html" },
    { name: "Content-Security-Policy", value: "default-src 'none'" },
  ]);
  const patterns = target.commands.find((entry) => entry.method === "Fetch.enable")?.params
    .patterns as Array<Record<string, unknown>>;
  expect(patterns).toEqual([
    { urlPattern: "*", requestStage: "Request" },
    { urlPattern: "*", requestStage: "Response" },
  ]);
  expect(target.commands.some((entry) => entry.method === "Network.enable")).toBe(true);
  expect(target.commands.some((entry) => entry.method === "Network.setCacheDisabled")).toBe(true);
  expect(target.commands.some((entry) => entry.method === "Network.setBypassServiceWorker")).toBe(
    true,
  );
  const openHandler = target.contents.setWindowOpenHandler.mock.calls[0]?.[0] as () => {
    action: string;
  };
  expect(openHandler()).toEqual({ action: "deny" });
  broker.dispose();
});

it("rejects a redirect at the response stage without following it", async () => {
  const target = createTarget({ status: 302, statusText: "Found" });
  const broker = brokerFor(target);
  await expect(broker.fetch(URL)).rejects.toThrow(/redirect is not permitted/);
  expect(target.failCalls.length).toBeGreaterThan(0);
  expect(target.fulfillCalls).toHaveLength(0);
  broker.dispose();
});

it("denies subresources, wrong frames, wrong urls and wrong methods", async () => {
  const target = createTarget({ body: "" });
  target.debuggerInstance.sendCommand = (async (
    method: string,
    params: Record<string, unknown>,
  ) => {
    target.commands.push({ method, params });
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "root" } } };
    if (method === "Fetch.takeResponseBodyAsStream") return { stream: "io-1" };
    if (method === "IO.read") return { data: "", base64Encoded: true, eof: true };
    if (method === "Fetch.failRequest") {
      target.failCalls.push(params);
      return {};
    }
    if (method === "Fetch.fulfillRequest") {
      target.fulfillCalls.push(params);
      return {};
    }
    if (method === "Fetch.continueRequest") {
      target.emit({
        ...documentRequest("req-1", "net-1", URL, "GET"),
        responseStatusCode: 200,
        responseStatusText: "OK",
        responseHeaders: [],
      });
      return {};
    }
    return {};
  }) as never;
  target.win.loadURL = vi.fn(async (url: string) => {
    if (url === "about:blank") return;
    target.emit(documentRequest("sub", "net-sub", `${ORIGIN}/script.js`, "GET", "root", "XHR"));
    target.emit(documentRequest("frame", "net-frame", URL, "GET", "other"));
    target.emit(documentRequest("url", "net-url", `${ORIGIN}/other`, "GET"));
    target.emit(documentRequest("method", "net-method", URL, "PUT"));
    target.emit(documentRequest("req-1", "net-1", URL, "GET"));
  });
  const broker = brokerFor(target);
  const response = await broker.fetch(URL);
  expect(response.status).toBe(200);
  const denied = target.failCalls.map((call) => call.requestId);
  expect(denied).toEqual(expect.arrayContaining(["sub", "frame", "url", "method"]));
  expect(denied).not.toContain("req-1");
  broker.dispose();
});

it("denies a response whose network id does not match the paused request", async () => {
  const target = createTarget({ body: "", responseNetworkId: "net-other" });
  const broker = brokerFor(target, { timeoutMs: 100 });
  await expect(broker.fetch(URL)).rejects.toThrow(/timed out/);
  expect(target.failCalls.length).toBeGreaterThan(0);
  broker.dispose();
});

it("rejects unbounded and oversized POST bodies before allocating the target", async () => {
  const target = createTarget();
  const broker = brokerFor(target, { maxRequestBytes: 4 });
  await expect(broker.fetch(URL, { method: "POST", body: new ReadableStream() })).rejects.toThrow(
    /Unbounded/,
  );
  await expect(broker.fetch(URL, { method: "POST", body: "too-large" })).rejects.toThrow(
    /exceeded its bound/,
  );
  expect(target.createWindow).not.toHaveBeenCalled();
  broker.dispose();
});

it("forbids credential headers and non-GET/POST methods", async () => {
  const broker = brokerFor(createTarget());
  await expect(broker.fetch(URL, { headers: { Cookie: "qa=secret" } })).rejects.toThrow(
    /Forbidden/,
  );
  await expect(broker.fetch(URL, { method: "DELETE" })).rejects.toThrow(/Unsupported/);
  await expect(broker.fetch(`${ORIGIN}/x#frag`)).rejects.toThrow(/fragments/);
  await expect(broker.fetch("https://evil.example/")).rejects.toThrow(/crossed its origin/);
  await expect(broker.fetch("https://user:pass@beta.voice-2.agent-native.com/")).rejects.toThrow(
    /Invalid/,
  );
  broker.dispose();
});

it("sends a single POST from a same-origin document with its content type and never replays it", async () => {
  const target = createTarget({
    body: "",
    onContinue: (emit) => emit(documentRequest("req-2", "net-2", URL, "POST", "root", "Fetch")),
  });
  const broker = brokerFor(target);
  const response = await broker.fetch(URL, {
    method: "POST",
    body: new URLSearchParams({ qa: "1" }),
  });
  expect(response.status).toBe(200);
  expect(target.fulfillCalls.map((call) => call.requestId)).toContain("boot-1");
  expect(target.fetches).toHaveLength(1);
  expect(target.fetches[0]!.url).toBe(URL);
  expect(target.fetches[0]!.init.headers).toContainEqual([
    "Content-Type",
    "application/x-www-form-urlencoded;charset=UTF-8",
  ]);
  const sent = target.commands.find(
    (entry) => entry.method === "Fetch.continueRequest" && entry.params.requestId === "req-1",
  );
  expect(Buffer.from(String(sent?.params.postData), "base64").toString()).toBe("qa=1");
  expect(target.failCalls.map((call) => call.requestId)).toContain("req-2");
  broker.dispose();
});

it("aborts before dispatch, while queued and during the response stream", async () => {
  const before = brokerFor(createTarget());
  const pre = new AbortController();
  pre.abort();
  await expect(before.fetch(URL, { signal: pre.signal })).rejects.toThrow(/aborted/);
  before.dispose();

  let markHeld!: () => void;
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  const target = createTarget({
    body: "",
    read: () => {
      markHeld();
      return new Promise(() => {});
    },
  });
  const broker = brokerFor(target);
  const first = broker.fetch(URL);
  const queued = new AbortController();
  const second = broker.fetch(`${ORIGIN}/other`, { signal: queued.signal });
  queued.abort();
  await expect(second).rejects.toThrow(/aborted/);
  await held;
  const third = new AbortController();
  third.abort();
  await expect(broker.fetch(`${ORIGIN}/late`, { signal: third.signal })).rejects.toThrow(/aborted/);
  broker.dispose();
  await expect(first).rejects.toThrow(/closed/);
  expect(target.win.destroy).toHaveBeenCalled();
});

it("disposes queued and active requests and rejects later calls", async () => {
  let markPending!: () => void;
  let markDestroyed!: () => void;
  const pendingReached = new Promise<void>((resolve) => (markPending = resolve));
  const destroyed = new Promise<void>((resolve) => (markDestroyed = resolve));
  const target = createTarget({
    body: "",
    read: () => {
      markPending();
      return new Promise(() => {});
    },
    onDestroy: () => markDestroyed(),
  });
  const broker = brokerFor(target);
  const pending = broker.fetch(URL);
  await pendingReached;
  broker.dispose();
  await expect(pending).rejects.toThrow(/closed/);
  await expect(broker.fetch(URL)).rejects.toThrow(/closed/);
  await destroyed;
  expect(target.win.destroy).toHaveBeenCalled();
});

const flushMicrotasks = async () => {
  for (let index = 0; index < 20; index++) await Promise.resolve();
};

it("validates headers and credentials before creating a window", async () => {
  const target = createTarget();
  const broker = brokerFor(target);
  await expect(
    broker.fetch(URL, { headers: { "X-Test": "ok\r\nCookie: qa=evil" } }),
  ).rejects.toThrow(/Invalid native HTTP header/);
  await expect(broker.fetch(URL, { headers: { "X-Test": "ok\nHost: evil" } })).rejects.toThrow(
    /Invalid native HTTP header/,
  );
  await expect(broker.fetch(URL, { credentials: "omit" })).rejects.toThrow(/credentials/);
  expect(target.createWindow).not.toHaveBeenCalled();
  broker.dispose();
});

it("denies request and response stages without a non-empty network id", async () => {
  const target = createTarget();
  target.win.loadURL = vi.fn(async (url: string) => {
    if (url === "about:blank") return;
    target.emit(documentRequest("req-1", undefined as unknown as string, url, "GET"));
  });
  const broker = brokerFor(target, { timeoutMs: 50 });
  await expect(broker.fetch(URL)).rejects.toThrow(/timed out/);
  expect(target.failCalls.map((call) => call.requestId)).toContain("req-1");
  expect(target.fulfillCalls).toHaveLength(0);
  broker.dispose();
});

it("bounds multipart metadata before allocating the serialized body", async () => {
  const target = createTarget();
  const broker = brokerFor(target, { maxRequestBytes: 64 });
  const form = new FormData();
  form.append("a", "x");
  await expect(broker.fetch(URL, { method: "POST", body: form })).rejects.toThrow(
    /exceeded its bound/,
  );
  expect(target.createWindow).not.toHaveBeenCalled();
  broker.dispose();
});

it("dispatches an empty POST with an empty body", async () => {
  const target = createTarget({ body: "" });
  const broker = brokerFor(target);
  const response = await broker.fetch(URL, { method: "POST" });
  expect(response.status).toBe(200);
  expect(target.fetches).toHaveLength(1);
  const sent = target.commands.find((entry) => entry.method === "Fetch.continueRequest");
  expect(sent?.params.postData).toBe("");
  broker.dispose();
});

it("does not dispatch when aborted during debugger initialization", async () => {
  const target = createTarget();
  let markEnable!: () => void;
  const enableCalled = new Promise<void>((resolve) => (markEnable = resolve));
  let releaseEnable!: () => void;
  const enableGate = new Promise<void>((resolve) => (releaseEnable = resolve));
  const original = target.debuggerInstance.sendCommand;
  target.debuggerInstance.sendCommand = (async (
    method: string,
    params: Record<string, unknown>,
  ) => {
    if (method === "Network.enable") {
      markEnable();
      await enableGate;
    }
    return original(method, params);
  }) as never;
  const broker = brokerFor(target);
  const controller = new AbortController();
  const pending = broker.fetch(URL, { signal: controller.signal });
  await enableCalled;
  controller.abort();
  await expect(pending).rejects.toThrow(/aborted/);
  releaseEnable();
  await flushMicrotasks();
  expect(
    vi.mocked(target.win.loadURL).mock.calls.filter((call: unknown[]) => call[0] === URL),
  ).toHaveLength(0);
  expect(target.win.destroy).toHaveBeenCalled();
  broker.dispose();
});

it("never fulfills after the caller aborts during the response stream", async () => {
  let releaseRead!: (value: { data: string; base64Encoded: boolean; eof: boolean }) => void;
  const readGate = new Promise<{ data: string; base64Encoded: boolean; eof: boolean }>(
    (resolve) => (releaseRead = resolve),
  );
  const target = createTarget({ body: "", read: () => readGate });
  const broker = brokerFor(target);
  const controller = new AbortController();
  const pending = broker.fetch(URL, { signal: controller.signal });
  await vi.waitFor(() => {
    expect(target.commands.some((entry) => entry.method === "IO.read")).toBe(true);
  });
  controller.abort();
  await expect(pending).rejects.toThrow(/aborted/);
  releaseRead({ data: "", base64Encoded: true, eof: true });
  await flushMicrotasks();
  expect(target.fulfillCalls).toHaveLength(0);
  broker.dispose();
});

it("runs bounded operations in parallel and disposes every active target", async () => {
  let releaseRead!: (value: { data: string; base64Encoded: boolean; eof: boolean }) => void;
  const readGate = new Promise<{ data: string; base64Encoded: boolean; eof: boolean }>(
    (resolve) => (releaseRead = resolve),
  );
  const slow = createTarget({ body: "", read: () => readGate });
  const fast = createTarget({ body: "fast" });
  const createWindow = vi.fn().mockReturnValueOnce(slow.win).mockReturnValueOnce(fast.win);
  const broker = createNativeCookieFetch({
    session: SESSION,
    origin: ORIGIN,
    createWindow,
    maxConcurrency: 4,
  });
  const slowPending = broker.fetch(URL, { method: "POST", body: "slow" });
  await vi.waitFor(() => {
    expect(slow.commands.some((entry) => entry.method === "IO.read")).toBe(true);
  });
  const fastResponse = await broker.fetch(`${ORIGIN}/fast`);
  expect(await fastResponse.text()).toBe("fast");
  expect(createWindow).toHaveBeenCalledTimes(2);
  broker.dispose();
  await expect(slowPending).rejects.toThrow(/closed/);
  releaseRead({ data: "", base64Encoded: true, eof: true });
  await flushMicrotasks();
  expect(slow.win.destroy).toHaveBeenCalled();
  expect(fast.win.destroy).toHaveBeenCalled();
});

it("caps concurrent windows and starts the next operation in FIFO order", async () => {
  const makeGated = () => {
    let releaseRead!: (value: { data: string; base64Encoded: boolean; eof: boolean }) => void;
    const readGate = new Promise<{ data: string; base64Encoded: boolean; eof: boolean }>(
      (resolve) => (releaseRead = resolve),
    );
    return { target: createTarget({ body: "", read: () => readGate }), releaseRead };
  };
  const first = makeGated();
  const second = makeGated();
  const third = makeGated();
  const createWindow = vi
    .fn()
    .mockReturnValueOnce(first.target.win)
    .mockReturnValueOnce(second.target.win)
    .mockReturnValueOnce(third.target.win);
  const broker = createNativeCookieFetch({
    session: SESSION,
    origin: ORIGIN,
    createWindow,
    maxConcurrency: 2,
  });
  const pendingFirst = broker.fetch(`${ORIGIN}/first`);
  await vi.waitFor(() => {
    expect(first.target.commands.some((entry) => entry.method === "IO.read")).toBe(true);
  });
  const pendingSecond = broker.fetch(`${ORIGIN}/second`);
  await vi.waitFor(() => {
    expect(second.target.commands.some((entry) => entry.method === "IO.read")).toBe(true);
  });
  const pendingThird = broker.fetch(`${ORIGIN}/third`);
  await flushMicrotasks();
  expect(createWindow).toHaveBeenCalledTimes(2);
  first.releaseRead({ data: "", base64Encoded: true, eof: true });
  expect((await pendingFirst).status).toBe(200);
  await flushMicrotasks();
  expect(createWindow).toHaveBeenCalledTimes(3);
  second.releaseRead({ data: "", base64Encoded: true, eof: true });
  third.releaseRead({ data: "", base64Encoded: true, eof: true });
  await Promise.all([pendingSecond, pendingThird]);
  broker.dispose();
});

it("aborts one active operation without disturbing a concurrent one", async () => {
  let releaseRead!: (value: { data: string; base64Encoded: boolean; eof: boolean }) => void;
  const readGate = new Promise<{ data: string; base64Encoded: boolean; eof: boolean }>(
    (resolve) => (releaseRead = resolve),
  );
  const slow = createTarget({ body: "", read: () => readGate });
  const fast = createTarget({ body: "fast" });
  const createWindow = vi.fn().mockReturnValueOnce(slow.win).mockReturnValueOnce(fast.win);
  const broker = createNativeCookieFetch({
    session: SESSION,
    origin: ORIGIN,
    createWindow,
    maxConcurrency: 4,
  });
  const controller = new AbortController();
  const slowPending = broker.fetch(URL, { signal: controller.signal });
  await vi.waitFor(() => {
    expect(slow.commands.some((entry) => entry.method === "IO.read")).toBe(true);
  });
  const fastResponse = await broker.fetch(`${ORIGIN}/fast`);
  controller.abort();
  await expect(slowPending).rejects.toThrow(/aborted/);
  expect((await fastResponse).status).toBe(200);
  releaseRead({ data: "", base64Encoded: true, eof: true });
  await flushMicrotasks();
  broker.dispose();
});

it("releases an aborted initialization slot without waiting for an unresponsive target", async () => {
  const first = createTarget();
  const second = createTarget({ body: "next" });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(first.win.loadURL).mockImplementation(async () => {
    await held;
  });
  const createWindow = vi
    .fn()
    .mockImplementationOnce(first.createWindow)
    .mockImplementation(second.createWindow);
  const broker = createNativeCookieFetch({
    session: SESSION,
    origin: ORIGIN,
    createWindow,
    maxConcurrency: 1,
  });
  const controller = new AbortController();
  const pending = broker
    .fetch(URL, { signal: controller.signal })
    .catch((error: Error) => error.name);
  await vi.waitFor(() => expect(first.win.loadURL).toHaveBeenCalled());
  const next = broker.fetch(URL);
  controller.abort();
  expect(await pending).toBe("AbortError");
  try {
    await vi.waitFor(() => expect(second.createWindow).toHaveBeenCalled(), { timeout: 200 });
    expect(await (await next).text()).toBe("next");
    expect(first.win.destroy).toHaveBeenCalled();
  } finally {
    release();
    broker.dispose();
    await next.catch(() => undefined);
  }
});

it("consumes a rejected stream-close command after abort without an unhandled rejection", async () => {
  let releaseRead!: (value: { data: string; base64Encoded: boolean; eof: boolean }) => void;
  const readGate = new Promise<{ data: string; base64Encoded: boolean; eof: boolean }>(
    (resolve) => (releaseRead = resolve),
  );
  const target = createTarget({ body: "", read: () => readGate });
  const original = target.debuggerInstance.sendCommand;
  target.debuggerInstance.sendCommand = (async (
    method: string,
    params: Record<string, unknown>,
  ) => {
    if (method === "IO.close") throw new Error("Target closed");
    return original(method, params);
  }) as never;
  const broker = brokerFor(target);
  const controller = new AbortController();
  const pending = broker.fetch(URL, { signal: controller.signal });
  await vi.waitFor(() => {
    expect(target.commands.some((entry) => entry.method === "IO.read")).toBe(true);
  });
  controller.abort();
  await expect(pending).rejects.toThrow(/aborted/);
  releaseRead({ data: "", base64Encoded: true, eof: true });
  await flushMicrotasks();
  expect(target.fulfillCalls).toHaveLength(0);
  broker.dispose();
});

it("bounds cumulative escaped multipart filenames before constructing Request", async () => {
  const form = new FormData();
  for (let i = 0; i < 2; i++) form.append("qa", new Blob(["a"]), 'é"\r'.repeat(300));
  const request = vi.spyOn(globalThis, "Request");
  const target = createTarget();
  const broker = brokerFor(target, { maxRequestBytes: 4096 });
  try {
    await expect(broker.fetch(URL, { method: "POST", body: form })).rejects.toThrow(/bound/);
    expect(request).not.toHaveBeenCalled();
    expect(target.createWindow).not.toHaveBeenCalled();
  } finally {
    request.mockRestore();
    broker.dispose();
  }
});

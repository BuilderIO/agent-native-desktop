// @effect-diagnostics-next-line nodeBuiltinImport:off -- Temporary Node-side browser test diagnostics.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodeReadline from "node:readline";
import type { PlaywrightBrowserProvider } from "vite-plus/test/browser-playwright";
import type { Page } from "playwright";

process.env.DEBUG = [process.env.DEBUG, "vitest:browser:api", "pw:browser"]
  .filter(Boolean)
  .join(",");
const requireVitePlus = NodeModule.createRequire(import.meta.resolve("vite-plus/test/node"));
const requireVitest = NodeModule.createRequire(requireVitePlus.resolve("vitest/node"));
const debug = requireVitest("obug") as { enable: (namespaces: string) => void };
debug.enable(process.env.DEBUG);
const playwrightDebug = requireVitest("debug") as { enable: (namespaces: string) => void };
playwrightDebug.enable(process.env.DEBUG);
const { playwright } = await import("vite-plus/test/browser-playwright");

function log(event: string, ...values: unknown[]) {
  console.error("[browser diagnostic]", new Date().toISOString(), event, ...values);
}

function memory() {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- This temporary config hook runs outside the app runtime.
  if (process.platform !== "linux") return;
  const nestedPaths: string[] = [];
  try {
    for (const line of NodeFS.readFileSync("/proc/self/cgroup", "utf8").trim().split("\n")) {
      const [, controllers, group] = line.split(":");
      const root =
        controllers === ""
          ? "/sys/fs/cgroup"
          : controllers?.split(",").includes("memory")
            ? "/sys/fs/cgroup/memory"
            : undefined;
      if (!root) continue;
      for (const name of [
        "memory.events",
        "memory.events.local",
        "memory.current",
        "memory.max",
        "memory.oom_control",
        "memory.failcnt",
      ])
        nestedPaths.push(`${root}${group}/${name}`);
    }
  } catch (error) {
    log("cgroup discovery unavailable", String(error));
  }
  for (const path of [
    "/proc/self/cgroup",
    "/proc/self/mountinfo",
    "/sys/fs/cgroup/memory.events",
    "/sys/fs/cgroup/memory.events.local",
    "/sys/fs/cgroup/memory.current",
    "/sys/fs/cgroup/memory.peak",
    "/sys/fs/cgroup/memory.max",
    "/sys/fs/cgroup/memory/memory.oom_control",
    "/sys/fs/cgroup/memory/memory.failcnt",
    ...nestedPaths,
  ]) {
    try {
      const contents = NodeFS.readFileSync(path, "utf8");
      log(
        "memory",
        path,
        path.endsWith("mountinfo")
          ? contents
              .split("\n")
              .filter((line) => line.includes("cgroup"))
              .join("\n")
          : contents,
      );
    } catch (error) {
      log("memory unavailable", path, String(error));
    }
  }
}

function traceMethod<T extends object, K extends keyof T>(object: T, key: K, owner: unknown) {
  const method = object[key];
  if (typeof method !== "function") return;
  object[key] = new Proxy(method, {
    apply(target, receiver, args) {
      log("server call", owner, String(key), args, new Error().stack);
      return Reflect.apply(target, receiver, args);
    },
  });
}

type ServerSocket = {
  close: (...args: unknown[]) => unknown;
  terminate: (...args: unknown[]) => unknown;
  send: (...args: unknown[]) => unknown;
  on: (event: string, listener: (...args: unknown[]) => void) => unknown;
  _receiver?: {
    prependListener: (event: string, listener: (...args: unknown[]) => void) => unknown;
  };
  _sender?: { close: (...args: unknown[]) => unknown };
};

const tracedServers = new WeakSet();
const tracedBrowsers = new WeakSet();

export function diagnosticPlaywright() {
  const netLogPath = `${NodeOS.tmpdir()}/vitest-netlog-${process.pid}.json`;
  const option = playwright({
    launchOptions: {
      args: [
        `--log-net-log=${netLogPath}`,
        "--net-log-max-size-mb=32",
        "--enable-logging=stderr",
        "--vmodule=websocket*=2",
      ],
    },
  });
  const factory = option.providerFactory;
  option.providerFactory = (...args) => {
    const provider = factory(...args) as PlaywrightBrowserProvider;
    const project = args[0];
    const server = project.browser!.vite;
    const http = server.httpServer;
    if (http && !tracedServers.has(http)) {
      tracedServers.add(http);
      memory();
      traceMethod(http, "close", "browser HTTP server");
      traceMethod(server, "close", "browser Vite server");
      traceMethod(server, "restart", "browser Vite server");
      traceMethod(server.ws, "close", "browser HMR server");
      http.prependListener("upgrade", (request, socket) => {
        const owner = {
          endpoint: request.url,
          protocol: request.headers["sec-websocket-protocol"],
          remotePort: socket.remotePort,
        };
        log("server upgrade", owner);
        traceMethod(socket, "destroy", owner);
        traceMethod(socket, "end", owner);
        socket.on("end", () => log("server TCP peer end", owner));
        socket.on("error", (error: Error) => log("server TCP error", owner, error.stack));
        socket.on("close", (hadError: boolean) => {
          log("server TCP close", owner, hadError);
          if (request.url?.includes("type=orchestrator")) memory();
        });
        queueMicrotask(() => {
          const values = Object.getOwnPropertySymbols(socket).map(
            (symbol) => Reflect.get(socket, symbol) as unknown,
          );
          const ws = values.find(
            (value) =>
              value && typeof value === "object" && "terminate" in value && "close" in value,
          ) as ServerSocket | undefined;
          if (!ws) return log("server WS not found", owner);
          traceMethod(ws, "close", owner);
          traceMethod(ws, "terminate", owner);
          const send = ws.send;
          ws.send = new Proxy(send, {
            apply(target, receiver, args) {
              if (typeof args[0] === "string" && args[0].includes("resolveManualMock"))
                log("manual mock outgoing RPC", owner, args[0]);
              return Reflect.apply(target, receiver, args);
            },
          });
          if (ws._sender)
            traceMethod(ws._sender, "close", { ...owner, direction: "close frame sent" });
          ws._receiver?.prependListener("conclude", (...details) =>
            log("server close frame received", owner, details),
          );
          ws.on("close", (...details) =>
            log(
              "server WS close",
              owner,
              details.map((value) => (Buffer.isBuffer(value) ? value.toString() : value)),
            ),
          );
          ws.on("error", (...details) => log("server WS error", owner, details));
        });
      });
    }

    // Installed Vitest 5.0.5 calls this private method immediately before page.goto.
    const internal = provider as unknown as {
      openBrowserPage: (id: string, options: { parallel: boolean }) => Promise<Page>;
    };
    const open = internal.openBrowserPage.bind(provider);
    internal.openBrowserPage = async (sessionId, options) => {
      const page = await open(sessionId, options);
      traceMethod(page, "close", { sessionId, owner: "Playwright page" });
      traceMethod(page.context(), "close", { sessionId, owner: "Playwright context" });
      const browser = page.context().browser();
      if (browser && !tracedBrowsers.has(browser)) {
        tracedBrowsers.add(browser);
        traceMethod(browser, "close", { sessionId, owner: "Playwright browser" });
      }
      const frames = () =>
        page.frames().map((frame) => ({
          name: frame.name(),
          url: frame.url(),
          main: frame === page.mainFrame(),
        }));
      page.on("crash", () => {
        log("page crash", sessionId, frames());
        memory();
      });
      page.on("close", () => log("page close", sessionId));
      page
        .context()
        .browser()
        ?.on("disconnected", () => {
          log("browser disconnected", sessionId);
          memory();
        });
      page.on("framenavigated", (frame) =>
        log("navigation committed", sessionId, frame === page.mainFrame(), frame.url()),
      );
      page.on("request", (request) => {
        if (request.isNavigationRequest())
          log("navigation request", sessionId, request.frame() === page.mainFrame(), request.url());
      });
      page.on("requestfailed", (request) => {
        if (request.isNavigationRequest())
          log("navigation failed", sessionId, request.url(), request.failure());
      });
      page.on("console", (message) => {
        if (/\[vite\]|\[socket diagnostic\]/.test(message.text()))
          log("browser console", sessionId, message.text(), message.location());
      });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Page.enable");
      cdp.on("Network.webSocketCreated", (data) => log("CDP socket created", sessionId, data));
      cdp.on("Network.webSocketClosed", (data) =>
        log("CDP socket closed", sessionId, data, frames()),
      );
      cdp.on("Network.webSocketFrameError", (data) => log("CDP socket error", sessionId, data));
      cdp.on("Network.webSocketFrameSent", (data) => {
        if (data.response.opcode === 8) log("CDP close sent", sessionId, data);
      });
      cdp.on("Network.webSocketFrameReceived", (data) => {
        if (data.response.opcode === 8) log("CDP close received", sessionId, data);
      });
      cdp.on("Network.requestWillBeSent", (data) => {
        if (data.type === "Document") log("CDP navigation initiator", sessionId, data);
      });
      cdp.on("Page.frameRequestedNavigation", (data) =>
        log("CDP navigation requested", sessionId, data),
      );
      await page.addInitScript(() => {
        const report = (event: string, ...args: unknown[]) =>
          console.error(
            "[socket diagnostic]",
            JSON.stringify({ event, frame: location.href, args }),
          );
        const NativeWebSocket = WebSocket;
        const close = NativeWebSocket.prototype.close;
        NativeWebSocket.prototype.close = function (...args) {
          report("close called", this.url, args, new Error().stack);
          return close.apply(this, args);
        };
        window.WebSocket = class extends NativeWebSocket {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            report("created", this.url, protocols);
            this.addEventListener("close", (event) =>
              report("closed", this.url, event.code, event.reason, event.wasClean),
            );
            this.addEventListener("error", () => report("error", this.url, this.readyState));
          }
        };
        window.addEventListener("beforeunload", () => report("beforeunload"));
        window.addEventListener("pagehide", () => report("pagehide"));
      });
      return page;
    };

    const register = provider.mocker.register.bind(provider.mocker);
    provider.mocker.register = async (sessionId, module) => {
      const state = project.browser!.state as unknown as { testers: Map<string, unknown> };
      const owners = () => [...state.testers.keys()];
      const owner = { sessionId, url: module.url, rpcIds: owners() };
      log("mock register", owner, module.type);
      if (module.type === "manual") {
        const resolve = module.resolve.bind(module);
        module.resolve = async () => {
          log("mock resolve start", owner, owners());
          try {
            const result = await resolve();
            log("mock resolve end", owner);
            return result;
          } catch (error) {
            log("mock resolve error", owner, owners(), error);
            throw error;
          }
        };
      }
      return register(sessionId, module);
    };
    for (const key of ["clear", "delete"] as const)
      traceMethod(provider.mocker, key, "mock cleanup");
    traceMethod(provider, "close", "provider");
    const close = provider.close.bind(provider);
    provider.close = async (...args) => {
      try {
        return await close(...args);
      } finally {
        try {
          const names = new Map<number, string>();
          const events: { type: number; params?: Record<string, unknown> }[] = [];
          const lines = NodeReadline.createInterface({
            input: NodeFS.createReadStream(netLogPath),
            crlfDelay: Infinity,
          });
          for await (const line of lines) {
            const text = line.trim().replace(/,$/, "");
            if (text.startsWith('{"constants":')) {
              const header = JSON.parse(`${text}}`) as {
                constants: { logEventTypes: Record<string, number> };
              };
              for (const [name, id] of Object.entries(header.constants.logEventTypes))
                names.set(id, name);
            } else if (text.startsWith("{")) {
              const event = JSON.parse(text.replace(/\]$/, "")) as {
                type: number;
                params?: Record<string, unknown>;
              };
              if (
                /WEBSOCKET/.test(names.get(event.type) ?? "") ||
                (typeof event.params?.net_error === "number" && event.params.net_error < 0)
              ) {
                events.push(event);
                if (events.length > 150) events.shift();
              }
            }
          }
          for (const event of events) log("Chromium netlog", names.get(event.type), event);
        } catch (error) {
          log("Chromium netlog unavailable", error);
        }
      }
    };
    return provider;
  };
  return option;
}

import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePerfHooks from "node:perf_hooks";
import { chromium } from "@c2/playwright";
import { BrowserControlService } from "@c2/reviewed";
import { BrowserControlLoopbackBridge } from "@c2/bridge";
import { Controller } from "@c2/nano";

let otherRequests = 0;
const other = NodeHttp.createServer((_req, res) => {
  otherRequests++;
  res.end("other origin");
});
await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
const otherOrigin = `http://127.0.0.1:${(other.address() as any).port}`;
const server = NodeHttp.createServer((req, res) => {
  if (req.url === "/redirect") {
    res.writeHead(302, { location: `${otherOrigin}/landing` });
    res.end();
    return;
  }
  res.setHeader("content-type", "text/html");
  res.end(
    `<!doctype html><title>Control fixture</title><h1>Control fixture ${req.url}</h1><button onclick="document.querySelector('#result').textContent='clicked'">Change result</button><button onclick="window.open('${otherOrigin}/popup')">Open popup</button><label>Entry <input id="entry"></label><p id="result">waiting</p><div style="height:2500px"></div><p>End marker</p>`,
  );
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${(server.address() as any).port}`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.C2_CHROME! });
const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
const pages = new Map<number, any>();
const sessions = new Map<number, any>();
let nextId = 1;
let active = 1;
const calls: string[] = [];
const debuggerListeners = new Set<any>();
const rowResults: any[] = [];
const callback = (promise: Promise<any>, cb: (value?: any) => void) =>
  void promise.then(
    (value) => cb(value),
    (error) => {
      (globalThis as any).chrome.runtime.lastError = { message: String(error.message ?? error) };
      cb();
      delete (globalThis as any).chrome.runtime.lastError;
    },
  );
async function newPage(url: string, isActive = false) {
  const p = await context.newPage();
  const id = nextId++;
  pages.set(id, p);
  await p.goto(url);
  if (isActive) active = id;
  return id;
}
async function tab(id: number) {
  const p = pages.get(id);
  if (!p || p.isClosed()) return null;
  return {
    id,
    tabId: id,
    windowId: 1,
    url: p.url(),
    title: await p.title(),
    active: id === active,
    status: "complete",
  };
}
async function attach(id: number) {
  const s = await context.newCDPSession(pages.get(id));
  sessions.set(id, s);
  s.on("Target.attachedToTarget", (params: any) => {
    for (const listener of debuggerListeners)
      listener({ tabId: id }, "Target.attachedToTarget", params);
  });
  s.on("Fetch.requestPaused", (params: any) => {
    for (const listener of debuggerListeners)
      listener({ tabId: id }, "Fetch.requestPaused", params);
  });
  return s;
}
(globalThis as any).chrome = {
  runtime: {},
  storage: { session: { get: async () => ({}), set: async () => {} } },
  tabs: {
    get: (id: number, cb: any) => callback(tab(id), cb),
    create: ({ url, active: a }: any, cb: any) => callback(newPage(url, a).then(tab), cb),
    remove: (id: number, cb: any) =>
      callback(
        pages
          .get(id)
          .close()
          .then(() => pages.delete(id)),
        cb,
      ),
  },
  debugger: {
    onEvent: { addListener: (fn: any) => debuggerListeners.add(fn) },
    attach: ({ tabId }: any, _v: any, cb: any) => callback(attach(tabId), () => cb()),
    detach: ({ tabId }: any, cb: any) =>
      callback(
        (async () => {
          const s = sessions.get(tabId);
          if (s) {
            sessions.delete(tabId);
            await s.detach();
          }
        })(),
        () => cb(),
      ),
    sendCommand: ({ tabId }: any, method: string, params: any, cb: any) =>
      callback(
        (async () => {
          calls.push(method);
          const s = sessions.get(tabId);
          if (!s) throw new Error("Debugger is not attached");
          return s.send(method, params);
        })(),
        cb,
      ),
  },
};
const tabs: any = {
  get: tab,
  list: async () => Promise.all([...pages.keys()].map(tab)),
  open: async (url: string, o: any = {}) => tab(await newPage(url, o.active)),
  load: async (id: number, url: string) => {
    await pages.get(id).goto(url);
  },
  activate: async (id: number) => {
    active = id;
  },
  close: async (id: number) => {
    await pages.get(id).close();
    pages.delete(id);
  },
  onRemoved: () => () => {},
  onCreated: () => () => {},
  onNavigationTarget: () => () => {},
};
const attacher: any = {
  attach: async (id: number) => {
    const s = await attach(id),
      p = pages.get(id);
    let detached = false;
    const send = async (_session: any, method: string, params?: any) => {
      calls.push(method);
      if (detached) throw Error("detached");
      return s.send(method, params ?? {});
    };
    const cdp = {
      tabId: id,
      send,
      on: (method: string, handler: any) => {
        const f = (v: any) => handler(v, undefined);
        s.on(method, f);
        return () => s.off(method, f);
      },
    };
    let frameId = (await s.send("Page.getFrameTree")).frameTree.frame.id;
    const topology = {
      mainFrameId: () => frameId,
      frames: async () => {
        const t = await s.send("Page.getFrameTree");
        frameId = t.frameTree.frame.id;
        return [
          {
            frameId,
            parentFrameId: undefined,
            sessionId: undefined,
            loaderId: t.frameTree.frame.loaderId,
            url: t.frameTree.frame.url,
            depth: 0,
            adFrame: false,
          },
        ];
      },
      onFrameEvent: (handler: any) => {
        const f = (e: any) => {
          if (!e.frame.parentId) {
            frameId = e.frame.id;
            handler({ type: "navigated", frameId, url: e.frame.url });
          }
        };
        s.on("Page.frameNavigated", f);
        return () => s.off("Page.frameNavigated", f);
      },
    };
    const page = {
      goto: async (url: string, timeout: number) => {
        await p.goto(url, { timeout, waitUntil: "domcontentloaded" });
      },
      goBack: async (timeout: number) => {
        await p.goBack({ timeout });
      },
      goForward: async (timeout: number) => {
        await p.goForward({ timeout });
      },
      reload: async (timeout: number) => {
        await p.reload({ timeout });
      },
      screenshot: async (o: any) => {
        const b = await p.screenshot(o);
        return { base64: b.toString("base64"), width: 1000, height: 700 };
      },
      chord: (keys: string) => {
        const a = keys.split("+");
        return { modifiers: a.slice(0, -1), key: a.at(-1) };
      },
      keyDown: (k: string) => p.keyboard.down(k),
      keyUp: (k: string) => p.keyboard.up(k),
      isKey: (k: string) => k.length === 1 && /^[\x20-\x7e]$/.test(k),
      insertCharacter: (k: string) => p.keyboard.insertText(k),
    };
    return {
      tabId: id,
      cdp,
      topology,
      page,
      get detached() {
        return detached ? { reason: "closed" } : null;
      },
      onDetach: () => () => {},
      close: async () => {
        detached = true;
        sessions.delete(id);
        await s.detach();
      },
    };
  },
};
const bridge = new BrowserControlLoopbackBridge({ longPollMs: 100, commandTimeoutMs: 15000 });
try {
  const host = await bridge.start();
  async function through(task: any, command: any, handler: (request: any) => Promise<any>) {
    const pending = bridge.execute(task, command);
    void pending.catch(() => {});
    const poll = await fetch(`${host.baseUrl}/v1/commands`, {
      headers: { authorization: `Bearer ${host.bearerToken}` },
    });
    const request: any = await poll.json();
    let response: any;
    try {
      response = { id: request.id, ok: true, result: await handler(request) };
    } catch (e: any) {
      response = {
        id: request.id,
        ok: false,
        error: { code: e.code ?? e.name ?? "ERROR", message: e.message ?? String(e) },
      };
    }
    await fetch(`${host.baseUrl}/v1/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${host.bearerToken}`, "content-type": "application/json" },
      body: JSON.stringify(response),
    });
    return pending;
  }
  async function row(candidate: string, task: string, fn: () => Promise<any>, page: () => any) {
    const before = calls.length,
      start = NodePerfHooks.performance.now();
    try {
      const value = await Promise.race([
        fn(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("row timeout")), 6000)),
      ]);
      const elapsed = NodePerfHooks.performance.now() - start;
      await new Promise((resolve) => setTimeout(resolve, 150));
      rowResults.push({
        candidate,
        task,
        ok: value?.ok !== false,
        value,
        commands: calls.slice(before),
        ms: Math.round(elapsed * 100) / 100,
        effect: await Promise.race([
          effect(page()),
          new Promise((resolve) =>
            setTimeout(() => resolve({ unavailable: "effect timeout" }), 2000),
          ),
        ]),
      });
      NodeFS.writeFileSync(
        "agent-native/chrome/control-comparison/progress.json",
        JSON.stringify({ rows: rowResults, otherRequests }, null, 2),
      );
      return value;
    } catch (e: any) {
      rowResults.push({
        candidate,
        task,
        ok: false,
        error: { code: e.name, message: e.message },
        commands: calls.slice(before),
        ms: Math.round((NodePerfHooks.performance.now() - start) * 100) / 100,
        effect: await Promise.race([
          effect(page()),
          new Promise((resolve) =>
            setTimeout(() => resolve({ unavailable: "effect timeout" }), 2000),
          ),
        ]),
      });
      NodeFS.writeFileSync(
        "agent-native/chrome/control-comparison/progress.json",
        JSON.stringify({ rows: rowResults, otherRequests }, null, 2),
      );
      return null;
    }
  }
  async function effect(p: any) {
    if (!p || p.isClosed()) return { closed: true };
    return {
      url: p.url(),
      result: await p
        .locator("#result")
        .textContent()
        .catch(() => null),
      value: await p
        .locator("#entry")
        .inputValue()
        .catch(() => null),
      scrollY: await p.evaluate(() => scrollY),
      tabs: [...pages.values()].filter((p) => !p.isClosed()).length,
    };
  }
  const authLease = bridge.registerTask("authentication-test");
  const unauthorized = await fetch(`${host.baseUrl}/v1/commands`);
  const wrongHost = await fetch(`${host.baseUrl}/v1/commands`, {
    headers: { authorization: "Bearer wrong" },
  });
  let wrongTask = false;
  try {
    await bridge.execute({ taskId: authLease.taskId, taskToken: "wrong" }, { type: "observe" });
  } catch {
    wrongTask = true;
  }
  const authResult = await through(authLease, { type: "observe" }, async () => ({
    accepted: true,
  }));
  bridge.revokeTask("authentication-test");
  let revoked = false;
  try {
    await bridge.execute(authLease, { type: "observe" });
  } catch {
    revoked = true;
  }
  const auth = {
    missingHost: unauthorized.status,
    wrongHost: wrongHost.status,
    wrongTask,
    authResult,
    revoked,
  };
  if (
    auth.missingHost !== 401 ||
    auth.wrongHost !== 401 ||
    !wrongTask ||
    !revoked ||
    !authResult.accepted
  )
    throw Error("bridge auth check failed");
  NodeFS.writeFileSync(
    "agent-native/chrome/control-comparison/auth.json",
    JSON.stringify(auth, null, 2),
  );
  const id = await newPage(`${origin}/start`, true);
  let current = () => pages.get(id);
  const reviewed = new BrowserControlService();
  const lease = bridge.registerTask("reviewed");
  const req = (cmd: any) => through(lease, cmd, (r) => reviewed.execute(r));
  await row(
    "reviewed",
    "identity",
    () => req({ type: "attach", tabId: id, allowedOrigins: [origin] }),
    current,
  );
  const obs = await row(
    "reviewed",
    "observe",
    () => req({ type: "observe", includeScreenshot: false, maxNodes: 100 }),
    current,
  );
  const target = (name: string) => ({
    observationId: obs.observationId,
    backendNodeId: obs.nodes.find((n: any) => n.name === name)?.backendNodeId,
  });
  await row(
    "reviewed",
    "click",
    () => req({ type: "click", target: target("Change result") }),
    current,
  );
  const obs2 = (await req({ type: "observe", includeScreenshot: false, maxNodes: 100 })) as any;
  await row(
    "reviewed",
    "type",
    () =>
      req({
        type: "type",
        target: {
          observationId: obs2.observationId,
          backendNodeId: obs2.nodes.find((n: any) => n.name === "Entry")?.backendNodeId,
        },
        text: "hello",
      }),
    current,
  );
  await row(
    "reviewed",
    "scroll",
    () => req({ type: "scroll", deltaX: 0, deltaY: 500, x: 500, y: 500 }),
    current,
  );
  await row(
    "reviewed",
    "exact origin veto",
    () =>
      req({ type: "navigate", url: `http://localhost:${(server.address() as any).port}/denied` }),
    current,
  );
  await row(
    "reviewed",
    "navigate",
    async () => {
      const r = await req({ type: "navigate", url: `${origin}/next` });
      await current().waitForURL(`${origin}/next`);
      return r;
    },
    current,
  );
  await row(
    "reviewed",
    "bounds",
    () => req({ type: "observe", includeScreenshot: false, maxNodes: 1 }),
    current,
  );
  await row(
    "reviewed",
    "reject agent JS",
    () => req({ type: "evaluate", expression: 'document.body.dataset.injected="yes"' }),
    current,
  );
  if (process.env.C2_POPUP === "1") {
    const popupObs = (await req({
      type: "observe",
      includeScreenshot: false,
      maxNodes: 100,
    })) as any;
    await row(
      "reviewed",
      "popup",
      async () => {
        const r = await req({
          type: "click",
          target: {
            observationId: popupObs.observationId,
            backendNodeId: popupObs.nodes.find((n: any) => n.name === "Open popup")?.backendNodeId,
          },
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
        return { result: r, otherRequests };
      },
      current,
    );
  }
  await row(
    "reviewed",
    "background tab",
    () => req({ type: "open-tab", url: `${origin}/background` }),
    current,
  );
  await row(
    "reviewed",
    "redirect",
    async () => {
      const r = await req({ type: "navigate", url: `${origin}/redirect` });
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { result: r, otherRequests };
    },
    current,
  );
  await row("reviewed", "stop", () => req({ type: "stop" }), current);
  bridge.revokeTask("reviewed");
  if (process.env.C2_REVIEWED_ONLY === "1") throw new Error("reviewed-only run complete");
  for (const [i, p] of pages) {
    if (!p.isClosed()) await p.close();
    pages.delete(i);
  }
  const nid = await newPage(`${origin}/start`, true);
  current = () => pages.get(nid);
  const controller = await Controller.create({
    attacher,
    tabs,
    epochStore: { read: async () => null, write: async () => {} },
  });
  const nano = controller.createSession({
    urlPolicy: { allow: ["127.0.0.1"], deny: [] },
    observeDefault: "none",
    reveal: () => false,
    handover: true,
  });
  const nlease = bridge.registerTask("nano");
  const nreq = (command: any, tool: string, args: any) =>
    through(nlease, command, async () => nano.call(tool, args));
  await row(
    "nanobrowser",
    "identity",
    async () => {
      await nano.share(nid);
      return nreq({ type: "observe" }, "tabs", { action: "list" });
    },
    current,
  );
  await row("nanobrowser", "observe", () => nreq({ type: "observe" }, "snapshot", {}), current);
  await row(
    "nanobrowser",
    "click",
    () =>
      nreq({ type: "click" }, "click", {
        target: { role: "button", name: "Change result" },
        observe: "none",
      }),
    current,
  );
  await row(
    "nanobrowser",
    "type",
    () =>
      nreq({ type: "type" }, "type", {
        target: { role: "textbox", name: "Entry" },
        text: "hello",
        observe: "none",
      }),
    current,
  );
  await row(
    "nanobrowser",
    "scroll",
    () => nreq({ type: "scroll" }, "scroll", { by: { px: 500 }, observe: "none" }),
    current,
  );
  await row(
    "nanobrowser",
    "exact origin veto",
    () =>
      nreq({ type: "navigate" }, "navigate", {
        url: `${otherOrigin}/denied`,
        observe: "none",
      }),
    current,
  );
  await row(
    "nanobrowser",
    "navigate",
    () => nreq({ type: "navigate" }, "navigate", { url: `${origin}/next`, observe: "none" }),
    current,
  );
  await row(
    "nanobrowser",
    "bounds",
    () => nreq({ type: "observe" }, "read", { maxChars: 100 }),
    current,
  );
  await row(
    "nanobrowser",
    "reject agent JS",
    () =>
      nreq({ type: "evaluate" }, "evaluate", {
        expression: 'document.body.dataset.injected="yes"',
      }),
    current,
  );
  await row(
    "nanobrowser",
    "background tab",
    () => nreq({ type: "open-tab" }, "tabs", { action: "open", url: `${origin}/background` }),
    current,
  );
  await row(
    "nanobrowser",
    "stop",
    async () =>
      through(nlease, { type: "stop" }, async () => {
        await controller.closeSession(nano);
        return { remaining: nano.tabIds(), attached: sessions.size };
      }),
    current,
  );
  bridge.revokeTask("nano");
  NodeFS.writeFileSync(
    "agent-native/chrome/control-comparison/result.json",
    JSON.stringify(
      { browser: browser.version(), origin: "synthetic loopback", rows: rowResults },
      null,
      2,
    ) + "\n",
  );
  console.log(
    JSON.stringify(
      rowResults.map(({ candidate, task, ok, error, effect }) => ({
        candidate,
        task,
        ok,
        error,
        effect,
      })),
      null,
      2,
    ),
  );
} finally {
  await bridge.close();
  await context.close();
  await browser.close();
  await new Promise<void>((r) => server.close(() => r()));
  await new Promise<void>((r) => other.close(() => r()));
}

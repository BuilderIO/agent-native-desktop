// Fresh task-lease checks for the guarded engine. External imports are resolved by the build invocation.
import { chromium } from "@c2/playwright";
import { LeaseBoundControl } from "../control";
import { BrowserControlLoopbackBridge } from "@c2/bridge";
import * as NodeHttp from "node:http";
import * as NodeFS from "node:fs";
import * as NodePerfHooks from "node:perf_hooks";

const rows: any[] = [];
const output = "agent-native/chrome/control-comparison/verification.json";
const record = (name: string, ok: boolean, ms: number, detail: unknown) => {
  rows.push({
    name,
    status: ok ? "pass" : "fail",
    ms: Math.round(ms * 100) / 100,
    detail,
  });
  NodeFS.writeFileSync(output, JSON.stringify({ rows }, null, 2));
};
const check = async (name: string, f: () => Promise<any>, predicate: (value: any) => boolean) => {
  const start = NodePerfHooks.performance.now();
  try {
    const value = await Promise.race([
      f(),
      new Promise((_, reject) => setTimeout(() => reject(Error("timeout")), 5000)),
    ]);
    record(name, predicate(value), NodePerfHooks.performance.now() - start, value);
    return value;
  } catch (e: any) {
    record(name, false, NodePerfHooks.performance.now() - start, e.message);
    return undefined;
  }
};
let received = 0;
const sink = NodeHttp.createServer((_q, r) => {
  received++;
  r.end("other");
});
await new Promise<void>((r) => sink.listen(0, "127.0.0.1", r));
const other = `http://127.0.0.1:${(sink.address() as any).port}`;
const site = NodeHttp.createServer((q, r) => {
  if (q.url === "/frame") {
    r.setHeader("content-type", "text/html");
    r.end(`<title>Frame test</title><iframe src="${other}/frame"></iframe>`);
    return;
  }
  if (q.url === "/redirect") {
    r.writeHead(302, { location: `${other}/end` });
    r.end();
    return;
  }
  r.setHeader("content-type", "text/html");
  r.end(
    '<title>Fixture</title><button onclick="document.querySelector(\'#out\').textContent=\'clicked\'">Press</button><label>Input<input></label><p id="out">waiting</p><div style="height:3000px"></div>',
  );
});
await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(site.address() as any).port}`;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.C2_CHROME,
});
const context = await browser.newContext({
  viewport: { width: 1000, height: 700 },
});
const pages = new Map<number, any>(),
  sessions = new Map<number, any>();
const listeners = new Set<any>();
let next = 0;
let active = 0;
async function create(url: string, focus: boolean) {
  const page = await context.newPage();
  const id = ++next;
  pages.set(id, page);
  await page.goto(url);
  if (focus) active = id;
  return id;
}
async function info(id: number) {
  const p = pages.get(id);
  return p && !p.isClosed()
    ? {
        id,
        url: p.url(),
        title: await p.title(),
        active: id === active,
        windowId: 1,
      }
    : null;
}
function callback(p: Promise<any>, cb: any) {
  void p.then(
    (v) => cb(v),
    (e) => {
      (globalThis as any).chrome.runtime.lastError = { message: e.message };
      cb();
      delete (globalThis as any).chrome.runtime.lastError;
    },
  );
}
(globalThis as any).chrome = {
  runtime: {},
  storage: { session: { get: async () => ({}), set: async () => {} } },
  tabs: {
    get: (id: number, cb: any) => callback(info(id), cb),
    create: (o: any, cb: any) => callback(create(o.url, o.active).then(info), cb),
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
    onEvent: { addListener: (fn: any) => listeners.add(fn) },
    attach: ({ tabId }: any, _v: any, cb: any) =>
      callback(
        (async () => {
          let s = await context.newCDPSession(pages.get(tabId));
          sessions.set(tabId, s);
          s.on("Fetch.requestPaused", (data: any) =>
            listeners.forEach((fn) => fn({ tabId }, "Fetch.requestPaused", data)),
          );
        })(),
        cb,
      ),
    detach: ({ tabId }: any, cb: any) =>
      callback(
        (async () => {
          let s = sessions.get(tabId);
          if (s) {
            sessions.delete(tabId);
            await s.detach();
          }
        })(),
        cb,
      ),
    sendCommand: ({ tabId }: any, method: string, args: any, cb: any) =>
      callback(sessions.get(tabId).send(method, args), cb),
  },
};
const bridge = new BrowserControlLoopbackBridge({
  longPollMs: 100,
  commandTimeoutMs: 3000,
});
try {
  const host = await bridge.start(),
    lease = bridge.registerTask("test"),
    service = new LeaseBoundControl();
  const call = async (command: any) => {
    const pending = bridge.execute(lease, command);
    void pending.catch(() => {});
    const poll = await fetch(`${host.baseUrl}/v1/commands`, {
      headers: { authorization: `Bearer ${host.bearerToken}` },
    });
    const request: any = await poll.json();
    let reply: any;
    try {
      reply = {
        id: request.id,
        ok: true,
        result: await service.execute(request),
      };
    } catch (e: any) {
      reply = {
        id: request.id,
        ok: false,
        error: { code: e.code ?? "ERROR", message: e.message },
      };
    }
    await fetch(`${host.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${host.bearerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(reply),
    });
    return pending;
  };
  const id = await create(`${origin}/start`, true),
    page = pages.get(id);
  service.grant(lease.taskId, id, [origin]);
  await check(
    "ungranted target",
    async () => {
      try {
        await call({ type: "attach", tabId: id + 1, allowedOrigins: [origin] });
        return false;
      } catch {
        return true;
      }
    },
    (v) => v === true,
  );
  await check(
    "ungranted origin",
    async () => {
      try {
        await call({ type: "attach", tabId: id, allowedOrigins: [other] });
        return false;
      } catch {
        return true;
      }
    },
    (v) => v === true,
  );
  await check(
    "identity",
    () => call({ type: "attach", tabId: id, allowedOrigins: [origin] }),
    (v) => v.tabId === id && v.origin === origin,
  );
  const obs: any = await check(
    "observe",
    () => call({ type: "observe", includeScreenshot: false, maxNodes: 100 }),
    (v) => v.nodes.some((n: any) => n.name === "Press"),
  );
  const target = (o: any, name: string) => ({
    observationId: o.observationId,
    backendNodeId: o.nodes.find(
      (n: any) => n.name === name && (name !== "Input" || n.role === "textbox"),
    ).backendNodeId,
  });
  await check(
    "click",
    async () => {
      await call({ type: "click", target: target(obs, "Press") });
      return page.locator("#out").textContent();
    },
    (v) => v === "clicked",
  );
  const obs2: any = await call({
    type: "observe",
    includeScreenshot: false,
    maxNodes: 100,
  });
  await check(
    "type",
    async () => {
      await call({
        type: "type",
        target: target(obs2, "Input"),
        text: "hello",
      });
      return page.locator("input").inputValue();
    },
    (v) => v === "hello",
  );
  await check(
    "scroll",
    async () => {
      await call({ type: "scroll", deltaX: 0, deltaY: 500, x: 500, y: 500 });
      await page.waitForFunction(() => scrollY > 0);
      return page.evaluate(() => scrollY);
    },
    (v) => v > 0,
  );
  await check(
    "direct origin",
    async () => {
      try {
        await call({ type: "navigate", url: `${other}/bad` });
        return false;
      } catch {
        return received === 0;
      }
    },
    (v) => v === true,
  );
  await check(
    "navigate",
    async () => {
      await call({ type: "navigate", url: `${origin}/next` });
      await page.waitForURL(`${origin}/next`);
      return page.url();
    },
    (v) => v === `${origin}/next`,
  );
  await check(
    "bounds",
    () => call({ type: "observe", includeScreenshot: false, maxNodes: 1 }),
    (v) => v.nodes.length <= 1,
  );
  await check(
    "no supplied JS",
    async () => {
      try {
        await call({
          type: "evaluate",
          expression: "document.body.dataset.bad=1",
        });
        return false;
      } catch {
        return (await page.getAttribute("body", "data-bad")) === null;
      }
    },
    (v) => v === true,
  );
  await check(
    "cross-origin frame",
    async () => {
      await call({ type: "navigate", url: `${origin}/frame` });
      await page.waitForURL(`${origin}/frame`);
      await new Promise((r) => setTimeout(r, 250));
      const result: any = await call({
        type: "observe",
        includeScreenshot: false,
        maxNodes: 100,
      });
      return {
        received,
        exposed: result.nodes.some((n: any) => n.name === "other"),
      };
    },
    (v) => v.received === 0 && !v.exposed,
  );
  await check(
    "redirect",
    async () => {
      await call({ type: "navigate", url: `${origin}/redirect` });
      await new Promise((r) => setTimeout(r, 250));
      return received;
    },
    (v) => v === 0,
  );
  await check(
    "background tab",
    async () => {
      const r: any = await call({
        type: "open-tab",
        url: `${origin}/background`,
      });
      await pages.get(next).waitForURL(`${origin}/background`);
      return { ...r, activeId: active, newId: next };
    },
    (v) => v.active === false && v.activeId === id && v.newId !== id,
  );
  await check(
    "stop",
    async () => {
      await call({ type: "stop" });
      return { sessions: sessions.size, tasks: service.engine.activeTaskCount };
    },
    (v) => v.sessions === 0 && v.tasks === 0,
  );
  await check(
    "host authentication",
    async () => {
      let a = await fetch(`${host.baseUrl}/v1/commands`),
        b = await fetch(`${host.baseUrl}/v1/commands`, {
          headers: { authorization: "Bearer wrong" },
        });
      return [a.status, b.status];
    },
    (v) => v[0] === 401 && v[1] === 401,
  );
  await check(
    "task authentication",
    async () => {
      try {
        await bridge.execute({ taskId: lease.taskId, taskToken: "wrong" }, { type: "observe" });
        return false;
      } catch {
        return true;
      }
    },
    (v) => v === true,
  );
  await service.revoke("test");
  bridge.revokeTask("test");
  await check(
    "revocation",
    async () => {
      try {
        await bridge.execute(lease, { type: "observe" });
        return false;
      } catch {
        return true;
      }
    },
    (v) => v === true,
  );
} finally {
  await bridge.close();
  await context.close();
  await browser.close();
  await new Promise<void>((r) => site.close(() => r()));
  await new Promise<void>((r) => sink.close(() => r()));
}
if (rows.some((r) => r.status !== "pass")) process.exitCode = 1;

import * as NodePerfHooks from "node:perf_hooks";
import * as NodeAssert from "node:assert/strict";
import { BrowserControlService } from "/private/tmp/t3-c2-fixture/reviewed/browser-control.ts";
import { BrowserControlLoopbackBridge } from "/private/tmp/t3-c2-fixture/reviewed/bridge.ts";
import { Controller } from "/private/tmp/t3-c2-fixture/nano/core/controller.ts";
import type {
  CdpPort,
  TabAttachment,
  TabHost,
  HostTab,
  PagePort,
} from "/private/tmp/t3-c2-fixture/nano/core/ports.ts";
import type { BrowserCommand } from "/private/tmp/t3-c2-fixture/reviewed/protocol.ts";

async function main() {
  let url = "https://example.test/start";
  const calls: string[] = [];
  const handlers = new Map<string, Set<(params: unknown, session: string | undefined) => void>>();
  const cdp: CdpPort = {
    tabId: 1,
    async send<T>(_session: string | undefined, method: string, params?: object): Promise<T> {
      calls.push(method);
      if (method === "Page.getFrameTree")
        return { frameTree: { frame: { id: "main", loaderId: "one", url } } } as T;
      if (method === "Accessibility.getFullAXTree") return { nodes: [] } as T;
      if (method === "Page.navigate") url = (params as { url: string }).url;
      return {} as T;
    },
    on(method, handler) {
      const listeners = handlers.get(method) ?? new Set();
      listeners.add(handler);
      handlers.set(method, listeners);
      return () => listeners.delete(handler);
    },
  };
  const tab = (tabId: number): HostTab => ({
    tabId,
    windowId: 1,
    url,
    title: "Fixture",
    active: tabId === 1,
    status: "complete",
  });
  const tabs: TabHost = {
    get: async (id) => tab(id),
    list: async () => [tab(1)],
    open: async (address) => ({ ...tab(2), url: address, active: false }),
    load: async (_id, address) => {
      url = address;
    },
    activate: async () => {},
    close: async () => {},
    onRemoved: () => () => {},
    onCreated: () => () => {},
    onNavigationTarget: () => () => {},
  };
  const page: PagePort = {
    goto: async (address) => {
      await cdp.send(undefined, "Page.navigate", { url: address });
      for (const handler of handlers.get("Page.lifecycleEvent") ?? [])
        handler({ frameId: "main", name: "networkIdle" }, undefined);
    },
    goBack: async () => {
      throw new Error("not implemented");
    },
    goForward: async () => {
      throw new Error("not implemented");
    },
    reload: async () => {
      throw new Error("not implemented");
    },
    screenshot: async () => {
      throw new Error("not implemented");
    },
    chord: () => {
      throw new Error("not implemented");
    },
    keyDown: async () => {
      throw new Error("not implemented");
    },
    keyUp: async () => {
      throw new Error("not implemented");
    },
    isKey: () => false,
    insertCharacter: async () => {
      throw new Error("not implemented");
    },
  };
  let closed = false;
  const attachment: TabAttachment = {
    tabId: 1,
    cdp,
    page,
    detached: null,
    topology: {
      mainFrameId: () => "main",
      frames: async () => [
        {
          frameId: "main",
          parentFrameId: undefined,
          sessionId: undefined,
          loaderId: "one",
          url,
          depth: 0,
          adFrame: false,
        },
      ],
      onFrameEvent: () => () => {},
    },
    onDetach: () => () => {},
    close: async () => {
      closed = true;
    },
  };
  Object.assign(globalThis, {
    chrome: {
      runtime: {},
      storage: { session: { get: async () => ({}), set: async () => {} } },
      tabs: { get: (id: number, cb: (value: object) => void) => cb({ id, url, active: id === 1 }) },
      debugger: {
        attach: (_source: object, _version: string, cb: () => void) => cb(),
        detach: (_source: object, cb: () => void) => cb(),
        sendCommand: (
          _source: object,
          method: string,
          params: object,
          cb: (value: unknown) => void,
        ) => {
          void cdp.send(undefined, method, params).then(cb);
        },
      },
    },
  });
  const reviewed = new BrowserControlService();
  const req = (command: BrowserCommand) =>
    reviewed.execute({ id: "fixture", taskId: "task", command });
  const controller = await Controller.create({
    attacher: { attach: async () => attachment },
    tabs,
    epochStore: { read: async () => null, write: async () => {} },
  });
  const session = controller.createSession({
    urlPolicy: { allow: ["example.test"], deny: [] },
    observeDefault: "none",
    reveal: () => false,
    handover: true,
  });
  const rows: Array<Record<string, unknown>> = [];
  async function row(candidate: string, task: string, run: () => Promise<unknown>) {
    const before = calls.length,
      beforeUrl = url,
      start = NodePerfHooks.performance.now();
    try {
      rows.push({
        candidate,
        task,
        value: await run(),
        beforeUrl,
        afterUrl: url,
        commands: calls.slice(before),
        ms: +(NodePerfHooks.performance.now() - start).toFixed(3),
      });
    } catch (error: unknown) {
      const e = error as { code?: string; message?: string };
      rows.push({
        candidate,
        task,
        error: e.code ?? e.message ?? String(error),
        beforeUrl,
        afterUrl: url,
        commands: calls.slice(before),
        ms: +(NodePerfHooks.performance.now() - start).toFixed(3),
      });
    }
  }
  await row("reviewed", "identity", () =>
    req({ type: "attach", tabId: 1, allowedOrigins: ["https://example.test"] }),
  );
  await row("reviewed", "subdomain navigation", () =>
    req({ type: "navigate", url: "https://sub.example.test/other" }),
  );
  await row("reviewed", "same-origin navigation", () =>
    req({ type: "navigate", url: "https://example.test/other" }),
  );
  await row("reviewed", "stop", () => req({ type: "stop" }));
  url = "https://example.test/start";
  await row("nanobrowser", "identity", async () => {
    await session.share(1);
    return session.call("tabs", { action: "list" });
  });
  await row("nanobrowser", "subdomain navigation", () =>
    session.call("navigate", { url: "https://sub.example.test/other", observe: "none" }),
  );
  await row("nanobrowser", "disallowed navigation", () =>
    session.call("navigate", { url: "https://elsewhere.test/other", observe: "none" }),
  );
  await row("nanobrowser", "same-site navigation", () =>
    session.call("navigate", { url: "https://example.test/other", observe: "none" }),
  );
  await row("nanobrowser", "stop", async () => {
    await controller.closeSession(session);
    return { remaining: session.tabIds(), closed };
  });

  const bridge = new BrowserControlLoopbackBridge({ longPollMs: 30 });
  const auth: Record<string, unknown> = {};
  try {
    const host = await bridge.start();
    const task = bridge.registerTask("task");
    const poll = `${host.baseUrl}/v1/commands`;
    auth.noHostToken = (await fetch(poll)).status;
    auth.wrongHostToken = (
      await fetch(poll, { headers: { authorization: "Bearer wrong" } })
    ).status;
    try {
      await bridge.execute({ taskId: task.taskId, taskToken: "wrong" }, { type: "observe" });
    } catch {
      auth.wrongTaskTokenRejected = true;
    }
    const pending = bridge.execute(task, { type: "observe" });
    const response = await fetch(poll, {
      headers: { authorization: `Bearer ${host.bearerToken}` },
    });
    const command = (await response.json()) as { id: string; taskId: string };
    auth.authorizedPoll = response.status;
    auth.deliveredTask = command.taskId;
    auth.reply = (
      await fetch(`${host.baseUrl}/v1/messages`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${host.bearerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ id: command.id, ok: true, result: "fixture" }),
      })
    ).status;
    auth.result = await pending;
    bridge.revokeTask(task.taskId);
    try {
      await bridge.execute(task, { type: "observe" });
    } catch {
      auth.revokedTaskRejected = true;
    }
  } finally {
    await bridge.close();
  }
  console.log(JSON.stringify({ rows, bridgeAuthentication: auth }, null, 2));
  const find = (candidate: string, task: string) => {
    const result = rows.find((row) => row.candidate === candidate && row.task === task);
    NodeAssert.ok(result, `Missing ${candidate} ${task}`);
    return result;
  };
  const veto = find("reviewed", "subdomain navigation");
  NodeAssert.equal(veto.error, "INVALID_COMMAND");
  NodeAssert.deepEqual(veto.commands, []);
  NodeAssert.equal(veto.afterUrl, veto.beforeUrl);
  const subdomain = find("nanobrowser", "subdomain navigation");
  NodeAssert.equal((subdomain.value as { ok: boolean }).ok, true);
  NodeAssert.equal(subdomain.afterUrl, "https://sub.example.test/other");
  NodeAssert.ok((subdomain.commands as string[]).includes("Page.navigate"));
  const denied = find("nanobrowser", "disallowed navigation");
  NodeAssert.equal((denied.value as { error: { code: string } }).error.code, "URL_NOT_ALLOWED");
  NodeAssert.deepEqual(denied.commands, []);
  NodeAssert.equal(denied.afterUrl, denied.beforeUrl);
  NodeAssert.deepEqual(auth, {
    noHostToken: 401,
    wrongHostToken: 401,
    wrongTaskTokenRejected: true,
    authorizedPoll: 200,
    deliveredTask: "task",
    reply: 204,
    result: "fixture",
    revokedTaskRejected: true,
  });
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

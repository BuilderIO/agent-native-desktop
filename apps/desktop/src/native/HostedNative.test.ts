import { LABS_ORIGIN } from "@agent-native/shell/appProfile";
import * as NodeEvents from "node:events";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { registerAppSession } from "@agent-native/shell/authPolicy";

const mocks = vi.hoisted(() => ({ guests: [] as any[], call: vi.fn(), close: vi.fn() }));
vi.mock("electron", () => ({
  webContents: { getAllWebContents: () => mocks.guests },
  app: { getPath: () => "/tmp" },
}));
vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(async () => "<key>CFBundleIdentifier</key><string>com.agentnative.app</string>"),
}));
vi.mock("@agent-native/native/computer", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createPidTransport: () => ({ call: mocks.call, close: mocks.close }),
}));
import { createDesktopHostedExecution } from "./HostedNative.ts";

const scope = { environmentId: "env", sessionId: "session", threadId: "thread", runId: "run" };
const capability = "computer.observe@1";
const origin = "https://beta.clips.agent-native.com";
function fixture(appOrigin = origin) {
  const cookies = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    get: () => Promise<any[]>;
  };
  let cookie = "one";
  cookies.get = async () => [
    {
      name: "session",
      domain: new URL(appOrigin).hostname,
      path: "/",
      value: cookie,
      httpOnly: true,
    },
  ];
  let principal = "user";
  const session = {
    cookies,
    fetch: vi.fn(async () => ({
      ok: true,
      text: async () =>
        JSON.stringify({ email: "a@example.test", userId: principal, orgId: "org" }),
    })),
  };
  registerAppSession(session, appOrigin);
  const mainContents = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    getURL: () => string;
  };
  let hash = "#/";
  mainContents.getURL = () => `file:///app/index.html${hash}`;
  let main = { webContents: mainContents, isDestroyed: () => false };
  function attach(attachedSession = session) {
    const guest = new NodeEvents.EventEmitter() as any;
    Object.assign(guest, {
      session: attachedSession,
      hostWebContents: main.webContents,
      isDestroyed: () => false,
      getType: () => "webview",
      getURL: () => appOrigin + "/",
    });
    mocks.guests = [guest];
    mainContents.emit("did-attach-webview", {}, guest);
    return guest;
  }
  const guest = attach();
  const host = createDesktopHostedExecution({
    getWindow: () => main as any,
    resourcesPath: "/tmp/resources",
    stateDir: "/tmp/state",
  });
  const handle = (method: string, input: unknown) =>
    host.handle("provider", method, input, new AbortController().signal) as Promise<any>;
  return {
    host,
    handle,
    guest,
    attach,
    cookies,
    session,
    setHash: (v: string) => {
      hash = v;
    },
    setCookie: (v: string) => {
      cookie = v;
    },
    setPrincipal: (v: string) => {
      principal = v;
    },
    changeMain: () => {
      main = { webContents: new NodeEvents.EventEmitter() as any, isDestroyed: () => false };
    },
    makeSession: () => {
      const next = { ...session, cookies: new NodeEvents.EventEmitter() as typeof cookies };
      next.cookies.get = cookies.get;
      registerAppSession(next, appOrigin);
      return next;
    },
  };
}
beforeEach(() => {
  mocks.guests = [];
  mocks.call.mockReset().mockResolvedValue({
    content: [{ type: "text", text: JSON.stringify({ matches: [{ index: 1 }] }) }],
    isError: false,
  });
  mocks.close.mockReset();
});
it("keeps approval through Settings while denying computer access there", async () => {
  const f = fixture();
  try {
    const resolved = await f.handle("resolve", scope);
    expect(resolved.status).toBe("ok");
    const invocationId = resolved.value.invocationId;
    const pending = await f.handle("request", { invocationId, capability });
    expect(pending.status).toBe("ok");
    f.setHash("#/settings/native");
    mocks.guests = [];
    f.guest.emit("destroyed");
    expect(f.host.list().map((x) => x.id)).toContain(pending.value.id);
    expect((await f.host.decide(pending.value.id, true)).status).toBe("ok");
    await expect(
      f.handle("execute", {
        invocationId,
        capability,
        approvalId: pending.value.id,
        input: { kind: "query", text: "Save" },
      }),
    ).rejects.toThrow("Native target revoked");
    expect(mocks.call).not.toHaveBeenCalled();
    f.attach();
    f.setHash("#/");
    const next = await f.handle("request", { invocationId, capability });
    expect(next.status).toBe("ok");
    expect((await f.host.decide(next.value.id, true)).status).toBe("ok");
    expect(
      (
        await f.handle("execute", {
          invocationId,
          capability,
          approvalId: next.value.id,
          input: { kind: "query", text: "Save" },
        })
      ).status,
    ).toBe("ok");
    expect(mocks.call).toHaveBeenCalledOnce();
  } finally {
    f.host.close();
  }
});
it.each(["cookie", "account", "window"])("revokes the run when the %s changes", async (kind) => {
  const f = fixture();
  try {
    const resolved = await f.handle("resolve", scope);
    const invocationId = resolved.value.invocationId;
    const pending = await f.handle("request", { invocationId, capability });
    expect(pending.status).toBe("ok");
    if (kind === "cookie") {
      f.setCookie("changed");
      f.cookies.emit("changed", {}, { httpOnly: true });
    }
    if (kind === "account") f.setPrincipal("other");
    if (kind === "window") f.changeMain();
    const result = await f.handle("request", { invocationId, capability });
    expect(result.status).not.toBe("ok");
    expect(f.host.list()).toHaveLength(0);
  } finally {
    f.host.close();
  }
});
it("revokes immediately on a different registered session and ignores the old session's cookies", async () => {
  const f = fixture();
  try {
    const first = await f.handle("resolve", scope);
    const pending = await f.handle("request", {
      invocationId: first.value.invocationId,
      capability,
    });
    expect(pending.status).toBe("ok");
    const other = f.makeSession();
    f.attach(other);
    expect(f.host.list()).toHaveLength(0);
    const next = await f.handle("resolve", scope);
    const newPending = await f.handle("request", {
      invocationId: next.value.invocationId,
      capability,
    });
    f.cookies.emit("changed", {}, { httpOnly: true });
    expect(f.host.list().map((entry) => entry.id)).toContain(newPending.value.id);
  } finally {
    f.host.close();
  }
});
it("keeps the latest attached session when an older guest remains visible", async () => {
  const f = fixture();
  try {
    expect((await f.handle("resolve", scope)).value.context.identity.principalId).toBe("user");
    const next = f.makeSession();
    next.fetch = vi.fn(async () => ({
      ok: true,
      text: async () =>
        JSON.stringify({ email: "b@example.test", userId: "new-user", orgId: "org" }),
    }));
    const guest = f.attach(next);
    guest.getURL = () => "about:blank";
    mocks.guests = [f.guest, guest];
    const resolved = await f.handle("resolve", scope);
    expect(resolved.status).toBe("ok");
    expect(resolved.value.context.identity.principalId).toBe("new-user");
    expect(
      (await f.handle("request", { invocationId: resolved.value.invocationId, capability })).status,
    ).toBe("ok");
  } finally {
    f.host.close();
  }
});

it("uses the workspace principal endpoint across Labs app paths and denies a foreign page", async () => {
  const f = fixture(LABS_ORIGIN);
  try {
    for (const path of ["/mail-2", "/calendar-2", "/content-2"]) {
      f.guest.getURL = () => LABS_ORIGIN + path;
      const result = await f.handle("resolve", scope);
      expect(result.status).toBe("ok");
      expect(result.value.context.connection.authority).toBe(LABS_ORIGIN);
      expect(f.session.fetch).toHaveBeenLastCalledWith(
        `${LABS_ORIGIN}/_agent-native/auth/session`,
        expect.any(Object),
      );
    }
    const resolved = await f.handle("resolve", scope);
    const invocationId = resolved.value.invocationId;
    const pending = await f.handle("request", { invocationId, capability });
    expect(pending.status).toBe("ok");
    expect((await f.host.decide(pending.value.id, true)).status).toBe("ok");
    f.guest.getURL = () => "https://foreign.example/";
    await expect(
      f.handle("execute", {
        invocationId,
        capability,
        approvalId: pending.value.id,
        input: { kind: "query", text: "Save" },
      }),
    ).rejects.toThrow("Native target revoked");
    expect(mocks.call).not.toHaveBeenCalled();
  } finally {
    f.host.close();
  }
});

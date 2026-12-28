// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Real local callback, simulated Microsoft endpoints.
import * as NodeNet from "node:net";
import * as NodeCrypto from "node:crypto";
import { expect, it, vi } from "vite-plus/test";
import { createMicrosoftTodoImport } from "./MicrosoftTodoImport.ts";
import { productivityRequestGate } from "./PosthogRequestGate.ts";
import { createLauncherPackages } from "./LauncherPackages.ts";

const graph = "https://graph.microsoft.com/v1.0/me/todo/lists";
const editor = "t3code-dev://super-productivity.artcraft.invalid";
function callback(url: URL) {
  const redirect = new URL(url.searchParams.get("redirect_uri")!);
  expect(redirect.hostname).toBe("127.0.0.1");
  redirect.searchParams.set("state", url.searchParams.get("state")!);
  redirect.searchParams.set("code", "sample");
  return redirect;
}

it("accepts only the editor frame, validates the callback and keeps the Graph grant in the host", async () => {
  const launched = Promise.withResolvers<URL>();
  const requests: { url: string; init: RequestInit }[] = [];
  const todoImport = createMicrosoftTodoImport({
    openExternal: async (url) => {
      launched.resolve(new URL(url));
      return true;
    },
    fetch: async (url, init = {}) => {
      requests.push({ url: String(url), init });
      if (requests.length === 1) return Response.json({ access_token: "fixture-bearer" });
      if (requests.length === 2)
        return Response.json({ value: [{ id: "one=" }], "@odata.nextLink": graph + "?$skip=1" });
      if (requests.length === 3) return Response.json({ value: [] });
      if (requests.length === 4)
        return Response.json({ value: [], "@odata.nextLink": graph + "/one=/tasks?$skip=1" });
      return Response.json({ value: [{ id: "task" }] });
    },
  });
  const packages = createLauncherPackages("", "t3code-dev://app", [], Date.now, { todoImport });
  const url = editor + "/_todo/" + NodeCrypto.randomUUID();
  const start = (from: string) =>
    packages.serve(
      new Request(url, {
        method: "POST",
        headers: productivityRequestGate.stamp({ url, frame: { url: from }, requestHeaders: {} }),
      }),
    );
  try {
    expect((await start("t3code-dev://other.artcraft.invalid")).status).toBe(403);
    const result = start(editor + "/");
    const auth = await launched.promise;
    expect(auth.origin + auth.pathname).toBe(
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    );
    expect(auth.searchParams.get("scope")).toBe("Tasks.Read");
    expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
    const redirect = callback(auth);
    const wrong = new URL(redirect);
    wrong.searchParams.set("state", "wrong");
    expect((await fetch(wrong)).status).toBe(400);
    // Two requests can arrive in one read before the listener finishes closing.
    const page = await new Promise<string>((resolve, reject) => {
      const socket = NodeNet.connect(Number(redirect.port), "127.0.0.1", () => {
        const get = `GET ${redirect.pathname}${redirect.search} HTTP/1.1\r\nHost: ${redirect.host}\r\n\r\n`;
        socket.write(get.repeat(2));
      });
      let text = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        text += chunk;
      });
      socket.on("end", () => resolve(text));
      socket.on("error", reject);
    });
    expect(page.match(/Signed in\./g)).toHaveLength(1);
    const response = await result;
    expect(await response.json()).toEqual({
      lists: [{ id: "one=" }],
      tasksByListId: { "one=": [{ id: "task" }] },
    });
    await expect(fetch(redirect)).rejects.toThrow();
    const body = requests[0]!.init.body as URLSearchParams;
    expect(body.get("redirect_uri")).toBe(auth.searchParams.get("redirect_uri"));
    expect(NodeCrypto.hash("sha256", body.get("code_verifier")!, "base64url")).toBe(
      auth.searchParams.get("code_challenge"),
    );
    expect(requests.slice(1).map((r) => r.url.split("?")[0])).toEqual([
      graph,
      graph,
      graph + "/one%3D/tasks",
      graph + "/one=/tasks",
    ]);
    for (const { init } of requests.slice(1)) {
      expect(init.method ?? "GET").toBe("GET");
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer fixture-bearer");
    }
  } finally {
    todoImport.cancel();
    packages.close();
  }
});

it("stops paging before any unrelated Graph path or off-site URL", async () => {
  for (const next of ["https://example.invalid/", "https://graph.microsoft.com/v1.0/me/messages"]) {
    const request = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ access_token: "sample" }))
      .mockResolvedValueOnce(Response.json({ value: [], "@odata.nextLink": next }));
    const host = createMicrosoftTodoImport({
      fetch: request,
      openExternal: async (url) => (await fetch(callback(new URL(url)))).ok,
    });
    expect((await host.start("test", new AbortController().signal)).ok).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
  }
});

it("blocks overlapping attempts and reports refusal or timeout without an exchange", async () => {
  const request = vi.fn();
  const first = Promise.withResolvers<URL>();
  const second = Promise.withResolvers<URL>();
  const host = createMicrosoftTodoImport({
    fetch: request,
    openExternal: async (url) => {
      (firstDone ? second : first).resolve(new URL(url));
      return true;
    },
  });
  let firstDone = false;
  const owner = new AbortController();
  const a = host.start("a", owner.signal);
  const stale = callback(await first.promise);
  firstDone = true;
  expect((await host.start("duplicate", owner.signal)).status).toBe(409);
  host.cancel("a");
  const b = host.start("b", owner.signal);
  const current = callback(await second.promise);
  expect(await (await a).text()).toContain("cancelled");
  await expect(fetch(stale)).rejects.toThrow();
  host.cancel("a");
  current.searchParams.delete("code");
  current.searchParams.set("error", "access_denied");
  await fetch(current);
  expect(await (await b).text()).toContain("Microsoft didn't accept");
  const c = host.start("c", owner.signal);
  host.cancel("c");
  expect(await (await c).text()).toContain("cancelled");
  const stalled = createMicrosoftTodoImport({
    timeoutMs: 100,
    fetch: request,
    openExternal: async () => true,
  });
  expect(await (await stalled.start("d", owner.signal)).text()).toContain("timed out");
  expect(request).not.toHaveBeenCalled();
});

it("reports a timeout while reading tasks without returning partial lists", async () => {
  const host = createMicrosoftTodoImport({
    timeoutMs: 250,
    openExternal: async (url) => (await fetch(callback(new URL(url)))).ok,
    fetch: async (url, init) => {
      if (String(url).endsWith("/token")) return Response.json({ access_token: "sample" });
      if (String(url) === graph) return Response.json({ value: [{ id: "one" }] });
      return new Promise<Response>((_, reject) =>
        init!.signal!.addEventListener("abort", () => reject(new Error("timeout"))),
      );
    },
  });
  const response = await host.start("read", new AbortController().signal);
  expect(await response.json()).toEqual({
    error: "The Microsoft To Do import timed out. Try again.",
  });
});

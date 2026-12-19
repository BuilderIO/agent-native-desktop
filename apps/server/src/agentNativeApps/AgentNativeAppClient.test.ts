import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  REQUEST_TIMEOUT_MS,
  callAppTool,
  describeApp,
  isLabsEdgeBlock,
  mcpUrlFor,
  pollDeviceAuthorization,
  startDeviceAuthorization,
  unreachableMessage,
} from "./AgentNativeAppClient.ts";

const MCP = "https://labs.agent-native.com/decks-2/mcp";

beforeEach(() => vi.stubEnv("AGENT_NATIVE_DESKTOP_SMOKE", "0"));

function fakeFetch(
  respond: (url: string, body: Record<string, unknown>) => Response,
): (input: string, init?: RequestInit) => Promise<Response> {
  return async (input, init) =>
    respond(input, init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {});
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("mcpUrlFor", () => {
  it("appends /mcp under the app's base path", () => {
    expect(mcpUrlFor("https://labs.agent-native.com/decks-2")).toBe(MCP);
    expect(mcpUrlFor("https://labs.agent-native.com/decks-2/")).toBe(MCP);
    expect(mcpUrlFor("https://labs.agent-native.com/mail-2")).toBe(
      "https://labs.agent-native.com/mail-2/mcp",
    );
  });
});

describe("device authorization", () => {
  it("refuses live Labs sign-in calls in desktop smoke mode", async () => {
    vi.stubEnv("AGENT_NATIVE_DESKTOP_SMOKE", "1");
    const fetch = vi.fn(async () => json({}));
    await expect(startDeviceAuthorization(MCP, fetch)).rejects.toMatchObject({ kind: "forbidden" });
    await expect(pollDeviceAuthorization(MCP, "d", fetch)).rejects.toMatchObject({
      kind: "forbidden",
    });
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
  it("refuses redirects for smoke sign-in start and poll", async () => {
    vi.stubEnv("AGENT_NATIVE_DESKTOP_SMOKE", "1");
    const loopbackMcp = "http://127.0.0.1:4173/mcp";
    const requests: RequestInit[] = [];
    const fetch = async (_url: string, init?: RequestInit) => {
      requests.push(init ?? {});
      return json({ device_code: "d", verification_uri_complete: `${loopbackMcp}/connect` });
    };
    await startDeviceAuthorization(loopbackMcp, fetch);
    await pollDeviceAuthorization(loopbackMcp, "d", fetch);
    expect(requests.map((request) => request.redirect)).toEqual(["error", "error"]);
    vi.unstubAllEnvs();
  });
  it("refuses an approval page on another origin", async () => {
    const fetch = fakeFetch(() =>
      json({ device_code: "d", verification_uri_complete: "https://evil.test/mcp/connect?x=1" }),
    );
    await expect(startDeviceAuthorization(MCP, fetch)).rejects.toMatchObject({ kind: "protocol" });
  });

  it("turns an approved token into a bearer header, and a local owner header into headers", async () => {
    const token = await pollDeviceAuthorization(
      MCP,
      "d",
      fakeFetch(() => json({ status: "approved", token: "signed" })),
    );
    expect(token).toEqual({
      status: "approved",
      connection: { mcpUrl: MCP, headers: { Authorization: "Bearer signed" } },
    });
    const local = await pollDeviceAuthorization(
      MCP,
      "d",
      fakeFetch(() =>
        json({
          status: "approved",
          token: "",
          mcpServerEntry: { headers: { "X-Agent-Native-Owner-Email": "dev@local.test" } },
        }),
      ),
    );
    expect(local).toMatchObject({
      status: "approved",
      connection: { headers: { "X-Agent-Native-Owner-Email": "dev@local.test" } },
    });
  });

  it("does not report an approval that carries no credential as connected", async () => {
    const result = await pollDeviceAuthorization(
      MCP,
      "d",
      fakeFetch(() => json({ status: "approved", token: "" })),
    );
    expect(result.status).toBe("failed");
  });
});

describe("Labs edge block classification", () => {
  // The standing rule names the signal set, so it is pinned here rather than left to a regex: the
  // platform's page has no app build header, and an app's refusal always has one.
  const labs = "https://labs.agent-native.com/mail-2/mcp";
  const headers = (extra: Record<string, string> = {}) =>
    new Headers({ server: "Netlify", "content-type": "text/html", ...extra });

  it("treats the platform's headerless HTML 403 as transient", () => {
    expect(isLabsEdgeBlock(labs, 403, headers())).toBe(true);
  });

  it("never treats an app refusal as transient, whatever the body looks like", () => {
    expect(isLabsEdgeBlock(labs, 403, headers({ "x-agent-native-build-sha": "abc" }))).toBe(false);
  });

  it("only applies to Labs, to 403, and to HTML", () => {
    expect(isLabsEdgeBlock("https://outside.example/mcp", 403, headers())).toBe(false);
    expect(isLabsEdgeBlock(labs, 401, headers())).toBe(false);
    expect(
      isLabsEdgeBlock(
        labs,
        403,
        new Headers({ server: "Netlify", "content-type": "application/json" }),
      ),
    ).toBe(false);
    expect(isLabsEdgeBlock(labs, 403, new Headers({ "content-type": "text/html" }))).toBe(false);
  });
});

describe("app calls", () => {
  const connection = { mcpUrl: MCP, headers: { Authorization: "Bearer t" } };

  it("reads a JSON-RPC reply sent as an event stream", async () => {
    const fetch = fakeFetch((_url, body) =>
      body.method === "initialize"
        ? new Response(
            `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { instructions: "Use create-deck." } })}\n\n`,
            { headers: { "content-type": "text/event-stream" } },
          )
        : json({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "create-deck" }, { bad: 1 }] } }),
    );
    expect(await describeApp(connection, fetch)).toEqual({
      instructions: "Use create-deck.",
      tools: [{ name: "create-deck" }],
    });
  });

  it("uses 30s for calls and 10s for catalog requests, and reports the applied wait", async () => {
    const controller = new AbortController();
    using timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    const fetch = fakeFetch((_url, body) =>
      json({ result: body.method === "tools/list" ? { tools: [] } : {} }),
    );
    await describeApp(connection, fetch);
    expect(timeout.mock.calls).toEqual([[10_000], [10_000]]);
    await callAppTool(connection, "create-deck", {}, fetch);
    expect(timeout.mock.calls.at(-1)).toEqual([30_000]);
    for (const [run, seconds] of [
      [describeApp.bind(null, connection), 10],
      [callAppTool.bind(null, connection, "create-deck", {}), 30],
    ] as const) {
      const deadline = new AbortController();
      timeout.mockReturnValueOnce(deadline.signal);
      await expect(
        run(
          async (_url, init) =>
            new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
              deadline.abort(new DOMException("deadline", "TimeoutError"));
            }),
        ),
      ).rejects.toMatchObject({
        kind: "unavailable",
        outcomeUnknown: true,
        message: `The app did not answer within ${seconds}s.`,
      });
    }
    await expect(
      callAppTool(connection, "create-deck", {}, async () => {
        throw new TypeError("fetch failed");
      }),
    ).rejects.toMatchObject({ outcomeUnknown: true, message: "fetch failed" });
    await expect(
      callAppTool(
        connection,
        "create-deck",
        {},
        async () =>
          new Response(
            new ReadableStream({
              start(stream) {
                stream.error(new TypeError("connection dropped"));
              },
            }),
          ),
      ),
    ).rejects.toMatchObject({ outcomeUnknown: true, message: "connection dropped" });
    const cancelled = AbortSignal.abort(new DOMException("cancelled", "AbortError"));
    await expect(
      callAppTool(connection, "create-deck", {}, fetch, cancelled),
    ).rejects.toMatchObject({
      outcomeUnknown: false,
      message: "The request to the app was cancelled after 30s.",
    });
  });

  it.each([
    ["truncated JSON", () => new Response('{"result":')],
    ["empty success", () => new Response(null, { status: 204 })],
    [
      "empty SSE",
      () => new Response(": ping", { headers: { "content-type": "text/event-stream" } }),
    ],
    ["gateway timeout", () => new Response(null, { status: 504 })],
    ["null result", () => json({ result: null })],
  ] as const)("keeps an inverse with %s in doubt", async (_name, reply) => {
    await expect(
      callAppTool(connection, "update-events", {}, fakeFetch(reply)),
    ).rejects.toMatchObject({
      outcomeUnknown: true,
    });
  });

  it("keeps a 403 denial distinct from an expired credential without retrying", async () => {
    let requests = 0;
    await expect(
      callAppTool(
        connection,
        "list-decks",
        {},
        fakeFetch(() => {
          requests += 1;
          return json({}, 403);
        }),
      ),
    ).rejects.toMatchObject({ kind: "forbidden", message: expect.stringContaining("403") });
    expect(requests).toBe(1);
  });

  it("retries a Labs edge-protection 403 before reporting an app answer", async () => {
    vi.useFakeTimers();
    try {
      let requests = 0;
      const pending = callAppTool(
        { ...connection, mcpUrl: "https://labs.agent-native.com/mail-2/mcp" },
        "list-decks",
        {},
        async () => {
          requests += 1;
          if (requests === 1)
            return new Response("<html><body>Netlify: request blocked</body></html>", {
              status: 403,
              headers: { server: "Netlify", "content-type": "text/html" },
            });
          return json({
            jsonrpc: "2.0",
            id: 1,
            result: { content: [{ type: "text", text: "ok" }] },
          });
        },
      ).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await vi.advanceTimersByTimeAsync(3000);
      expect(await pending).toEqual({ value: { isError: false, text: "ok" } });
      expect(requests).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry a Labs app's explicit 403 denial", async () => {
    let requests = 0;
    await expect(
      callAppTool(
        { ...connection, mcpUrl: "https://labs.agent-native.com/mail-2/mcp" },
        "list-decks",
        {},
        async () => {
          requests += 1;
          return new Response("denied", {
            status: 403,
            headers: {
              server: "Netlify",
              "content-type": "text/html",
              "x-agent-native-build-sha": "test-build",
            },
          });
        },
      ),
    ).rejects.toMatchObject({ kind: "forbidden" });
    expect(requests).toBe(1);
  });

  it("stops a retry when its caller cancels", async () => {
    const controller = new AbortController();
    let requests = 0;
    const operation = callAppTool(
      { ...connection, mcpUrl: "https://labs.agent-native.com/mail-2/mcp" },
      "list-decks",
      {},
      async () => {
        requests += 1;
        queueMicrotask(() => controller.abort());
        return new Response("<html><body>Netlify: request blocked</body></html>", {
          status: 403,
          headers: { server: "Netlify", "content-type": "text/html" },
        });
      },
      controller.signal,
    );
    await expect(operation).rejects.toBeDefined();
    expect(requests).toBe(1);
  });

  // RETIRED IN THE OPEN: this case used to assert this headerless page is never retried, when the
  // classifier guessed from body prose. The standing rule names the fingerprint, so it is now
  // transient; the next two cases differ only by the app build header.
  it("retries a Labs edge page that carries no app header, then names the edge rather than the app", async () => {
    vi.useFakeTimers();
    try {
      let requests = 0;
      const pending = callAppTool(
        { ...connection, mcpUrl: "https://labs.agent-native.com/mail-2/mcp" },
        "list-decks",
        {},
        async () => {
          requests += 1;
          return new Response("<html>Access denied: admins only. Hosted on Netlify.</html>", {
            status: 403,
            headers: { server: "Netlify", "content-type": "text/html" },
          });
        },
      ).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await vi.advanceTimersByTimeAsync(20_000);
      const settled = await pending;
      // One initial attempt plus the four allowed retries, then a typed failure that blames the
      // platform: never `forbidden`, because that tells the agent the app refused and it stops.
      expect(requests).toBe(5);
      expect(settled).toMatchObject({ error: { kind: "unavailable" } });
      expect((settled as { error: { message: string } }).error.message).toContain("Labs edge");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps blaming the edge when a retry is still in flight at the deadline", async () => {
    // The deadline covers the whole rpc, not each attempt, so a retry can be cut off mid-request.
    // That failure is the edge's, and reporting it as "the app did not answer" would send the agent
    // after the wrong thing - which is the class of confusion this whole change exists to remove.
    const controller = new AbortController();
    using _timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    vi.useFakeTimers();
    try {
      let requests = 0;
      const pending = callAppTool(
        { ...connection, mcpUrl: "https://labs.agent-native.com/mail-2/mcp" },
        "list-decks",
        {},
        async (_url, init) => {
          requests += 1;
          if (requests === 1)
            return new Response("<html>blocked</html>", {
              status: 403,
              headers: { server: "Netlify", "content-type": "text/html" },
            });
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
            controller.abort(new DOMException("deadline", "TimeoutError"));
          });
        },
      ).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await vi.advanceTimersByTimeAsync(15_000);
      const settled = await pending;
      expect(requests).toBe(2);
      expect(settled).toMatchObject({ error: { kind: "unavailable", outcomeUnknown: true } });
      expect((settled as { error: { message: string } }).error.message).toContain("Labs edge");
    } finally {
      vi.useRealTimers();
    }
  });

  it("never retries the same page once the app's own build header is on it", async () => {
    let requests = 0;
    await expect(
      callAppTool(
        { ...connection, mcpUrl: "https://labs.agent-native.com/mail-2/mcp" },
        "list-decks",
        {},
        async () => {
          requests += 1;
          return new Response("<html>Access denied: admins only. Hosted on Netlify.</html>", {
            status: 403,
            headers: {
              server: "Netlify",
              "content-type": "text/html",
              "x-agent-native-build-sha": "test-build",
            },
          });
        },
      ),
    ).rejects.toMatchObject({ kind: "forbidden" });
    expect(requests).toBe(1);
  });

  it("marks a revoked credential unauthorized and keeps tool errors as results", async () => {
    await expect(
      callAppTool(
        connection,
        "list-decks",
        {},
        fakeFetch(() => json({}, 401)),
      ),
    ).rejects.toMatchObject({ kind: "unauthorized" });
    const failed = await callAppTool(
      connection,
      "create-deck",
      { title: 1 },
      fakeFetch(() =>
        json({
          jsonrpc: "2.0",
          id: 1,
          result: { isError: true, content: [{ type: "text", text: "title: expected string" }] },
        }),
      ),
    );
    expect(failed).toEqual({ isError: true, text: "title: expected string" });
    for (const expiresAt of [1_800_000_000_000, undefined, "1800000000000"]) {
      const approval = { url: `${MCP}/approvals/test`, actionName: "create-deck" };
      const held = await callAppTool(
        connection,
        "create-deck",
        {},
        fakeFetch(() =>
          json({
            jsonrpc: "2.0",
            id: 1,
            result: {
              isError: true,
              _meta: { "agent-native/approvalReview": { ...approval, expiresAt } },
            },
          }),
        ),
      );
      expect(held.approval).toEqual({
        ...approval,
        ...(typeof expiresAt === "number" ? { expiresAt } : {}),
      });
    }
  });
});

describe("unreachableMessage", () => {
  // Node's own abort text ("The operation was aborted due to timeout") names neither the app nor the
  // wait, and the agent turned that into "temporary error" for Steve (M5). The wait is the part a
  // person can act on, so it is spelled out.
  it("says how long a stalled app was given", () => {
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    expect(unreachableMessage(timeout)).toBe(
      `The app did not answer within ${REQUEST_TIMEOUT_MS / 1000}s.`,
    );
    expect(unreachableMessage(timeout, 30_000)).toBe("The app did not answer within 30s.");
  });

  it("says a cancelled request was cancelled", () => {
    const aborted = new Error("This operation was aborted");
    aborted.name = "AbortError";
    expect(unreachableMessage(aborted)).toBe(
      `The request to the app was cancelled after ${REQUEST_TIMEOUT_MS / 1000}s.`,
    );
    expect(unreachableMessage(aborted, 30_000)).toBe(
      "The request to the app was cancelled after 30s.",
    );
  });

  it("keeps a real cause's own words", () => {
    expect(unreachableMessage(new Error("connect ECONNREFUSED 127.0.0.1:443"))).toBe(
      "connect ECONNREFUSED 127.0.0.1:443",
    );
  });

  it("still says something true when the cause is not an error at all", () => {
    expect(unreachableMessage(undefined)).toBe("The app could not be reached.");
    expect(unreachableMessage("boom")).toBe("The app could not be reached.");
  });
});

describe("turn grants", () => {
  it("attaches a grant only to tools/call and leaves the connection unchanged", async () => {
    const connection = { mcpUrl: MCP, headers: { Authorization: "Bearer device" } };
    const requests: Array<{ method: string; headers: Headers }> = [];
    const fetch = async (_url: string, init?: RequestInit) => {
      const { method } = JSON.parse(String(init?.body));
      requests.push({ method, headers: new Headers(init?.headers) });
      return json({ result: method === "tools/list" ? { tools: [] } : { content: [] } });
    };
    await describeApp(connection, fetch);
    await callAppTool(connection, "read", {}, fetch, undefined, "private-grant", async () => true);
    await callAppTool(connection, "read", {}, fetch);
    expect(requests.map(({ headers }) => headers.get("x-agent-native-turn-grant"))).toEqual([
      null,
      null,
      "private-grant",
      null,
    ]);
    expect(connection.headers).toEqual({ Authorization: "Bearer device" });
  });

  it.each([301, 302, 303, 307, 308])(
    "rejects granted redirects without following or retrying (%s)",
    async (status) => {
      const grant = "private-grant";
      const connection = { mcpUrl: MCP, headers: {} };
      const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
        expect(init?.redirect).toBe("error");
        throw new TypeError(`redirect refused ${grant}`);
      });
      const failure = await callAppTool(
        connection,
        "read",
        {},
        fetch,
        undefined,
        grant,
        async () => true,
      ).catch((error: unknown) => error);
      expect(failure).toMatchObject({
        kind: "unavailable",
        message: "redirect refused [redacted]",
      });
      expect(JSON.stringify(failure)).not.toContain(grant);
      expect(fetch).toHaveBeenCalledTimes(1);
      const manual = vi.fn(
        async () =>
          new Response(null, {
            status,
            headers: { location: `https://other.example/${grant}` },
          }),
      );
      await expect(
        callAppTool(connection, "read", {}, manual, undefined, grant, async () => true),
      ).rejects.toMatchObject({ kind: "unavailable", message: `The app returned HTTP ${status}.` });
      expect(manual).toHaveBeenCalledTimes(1);
    },
  );

  it("revalidates before the first request and every edge retry without reminting", async () => {
    vi.useFakeTimers();
    try {
      for (const initiallyValid of [true, false]) {
        let valid = initiallyValid;
        const isValid = vi.fn(async () => valid);
        const headers: Array<string | null> = [];
        const pending = callAppTool(
          { mcpUrl: MCP, headers: {} },
          "read",
          {},
          async (_url, init) => {
            headers.push(new Headers(init?.headers).get("x-agent-native-turn-grant"));
            valid = false;
            return headers.length === 1
              ? new Response("edge", {
                  status: 403,
                  headers: { server: "Netlify", "content-type": "text/html" },
                })
              : json({ result: { content: [{ type: "text", text: "private-grant" }] } });
          },
          undefined,
          "private-grant",
          isValid,
        );
        await vi.advanceTimersByTimeAsync(3000);
        expect(await pending).toEqual({ isError: false, text: "[redacted]" });
        expect(headers).toEqual([initiallyValid ? "private-grant" : null, null]);
        expect(isValid).toHaveBeenCalledTimes(2);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends the headerless call when validation exceeds its deadline", async () => {
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout;
    using _timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => (ms === 500 ? deadline.signal : timeout(ms)));
    const started = Promise.withResolvers<void>();
    const headers: Array<string | null> = [];
    const pending = callAppTool(
      { mcpUrl: MCP, headers: {} },
      "read",
      {},
      async (_url, init) => {
        headers.push(new Headers(init?.headers).get("x-agent-native-turn-grant"));
        return json({ result: { content: [] } });
      },
      undefined,
      "private-grant",
      () => {
        started.resolve();
        return new Promise<boolean>(() => {});
      },
    );
    await started.promise;
    deadline.abort();
    expect(await pending).toEqual({ isError: false, text: "" });
    expect(headers).toEqual([null]);
  });

  it("races a stalled validation against cancellation", async () => {
    const controller = new AbortController();
    let started!: () => void;
    const validating = new Promise<void>((resolve) => {
      started = resolve;
    });
    const fetch = vi.fn(async () => json({ result: { content: [] } }));
    const pending = callAppTool(
      { mcpUrl: MCP, headers: {} },
      "read",
      {},
      fetch,
      controller.signal,
      "private-grant",
      () => {
        started();
        return new Promise<boolean>(() => {});
      },
    );
    const result = pending.catch((error: unknown) => error);
    await validating;
    controller.abort();
    expect(await result).toMatchObject({ kind: "unavailable" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never surfaces a reflected grant in errors or successful tool output", async () => {
    const connection = { mcpUrl: MCP, headers: {} };
    const grant = "private-grant";
    const protocolFailure = await callAppTool(
      connection,
      "read",
      {},
      fakeFetch(() =>
        json({
          error: { message: `paused ${grant}` },
        }),
      ),
      undefined,
      grant,
      async () => true,
    ).catch((error: unknown) => error);
    expect(protocolFailure).toMatchObject({
      message: "paused [redacted]",
    });
    expect(JSON.stringify(protocolFailure)).not.toContain(grant);
    const transportFailure = await callAppTool(
      connection,
      "read",
      {},
      async () => {
        throw new Error(`failed ${grant}`);
      },
      undefined,
      grant,
      async () => true,
    ).catch((error: unknown) => error);
    expect(transportFailure).toMatchObject({ message: "failed [redacted]" });
    expect(JSON.stringify(transportFailure)).not.toContain(grant);
    const result = await callAppTool(
      connection,
      "read",
      {},
      fakeFetch(() =>
        json({
          result: {
            isError: true,
            content: [{ type: "text", text: `google_calendar_paused ${grant}` }],
            structuredContent: { [grant]: { reflected: grant } },
          },
        }),
      ),
      undefined,
      grant,
      async () => true,
    );
    expect(JSON.stringify(result)).not.toContain(grant);
    expect(result.text).toBe("google_calendar_paused [redacted]");
  });
});

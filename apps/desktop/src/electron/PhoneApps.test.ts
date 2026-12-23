// oxlint-disable effecttsgo/node-builtin-import -- Exercise the actual private listener without opening a network port.
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import * as NodeHttp from "node:http";
import { expect, it } from "vite-plus/test";
import { createPosthogHost } from "./PosthogHost.ts";
import { createPosthogRequestGate } from "./PosthogRequestGate.ts";
import { createPhoneApps } from "./PhoneApps.ts";

async function transfer(channel: string, digest = Buffer.alloc(32)) {
  const socket = NodeNet.createConnection("/tmp/an-phone-" + channel + "/files");
  socket.write(Buffer.concat([Buffer.from([1]), digest]));
  const chunks: Buffer[] = [];
  for await (const chunk of socket) chunks.push(chunk);
  return Buffer.concat(chunks);
}

it("serves only the selected site's public output over its private socket", async () => {
  const channel = NodeCrypto.randomBytes(20).toString("hex");
  const input = { id: "excalidraw", version: "kept", channel };
  const phone = createPhoneApps(
    async () => [],
    async () => ({
      files: new Map([
        ["index.html", Buffer.from("saved")],
        ["assets/app.js", Buffer.from("chunk")],
        ["assets/app.js.map", Buffer.from("source")],
        [".env", Buffer.from("private")],
      ]),
    }),
  );
  const get = (path: string, host = "t3lo.test:8123") =>
    new Promise<[number | undefined, string]>((resolve, reject) => {
      const req = NodeHttp.get(
        { socketPath: "/tmp/an-phone-" + channel + "/app", path, headers: { host }, agent: false },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (data) => {
            body += data;
          });
          res.on("end", () => resolve([res.statusCode, body]));
        },
      );
      req.on("error", reject);
    });
  try {
    await expect(phone.open({ ...input, channel: "../other" })).rejects.toThrow("unavailable");
    await phone.open(input);
    expect(await get("/")).toEqual([200, "saved"]);
    const archive = await transfer(channel);
    expect(archive.readUInt32BE()).toBe(archive.length - 4);
    const offset = 8 + archive.readUInt32BE(4);
    expect(JSON.parse(archive.subarray(8, offset).toString())).toMatchObject({
      id: input.id,
      version: input.version,
      policy: "static",
      files: [
        {
          path: "index.html",
          size: 5,
          mime: "text/html",
          sha256: NodeCrypto.hash("sha256", "saved"),
        },
        { path: "assets/app.js", size: 5, sha256: NodeCrypto.hash("sha256", "chunk") },
      ],
    });
    expect(archive.subarray(offset).toString()).toBe("savedchunk");
    const kept = Buffer.from(archive.subarray(4));
    const digest = () => NodeCrypto.createHash("sha256").update(kept).digest();
    expect(await transfer(channel, digest())).toEqual(Buffer.alloc(4));
    kept[kept.length - 1] = kept.at(-1)! ^ 1;
    expect(await transfer(channel, digest())).toEqual(archive);
    expect(await get("/files")).toEqual([404, ""]);
    expect(await get("/assets/app.js")).toEqual([200, "chunk"]);
    expect(await get("/", "other.test:8123")).toEqual([403, ""]);
    for (const name of ["/assets/app.js.map", "/%2eenv", "/api/auth/session", "/ws"])
      expect(await get(name)).toEqual([404, ""]);
  } finally {
    phone.dispose();
  }
  await expect(get("/")).rejects.toThrow();
  await expect(transfer(channel)).rejects.toThrow();
});

it("loads a saved PostHog dashboard and queries on the Mac without giving the phone account controls", async () => {
  const channel = NodeCrypto.randomBytes(20).toString("hex");
  const upstream: string[] = [];
  const unexpected = (): never => {
    throw new Error("Unexpected account change");
  };
  const host = createPosthogHost(
    {
      status: async () => ({ signedIn: "us", pending: null, error: null }),
      bearer: async () => ({ region: "us", host: "https://us.example.test", token: "fixture" }),
      available: async () => true,
      cancel: unexpected,
      close: unexpected,
      start: unexpected,
      logout: unexpected,
    },
    {
      gate: createPosthogRequestGate(),
      fetch: (async (url, init) => {
        upstream.push(String(url));
        return new Headers(init?.headers).get("authorization") === "Bearer fixture"
          ? Response.json({ ok: true })
          : new Response(null, { status: 401 });
      }) as typeof fetch,
    },
  );
  const phone = createPhoneApps(
    async () => [],
    async () => ({
      files: new Map([
        ["index.html", Buffer.from("saved dashboard")],
        ["app.js", Buffer.from("chunk")],
      ]),
      posthog: host.phone,
    }),
  );
  const request = (path: string, method = "GET", origin = "http://t3lo.test:8123") =>
    new Promise<[number | undefined, string]>((resolve, reject) => {
      const req = NodeHttp.request(
        {
          socketPath: "/tmp/an-phone-" + channel + "/app",
          path,
          method,
          headers: { host: "t3lo.test:8123", origin },
          agent: false,
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (data) => {
            body += data;
          });
          res.on("end", () => resolve([res.statusCode, body]));
        },
      );
      req.on("error", reject);
      req.end(method === "POST" ? "{}" : undefined);
    });
  try {
    await phone.open({ id: "posthog", version: "kept", channel });
    await expect(transfer(channel)).rejects.toThrow();
    expect(await request("/project/42/dashboard/2")).toEqual([200, "saved dashboard"]);
    expect(await request("/static/app.js")).toEqual([200, "chunk"]);
    expect((await request("/agent-native-config.js"))[1]).toContain('"signedIn":"us"');
    expect(await request("/api/users/@me/")).toEqual([200, '{"ok":true}']);
    expect(await request("/api/environments/42/query/", "POST")).toEqual([200, '{"ok":true}']);
    expect((await request("/api/users/@me/", "GET", "https://other.test"))[0]).toBe(403);
    for (const path of [
      "/api/projects/42/dashboards/",
      "/agent-native/posthog/auth/logout",
      "/api/projects/42%2Fother/query/",
    ])
      expect((await request(path, "POST"))[0]).toBe(403);
    expect((await request("/api/projects/42/", "DELETE"))[0]).toBe(405);
    expect(upstream).toEqual([
      "https://us.example.test/api/users/@me/",
      "https://us.example.test/api/environments/42/query/",
    ]);
  } finally {
    phone.dispose();
  }
});

it("frees each launch the phone closes, so reopening never runs out", async () => {
  let released = 0;
  const phone = createPhoneApps(
    async () => [],
    async () => ({
      files: new Map([["index.html", Buffer.from("saved")]]),
      guest: {
        port: 1,
        bearer: "fixture",
        ended: new Promise<never>(() => {}),
        release: () => released++,
      },
    }),
  );
  try {
    for (let n = 0; n < 17; n++) {
      const channel = NodeCrypto.randomBytes(20).toString("hex");
      await phone.open({ id: "t3", version: "kept", channel });
      phone.close(channel);
    }
    expect(released).toBe(17);
  } finally {
    phone.dispose();
  }
});

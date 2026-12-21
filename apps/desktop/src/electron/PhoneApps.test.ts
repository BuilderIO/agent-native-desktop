// @effect-diagnostics nodeBuiltinImport:off -- Exercise the actual private listener without opening a network port.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import { expect, it } from "vite-plus/test";
import { createPhoneApps } from "./PhoneApps.ts";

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
    expect(await get("/assets/app.js")).toEqual([200, "chunk"]);
    expect(await get("/", "other.test:8123")).toEqual([403, ""]);
    for (const name of ["/assets/app.js.map", "/%2eenv", "/api/auth/session", "/ws"])
      expect(await get(name)).toEqual([404, ""]);
  } finally {
    phone.dispose();
  }
  await expect(get("/")).rejects.toThrow();
});

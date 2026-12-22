// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Plain loopback requests stand in for the browser.
import * as NodeHttp from "node:http";

import { describe, expect, it } from "vite-plus/test";

import { buildBuilderCliAuthUrl, startBuilderCallbackListener } from "./connectCallback.ts";

describe("buildBuilderCliAuthUrl", () => {
  it("sends Builder's sign-in page the loopback address to return to", () => {
    const url = new URL(
      buildBuilderCliAuthUrl({ callbackUrl: "http://127.0.0.1:4000/builder/callback/n" }),
    );
    expect(`${url.origin}${url.pathname}`).toBe("https://builder.io/cli-auth");
    expect(url.searchParams.get("redirect_url")).toBe("http://127.0.0.1:4000/builder/callback/n");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("cli")).toBe("true");
  });
});

describe("startBuilderCallbackListener", () => {
  it("settles with the key from the one redirect that carries its nonce", async () => {
    const listener = await startBuilderCallbackListener({ state: "nonce-1", timeoutMs: 5_000 });
    const wrong = await fetch(listener.callbackUrl.replace("nonce-1", "other"));
    expect(wrong.status).toBe(400);
    const missing = await fetch(listener.callbackUrl);
    expect(missing.status).toBe(400);
    const ok = await fetch(`${listener.callbackUrl}?p-key=bpk-test-key`);
    expect(ok.status).toBe(200);
    await expect(listener.privateKey).resolves.toBe("bpk-test-key");
    listener.close();
  });

  it("refuses requests addressed to any other host name", async () => {
    const listener = await startBuilderCallbackListener({ state: "nonce-2", timeoutMs: 5_000 });
    const url = new URL(`${listener.callbackUrl}?p-key=bpk-test-key`);
    const status = await new Promise<number>((resolve, reject) => {
      NodeHttp.get(
        {
          host: url.hostname,
          port: url.port,
          path: `${url.pathname}${url.search}`,
          headers: { host: "evil.example" },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      ).on("error", reject);
    });
    expect(status).toBe(403);
    listener.close();
    await expect(listener.privateKey).rejects.toThrow("cancelled");
  });

  it("rejects when closed before the redirect arrives", async () => {
    const listener = await startBuilderCallbackListener({ state: "nonce-3", timeoutMs: 5_000 });
    listener.close();
    await expect(listener.privateKey).rejects.toThrow("cancelled");
  });

  it("rejects when the wait times out", async () => {
    const listener = await startBuilderCallbackListener({ state: "nonce-4", timeoutMs: 20 });
    await expect(listener.privateKey).rejects.toThrow("Timed out");
  });
});

import { describe, it, expect } from "vitest";
import { createChromeClient, ChromeClientError } from "./client.ts";
import * as NodeURL from "node:url";
const fixture = NodeURL.fileURLToPath(new URL("./fake-server.mjs", import.meta.url));
describe("Chrome stdio client", () => {
  it("initializes, lists tools and reads a page", async () => {
    const client = createChromeClient({ executable: process.execPath, args: [fixture] });
    expect(await client.listTools()).toContain("take_snapshot");
    expect(await client.call("take_snapshot", {}, new AbortController().signal)).toEqual({
      content: [{ type: "text", text: "page" }],
    });
    client.close();
  });
  it("cancels requests and reports child exit as a typed failure", async () => {
    const client = createChromeClient({ executable: process.execPath, args: [fixture] });
    const abort = new AbortController();
    const pending = client.call("wait", {}, abort.signal);
    await client.listTools();
    abort.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    client.close();
    const exiting = createChromeClient({ executable: process.execPath, args: [fixture] });
    await expect(exiting.call("exit", {}, new AbortController().signal)).rejects.toBeInstanceOf(
      ChromeClientError,
    );
    exiting.close();
  });
});

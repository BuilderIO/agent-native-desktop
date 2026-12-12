// @effect-diagnostics nodeBuiltinImport:off -- Exercise persisted checks across launcher restarts.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createT3Updates } from "./T3Updates.ts";

vi.mock("./T3Host.ts", () => ({ version: "0.1.16-nightly.20261212.6106" }));

const now = 1_800_000_000_000;
const day = 86_400_000;
const release = (tag: string) => ({
  tag_name: "v" + tag,
  draft: false,
  prerelease: tag.includes("-"),
});

async function fixture() {
  const root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-check-"));
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", request);
  const time = vi.spyOn(Date, "now").mockReturnValue(now);
  return {
    time,
    request,
    updates: createT3Updates(root.path),
    restart: () => createT3Updates(root.path),
    async [Symbol.asyncDispose]() {
      time.mockRestore();
      vi.unstubAllGlobals();
      await root.remove();
    },
  };
}

it("coalesces checks while keeping status and settings responsive", async () => {
  await using test = await fixture();
  const response = Promise.withResolvers<Response>();
  test.request.mockReturnValueOnce(response.promise);
  test.updates.onOpen();
  expect(await test.updates.status()).toEqual({
    checkedAt: 0,
    available: null,
    schedule: "weekly",
  });
  expect(test.request).toHaveBeenCalledTimes(1);
  const result = test.updates.check();
  await test.updates.setSchedule("manual");
  response.resolve(
    Response.json([
      release("0.1.16"),
      release("0.1.17-nightly.20261212.9999"),
      release("0.1.17-nightly.20261212.10000"),
      release("1.0.0-preview.20261212.1"),
      { ...release("2.0.0"), draft: true },
    ]),
  );
  const expected = {
    checkedAt: now,
    available: "0.1.17-nightly.20261212.10000",
    schedule: "manual",
  };
  expect(await result).toEqual(expected);
  test.time.mockReturnValue(now + 30 * day);
  const reopened = test.restart();
  reopened.onOpen();
  expect(await reopened.status()).toEqual(expected);
  expect(test.request).toHaveBeenCalledTimes(1);
});

it("checks only when due and treats stable as newer than the same nightly base", async () => {
  await using test = await fixture();
  test.request.mockResolvedValueOnce(Response.json([release("0.1.16")]));
  expect((await test.updates.check()).available).toBe("0.1.16");
  test.time.mockReturnValue(now + day);
  const reopened = test.restart();
  reopened.onOpen();
  await reopened.status();
  expect(test.request).toHaveBeenCalledTimes(1);
  await reopened.setSchedule("daily");
  test.request.mockResolvedValueOnce(Response.json([release("0.1.16-nightly.20261212.6106")]));
  reopened.onOpen();
  await reopened.status();
  expect(test.request).toHaveBeenCalledTimes(2);
  expect(await reopened.check()).toEqual({
    checkedAt: now + day,
    available: null,
    schedule: "daily",
  });
});

it("persists failures separately and permits immediate manual retry", async () => {
  await using test = await fixture();
  test.request.mockResolvedValueOnce(Response.json([release("0.1.17")]));
  const last = await test.updates.check();
  test.time.mockReturnValue(now + 8 * day);
  test.request.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(test.updates.check()).rejects.toThrow("403");
  const reopened = test.restart();
  reopened.onOpen();
  expect(await reopened.status()).toEqual(last);
  expect(test.request).toHaveBeenCalledTimes(2);
  test.request.mockResolvedValueOnce(Response.json([null, release("1.0.1/other")]));
  await expect(reopened.check()).rejects.toThrow("No valid");
  expect(await reopened.status()).toEqual(last);
});

it("only requests one replay on a due open and never while idle or manual", async () => {
  await using test = await fixture();
  const replay = vi.fn();
  await test.updates.setSchedule("manual");
  test.updates.onOpen(replay);
  await test.updates.status();
  expect(replay).not.toHaveBeenCalled();
  test.request.mockResolvedValueOnce(Response.json([release("0.1.17")]));
  await test.updates.setSchedule("weekly");
  test.updates.onOpen(replay);
  test.updates.onOpen(replay);
  await test.updates.status();
  await test.updates.check();
  expect(replay).toHaveBeenCalledOnce();
  test.updates.onOpen(replay);
  await test.updates.status();
  expect(replay).toHaveBeenCalledOnce();
});

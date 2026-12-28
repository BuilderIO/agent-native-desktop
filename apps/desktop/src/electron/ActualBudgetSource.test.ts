// oxlint-disable effecttsgo/node-builtin-import -- Test verified files in a disposable edition.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import {
  actualBudgetOrigin as origin,
  actualBudgetRequest,
  actualBudgetExport,
  serveActualBudget,
} from "./ActualBudgetSource.ts";

it("keeps budgets local and allows backups from the active origin only", () => {
  expect(actualBudgetRequest(new URL(origin + "/kcab/sqlite3.wasm"), "GET")).toBe(true);
  for (const url of [
    "https://example.com",
    "https://x@actual-budget.invalid",
    "file:///tmp/data",
    "blob:https://example.com/file",
  ])
    expect(actualBudgetRequest(new URL(url), "GET")).toBe(false);
  expect(actualBudgetRequest(new URL(origin), "POST")).toBe(false);
  expect(actualBudgetExport("blob:" + origin + "/archive", "budget.zip")).toBe(true);
  expect(actualBudgetExport("blob:" + origin + "/archive", "budget.html")).toBe(false);
  expect(actualBudgetExport("blob:https://example.org/archive", "budget.zip")).toBe(false);
});

it("only serves verified bytes and supports the isolated database worker", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "budget-tab-"));
  const file = NodePath.join(tmp.path, "index.html");
  await NodeFSP.writeFile(file, "Actual");
  const dist = { dir: tmp.path, id: "local", preview: false };
  const request = new Request(origin);
  expect((await serveActualBudget(request, dist)).status).toBe(403);
  const edition = {
    ...dist,
    verifyAsset: (name: string, data: Uint8Array) =>
      name === "index.html" && new TextDecoder().decode(data) === "Actual",
  };
  const res = await serveActualBudget(request, edition);
  expect(res.headers.get("Permissions-Policy")).toContain("microphone=()");
  expect(res.headers.get("Permissions-Policy")).toContain("midi=()");
  expect(res.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
  expect(res.headers.get("content-security-policy")).toContain("connect-src 'self' blob: data:");
  expect(await res.text()).toBe("Actual");
  const account = origin + "/accounts/example";
  for (const headers of [
    new Headers({ "sec-fetch-dest": "document" }),
    new Headers({ accept: "text/html" }),
  ]) {
    const reload = await serveActualBudget(new Request(account, { headers }), edition);
    expect(await reload.text()).toBe("Actual");
  }
  expect((await serveActualBudget(new Request(account), edition)).status).toBe(404);
  await NodeFSP.writeFile(file, "changed");
  expect((await serveActualBudget(request, edition)).status).toBe(404);
  expect((await serveActualBudget(new Request(origin + "/%ZZ"), edition)).status).toBe(400);
});

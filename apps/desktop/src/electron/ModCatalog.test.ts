import { expect, it, vi } from "vite-plus/test";
import { createModCatalog } from "./ModCatalog.ts";
import type { SourceMod } from "./SourceModStore.ts";

const repo = "repos/BuilderIO/mod-anything";
const privateRepo = { full_name: "BuilderIO/mod-anything", private: true };
const sha = "a".repeat(40);
const mod: SourceMod = {
  version: 1,
  app: "t3",
  base: sha,
  name: "Quiet sidebar",
  instructions: "Reduce margins",
  patch: `diff --git a/apps/web/src/index.css b/apps/web/src/index.css
--- a/apps/web/src/index.css
+++ b/apps/web/src/index.css
@@ -1 +1 @@
-.sidebar { margin: 8px }
+.sidebar { margin: 4px }
`,
};

function fake(...responses: unknown[]) {
  return vi.fn(async (_args: string[], _input?: string) => {
    const value = responses.shift();
    if (value === undefined) throw new Error("Unexpected request");
    return JSON.stringify(value);
  });
}

it("sends only validated mod data over stdin to a fresh branch and requests review", async () => {
  const gh = fake(privateRepo, { object: { type: "commit", sha } }, {}, {}, { number: 23 });
  const catalog = createModCatalog(gh);
  await expect(catalog.submit({ ...mod, patch: "bad" })).rejects.toThrow();
  expect(gh).not.toHaveBeenCalled();
  await expect(catalog.submit(mod)).resolves.toBe(
    "https://github.com/BuilderIO/mod-anything/pull/23",
  );
  const calls = gh.mock.calls.map(([args, input]) => {
    expect(args.slice(0, 4)).toEqual(["api", "--hostname", "github.com", "--method"]);
    expect(args.join(" ")).not.toContain(mod.name);
    if (input) expect(args.slice(-2)).toEqual(["--input", "-"]);
    return { method: args[4], path: args[5], body: input ? JSON.parse(input) : undefined };
  });
  expect(calls.map(({ method, path }) => [method, path])).toEqual([
    ["GET", repo],
    ["GET", repo + "/git/ref/heads/main"],
    ["POST", repo + "/git/refs"],
    [
      "PUT",
      expect.stringMatching(
        /^repos\/BuilderIO\/mod-anything\/contents\/reviewed\/t3\/[a-f0-9]{64}\.t3mod\.json$/,
      ),
    ],
    ["POST", repo + "/pulls"],
  ]);
  const branch = calls[3]!.body.branch;
  expect(branch).toMatch(/^mods\/t3-[a-f0-9-]+$/);
  expect(calls[2]!.body).toEqual({ ref: "refs/heads/" + branch, sha });
  expect(JSON.parse(Buffer.from(calls[3]!.body.content, "base64").toString("utf8"))).toEqual(mod);
  expect(calls[4]!.body).toMatchObject({ head: branch, base: "main" });
});

it("fails closed on a public repository, a missing CLI or an unconfirmed PR", async () => {
  const gh = fake({ ...privateRepo, private: false });
  await expect(createModCatalog(gh).submit(mod)).rejects.toThrow("private");
  expect(gh).toHaveBeenCalledTimes(1);
  const unavailable = createModCatalog(async () => {
    throw new Error("Install GitHub CLI");
  });
  await expect(unavailable.submit(mod)).rejects.toThrow("Install GitHub CLI");
  const partial = fake(privateRepo, { object: { type: "commit", sha } }, {}, {}, {});
  await expect(createModCatalog(partial).submit(mod)).rejects.toThrow("Check branch");
});

it("reads reviewed main blobs and skips links, invalid items and duplicate patches", async () => {
  const file = { path: "reviewed/t3/a.json", type: "blob", mode: "100644", size: 512, sha };
  const tree = [
    file,
    { ...file, path: "reviewed/t3/b.json" },
    { ...file, path: "reviewed/t3/c.json", sha: "b".repeat(40) },
    { ...file, path: "reviewed/t3/d.json", sha: "c".repeat(40) },
    { ...file, path: "pending/t3/d.json", sha: "d".repeat(40) },
    { ...file, mode: "120000", sha: "e".repeat(40) },
    { ...file, size: 8 * 1024 * 1024, sha: "f".repeat(40) },
  ];
  const blob = (data: object) => ({
    encoding: "base64",
    content: Buffer.from(JSON.stringify(data)).toString("base64"),
  });
  const gh = fake(
    privateRepo,
    { tree, truncated: false },
    blob(mod),
    blob({ ...mod, patch: "invalid" }),
    blob(mod),
  );
  await expect(createModCatalog(gh).list()).resolves.toEqual([mod]);
  expect(gh.mock.calls.map(([args]) => args.slice(4))).toEqual([
    ["GET", repo],
    ["GET", repo + "/git/trees/main?recursive=1"],
    ...["a", "b", "c"].map((id) => ["GET", repo + "/git/blobs/" + id.repeat(40)]),
  ]);
});

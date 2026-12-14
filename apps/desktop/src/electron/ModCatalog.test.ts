// @effect-diagnostics nodeBuiltinImport:off -- Exercise real cache files in disposable profiles.
import { t3Guest } from "@agent-native/shell/t3Guest";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { reviewCatalog } from "./ReviewCatalog.ts";
import { createModCatalog } from "./ModCatalog.ts";
import type { SourceMod } from "./SourceModStore.ts";

const repo = "repos/BuilderIO/mod-anything";
const privateRepo = { full_name: "BuilderIO/mod-anything", private: true };
const sha = t3Guest.revision;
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

const temp = () => NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "team-mod-"));
const id = NodeCrypto.createHash("sha256").update(mod.base).update(mod.patch).digest("hex");
const branch = `mods/t3-${id}`;
const path = `reviewed/t3/${mod.base}/${id}.t3mod.json`;
const head = "b".repeat(40);
const main = { ref: "refs/heads/main", object: { type: "commit", sha } };
const base = { sha: "c".repeat(40), truncated: false, tree: [] };
const next = { sha: "d".repeat(40) };
const created = { sha: head };
const ref = { ref: `refs/heads/${branch}`, object: { type: "commit", sha: head } };
const pr = {
  number: 23,
  html_url: "https://github.com/BuilderIO/mod-anything/pull/23",
  state: "open",
  merged_at: null,
  base: { ref: "main", repo: privateRepo },
  head: { ref: branch, repo: privateRepo, sha: head },
};

function fixture(item: object) {
  const bytes = Buffer.from(JSON.stringify(item));
  const digest = NodeCrypto.createHash("sha1")
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
  const file = { path, type: "blob", mode: "100644", size: bytes.length, sha: digest };
  const blob = {
    sha: digest,
    size: bytes.length,
    encoding: "base64",
    content: bytes.toString("base64").replace(/.{60}/g, "$&\n"),
  };
  return { file, blob };
}

const { file, blob } = fixture(mod);
const change = {
  ahead_by: 1,
  files: [{ filename: path, status: "added", sha: file.sha }],
};
const offline = new Error("Connection lost");

function fake(...responses: unknown[]) {
  return vi.fn(async (_args: string[], _input?: string) => {
    const value = responses.shift();
    if (value === undefined) throw new Error("Unexpected request");
    if (value instanceof Error) throw value;
    return JSON.stringify(value);
  });
}

it("publishes a complete commit with a create-only ref and sends mod data on stdin", async () => {
  const gh = fake(privateRepo, [], main, base, next, created, ref, pr);
  const catalog = createModCatalog(gh);
  await expect(catalog.submit({ ...mod, patch: "bad" })).rejects.toThrow();
  expect(gh).not.toHaveBeenCalled();
  await expect(catalog.submit(mod)).resolves.toBe(pr.html_url);
  const calls = gh.mock.calls.map(([args, input]) => {
    expect(args.slice(0, 4)).toEqual(["api", "--hostname", "github.com", "--method"]);
    expect(args.join(" ")).not.toContain(mod.name);
    if (input) expect(args.slice(-2)).toEqual(["--input", "-"]);
    return { method: args[4], path: args[5], body: input ? JSON.parse(input) : undefined };
  });
  expect(calls.map((call) => [call.method, call.path])).toEqual([
    ["GET", repo],
    [
      "GET",
      repo +
        "/pulls?head=" +
        encodeURIComponent("BuilderIO:" + branch) +
        "&base=main&state=all&per_page=1",
    ],
    ["GET", repo + "/git/ref/heads/main"],
    ["GET", repo + "/git/trees/" + sha + "?recursive=1"],
    ["POST", repo + "/git/trees"],
    ["POST", repo + "/git/commits"],
    ["POST", repo + "/git/refs"],
    ["POST", repo + "/pulls"],
  ]);
  expect(calls[4]!.body).toEqual({
    base_tree: base.sha,
    tree: [{ path, mode: "100644", type: "blob", content: JSON.stringify(mod) }],
  });
  expect(calls[5]!.body).toMatchObject({ parents: [sha], tree: next.sha });
  expect(calls[6]!.body).toEqual({ ref: ref.ref, sha: head });
  expect(calls[7]!.body).toMatchObject({ head: branch, base: "main" });
});

it("recovers lost ref and PR responses and reuses the review after restart", async () => {
  const gh = fake(privateRepo, [], main, base, next, created, offline, ref, change, offline, [pr]);
  await expect(createModCatalog(gh).submit(mod)).resolves.toBe(pr.html_url);
  const retry = fake(privateRepo, [pr], change);
  await expect(createModCatalog(retry).submit(mod)).resolves.toBe(pr.html_url);
  expect(retry.mock.calls.every(([args]) => args[4] === "GET")).toBe(true);
  const merged = fake(
    privateRepo,
    [{ ...pr, state: "closed", merged_at: "2026-01-01T12:00:00Z" }],
    { sha: head, files: change.files },
  );
  await expect(createModCatalog(merged).submit(mod)).resolves.toBe(pr.html_url);
});

it("preserves existing files and racing branch changes after timeouts", async () => {
  const reviewed = fake(privateRepo, [], main, { ...base, tree: [file] });
  await expect(createModCatalog(reviewed).submit(mod)).rejects.toThrow("already");
  expect(reviewed.mock.calls.every(([args]) => args[4] === "GET")).toBe(true);
  const blocked = fake(privateRepo, [], main, { ...base, tree: [{ ...file, path: "reviewed" }] });
  await expect(createModCatalog(blocked).submit(mod)).rejects.toThrow("folder");
  expect(blocked.mock.calls.every(([args]) => args[4] === "GET")).toBe(true);
  for (const conflict of [
    { ...change, ahead_by: 2 },
    { ...change, files: [...change.files, { filename: "README.md" }] },
    { ...change, files: [{ ...change.files[0], sha }] },
  ]) {
    const gh = fake(privateRepo, [], main, base, next, created, offline, ref, conflict);
    await expect(createModCatalog(gh).submit(mod)).rejects.toThrow("Check branch");
    const writes = gh.mock.calls.filter(([args]) => args[4] !== "GET");
    expect(writes.map(([args]) => args.slice(4, 6))).toEqual([
      ["POST", repo + "/git/trees"],
      ["POST", repo + "/git/commits"],
      ["POST", repo + "/git/refs"],
    ]);
  }
});

it("rejects public or renamed repos, missing CLI and mismatched review receipts", async () => {
  for (const info of [
    { ...privateRepo, private: false },
    { ...privateRepo, full_name: "other/mod-anything" },
  ]) {
    const gh = fake(info);
    await expect(createModCatalog(gh).submit(mod)).rejects.toThrow("private");
    expect(gh).toHaveBeenCalledTimes(1);
  }
  const unavailable = createModCatalog(fake(new Error("Install GitHub CLI")));
  await expect(unavailable.submit(mod)).rejects.toThrow("Install GitHub CLI");
  const fork = { ...privateRepo, full_name: "someone/mod-anything" };
  for (const wrong of [
    { number: 23 },
    { ...pr, number: 22 },
    { ...pr, html_url: "https://github.com/other/mod-anything/pull/23" },
    { ...pr, head: { ...pr.head, repo: fork } },
    { ...pr, head: { ...pr.head, ref: "another" } },
    { ...pr, head: { ...pr.head, sha } },
    { ...pr, base: { ...pr.base, ref: "other" } },
    { ...pr, base: { ...pr.base, repo: fork } },
    { ...pr, state: "closed" },
  ]) {
    const gh = fake(privateRepo, [], main, base, next, created, ref, wrong, [wrong]);
    await expect(createModCatalog(gh).submit(mod)).rejects.toThrow("Check branch");
  }
});

it("concurrent submissions converge on the winner's verified commit and PR", async () => {
  const other = { sha: "e".repeat(40) };
  const first = fake(privateRepo, [], main, base, next, created, ref, pr);
  const second = fake(
    privateRepo,
    [],
    main,
    base,
    next,
    other,
    new Error("Ref already exists"),
    ref,
    change,
    new Error("PR already exists"),
    [pr],
  );
  const results = await Promise.all([
    createModCatalog(first).submit(mod),
    createModCatalog(second).submit(mod),
  ]);
  expect(results).toEqual([pr.html_url, pr.html_url]);
  expect(second.mock.calls[8]![0][5]).toBe(repo + "/compare/main..." + head);
});

it("reads pinned main blobs and skips links, invalid files and duplicate patches", async () => {
  const invalid = fixture({ ...mod, patch: "bad" });
  const duplicate = fixture({ ...mod, name: "Alternate" });
  const tree = [
    file,
    { ...file, path: "reviewed/t3/b.json" },
    { ...invalid.file, path: "reviewed/t3/c.json" },
    { ...duplicate.file, path: "reviewed/t3/d.json" },
    { ...file, path: "pending/t3/d.json", sha },
    { ...file, mode: "120000", sha },
    { ...file, size: 8 * 1024 * 1024, sha },
  ];
  const gh = fake(privateRepo, { tree, truncated: false }, blob, invalid.blob, duplicate.blob);
  const catalog = createModCatalog(gh);
  await expect(catalog.list()).resolves.toEqual([mod]);
  await expect(catalog.cached()).resolves.toEqual([]);
  expect(gh.mock.calls.map(([args]) => args.slice(4))).toEqual([
    ["GET", repo],
    ["GET", repo + "/git/trees/main?recursive=1"],
    ...[file, invalid.file, duplicate.file].map((item) => ["GET", repo + "/git/blobs/" + item.sha]),
  ]);
});

it("can refresh before the first app is installed without following a linked package folder", async () => {
  await using tmp = await temp();
  const root = NodePath.join(tmp.path, "launcher-packages", "team-catalog");
  const gh = fake(privateRepo, { ...base, tree: [file] }, blob);
  await expect(createModCatalog(gh, root).list()).resolves.toEqual([mod]);
  await expect(createModCatalog(fake(), root).cached()).resolves.toEqual([mod]);
  const linked = NodePath.join(tmp.path, "linked");
  await NodeFSP.symlink(tmp.path, linked);
  await expect(
    createModCatalog(fake(privateRepo, base), NodePath.join(linked, "team-catalog")).list(),
  ).rejects.toThrow();
  await expect(NodeFSP.stat(NodePath.join(tmp.path, "team-catalog"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("shares refreshes and preserves the last complete sync across launches", async () => {
  await using tmp = await temp();
  const root = NodePath.join(tmp.path, "team");
  const snapshot = { ...base, tree: [file] };
  const gh = fake(privateRepo, snapshot, blob);
  const catalog = createModCatalog(gh, root);
  await expect(catalog.cached()).resolves.toEqual([]);
  await expect(Promise.all([catalog.list(), catalog.list()])).resolves.toEqual([[mod], [mod]]);
  expect(gh).toHaveBeenCalledTimes(3);
  const noNetwork = fake();
  const reopened = createModCatalog(noNetwork, root);
  const [filename] = await NodeFSP.readdir(root);
  const cache = NodePath.join(root, filename!);
  expect((await NodeFSP.stat(cache)).mode & 0o077).toBe(0);
  for (const failure of [
    [offline],
    [{ ...privateRepo, private: false }],
    [privateRepo, { ...snapshot, truncated: true }],
    [privateRepo, snapshot, offline],
    [privateRepo, snapshot, { ...blob, content: "AA==" }],
    [privateRepo, snapshot, { ...blob, content: "AAAA" + blob.content.slice(4) }],
    [privateRepo, snapshot, { ...blob, sha }],
    [privateRepo, snapshot, { ...blob, size: file.size + 1 }],
  ]) {
    await expect(createModCatalog(fake(...failure), root).list()).rejects.toThrow();
    await expect(reopened.cached()).resolves.toEqual([mod]);
  }
  await expect(createModCatalog(fake(privateRepo, base), root).list()).resolves.toEqual([]);
  await expect(reopened.cached()).resolves.toEqual([]);
  expect(noNetwork).not.toHaveBeenCalled();
  expect(await NodeFSP.readdir(root)).toEqual([filename]);
});

it("keeps old reviews and published files valid after partitioning by revision", async () => {
  const legacy = `reviewed/t3/${id}.t3mod.json`;
  const prior = fake(privateRepo, [pr], {
    ...change,
    files: [{ ...change.files[0], filename: legacy }],
  });
  await expect(createModCatalog(prior).submit(mod)).resolves.toBe(pr.html_url);
  const duplicate = fake(privateRepo, [], main, { ...base, tree: [{ ...file, path: legacy }] });
  await expect(createModCatalog(duplicate).submit(mod)).rejects.toThrow("already");
  expect(duplicate.mock.calls.every(([args]) => args[4] === "GET")).toBe(true);
});

it("filters old revisions before fetching blobs and still reads reviewed flat files", async () => {
  const old = "0".repeat(40);
  const obsolete = Array.from({ length: 32 }, (_, index) => ({
    ...file,
    path: `reviewed/t3/${old}/${index}.json`,
    sha: index.toString(16).padStart(40, "0"),
  }));
  const legacy = fixture({ ...mod, base: old });
  const snapshot = {
    ...base,
    tree: [...obsolete, { ...legacy.file, path: "reviewed/t3/old.json" }, file],
  };
  const gh = fake(privateRepo, snapshot, blob, legacy.blob);
  const catalog = createModCatalog(gh);
  await expect(catalog.list()).resolves.toEqual([mod]);
  expect(catalog.navigation()).toEqual({});
  expect(gh).toHaveBeenCalledTimes(4);
});

it("browses more than 32 valid mods from one verified tree and retains the last complete page on failure", async () => {
  await using tmp = await temp();
  const entries = Array.from({ length: 33 }, (_, index) => {
    const item = {
      ...mod,
      name: "Sidebar " + index,
      patch: mod.patch.replace("4px", String(100 + index) + "px"),
    };
    const value = fixture(item);
    return { ...value, item, file: { ...value.file, path: `reviewed/t3/${index}.json` } };
  });
  const first = entries.slice(0, 32);
  const last = entries[32]!;
  const gh = fake(
    privateRepo,
    { ...base, tree: entries.map((entry) => entry.file) },
    ...first.map((entry) => entry.blob),
    privateRepo,
    offline,
    privateRepo,
    last.blob,
    privateRepo,
    ...first.map((entry) => entry.blob),
  );
  const catalog = createModCatalog(gh, tmp.path);
  const expected = first.map((entry) => entry.item);
  await expect(catalog.list()).resolves.toEqual(expected);
  expect(catalog.navigation()).toEqual({ nextPage: true });
  await expect(catalog.list("next")).rejects.toThrow("Connection lost");
  expect(catalog.navigation()).toEqual({ nextPage: true });
  await expect(createModCatalog(fake(), tmp.path).cached()).resolves.toEqual(expected);
  await expect(catalog.list("next")).resolves.toEqual([last.item]);
  expect(catalog.navigation()).toEqual({ previousPage: true });
  await expect(createModCatalog(fake(), tmp.path).cached()).resolves.toEqual([last.item]);
  await expect(catalog.list("previous")).resolves.toEqual(expected);
  expect(gh.mock.calls.filter(([args]) => args[5]?.includes("/git/trees/"))).toHaveLength(1);
});

it("can reach a current flat mod after 32 obsolete flat files", async () => {
  const legacy = Array.from({ length: 32 }, (_, index) =>
    fixture({ ...mod, name: "Old " + index, base: "0".repeat(40) }),
  );
  const tree = [
    ...legacy.map((entry, index) => ({ ...entry.file, path: `reviewed/t3/${index}.json` })),
    { ...file, path: "reviewed/t3/z.json" },
  ];
  const gh = fake(
    privateRepo,
    { ...base, tree },
    ...legacy.map((entry) => entry.blob),
    privateRepo,
    blob,
  );
  const catalog = createModCatalog(gh);
  await expect(catalog.list()).resolves.toEqual([]);
  expect(catalog.navigation()).toEqual({ nextPage: true });
  await expect(catalog.list("next")).resolves.toEqual([mod]);
});

it("stops at the aggregate page budget before requesting any excess blobs", async () => {
  const tree = Array.from({ length: 5 }, (_, i) => ({
    ...file,
    path: `reviewed/t3/${i}.json`,
    sha: i.toString(16).padStart(40, "0"),
    size: 4 * 1024 * 1024,
  }));
  const gh = fake(privateRepo, { ...base, tree }, offline, offline, offline, offline);
  await expect(createModCatalog(gh).list()).rejects.toThrow("Connection lost");
  expect(gh).toHaveBeenCalledTimes(6);
});

it("rejects corrupt, oversized and linked cache files without contacting GitHub", async () => {
  await using tmp = await temp();
  const gh = fake(privateRepo, base);
  const catalog = createModCatalog(gh, tmp.path);
  await catalog.list();
  const [filename] = await NodeFSP.readdir(tmp.path);
  const cache = NodePath.join(tmp.path, filename!);
  for (const data of [
    "[",
    "{}",
    JSON.stringify([mod, mod]),
    JSON.stringify([{ ...mod, patch: "bad" }]),
  ]) {
    await NodeFSP.writeFile(cache, data);
    await expect(catalog.cached()).resolves.toEqual([]);
  }
  await NodeFSP.truncate(cache, 17 * 1024 * 1024);
  await expect(catalog.cached()).resolves.toEqual([]);
  const outside = NodePath.join(tmp.path, "outside");
  await NodeFSP.writeFile(outside, JSON.stringify([mod]));
  await NodeFSP.unlink(cache);
  await NodeFSP.symlink(outside, cache);
  await expect(catalog.cached()).resolves.toEqual([]);
  const linked = NodePath.join(tmp.path, "linked");
  await NodeFSP.symlink(tmp.path, linked);
  await expect(createModCatalog(fake(privateRepo, base), linked).list()).rejects.toThrow();
  expect(await NodeFSP.readFile(outside, "utf8")).toBe(JSON.stringify([mod]));
  expect(gh).toHaveBeenCalledTimes(2);
});

it("cleans up a failed atomic replacement without touching the destination", async () => {
  await using tmp = await temp();
  const gh = fake(privateRepo, base, privateRepo, { ...base, tree: [file] }, blob);
  const catalog = createModCatalog(gh, tmp.path);
  await catalog.list();
  const [filename] = await NodeFSP.readdir(tmp.path);
  const target = NodePath.join(tmp.path, filename!);
  await NodeFSP.unlink(target);
  await NodeFSP.mkdir(target);
  await expect(catalog.list()).rejects.toThrow();
  expect((await NodeFSP.stat(target)).isDirectory()).toBe(true);
  expect(await NodeFSP.readdir(tmp.path)).toEqual([filename]);
});

// Contributors have no GitHub CLI session or private access: they read the public repo anonymously.
const manifestUrl =
  "https://raw.githubusercontent.com/BuilderIO/agent-native/main/community-mods/t3/manifest.json";
function publicCatalog(
  files: Record<string, Buffer | number>,
  tree = [file],
  manifest?: string | object | null,
) {
  const fetcher = vi.fn(async (url: string | URL | Request) => {
    const target = String(url);
    const reply = (body: unknown, status = 200) =>
      new Response(
        typeof body === "string" || body instanceof Buffer ? body : JSON.stringify(body),
        {
          status,
        },
      );
    // Anonymous visitors share api.github.com limits, so the public listing never calls it.
    if (target.startsWith("https://api.github.com/"))
      return reply({ message: "API rate limit exceeded" }, 403);
    if (target === manifestUrl)
      return manifest === null
        ? reply("", 404)
        : reply(
            manifest ?? {
              version: 1,
              files: tree.map((entry) => ({
                path: entry.path.replace("reviewed/t3/", ""),
                size: entry.size,
                sha: entry.sha,
              })),
            },
          );
    const raw =
      files[
        target
          .replace("https://raw.githubusercontent.com/BuilderIO/agent-native/main/", "")
          .replace("community-mods/t3/", "reviewed/t3/")
      ];
    return typeof raw === "number" ? reply("", raw) : reply(raw ?? "", raw ? 200 : 404);
  });
  return { fetcher, fetch: fetcher as unknown as typeof fetch };
}

it("lists public reviewed mods anonymously and sends the contributor to their own GitHub upload", async () => {
  vi.stubEnv("AGENT_NATIVE_PRIVATE_MOD_CATALOG", "");
  try {
    const { fetcher, fetch } = publicCatalog({ [path]: Buffer.from(JSON.stringify(mod)) });
    const catalog = createModCatalog(undefined, undefined, undefined, fetch);
    expect(catalog.proposalOnly).toBe(true);
    await expect(catalog.list()).resolves.toEqual([mod]);
    for (const [url, init] of fetcher.mock.calls as unknown as [string, RequestInit][]) {
      expect(url).toMatch(/^https:\/\/raw\.githubusercontent\.com\//);
      expect(init.method).toBeUndefined();
      expect(init.redirect).toBe("error");
      expect(init.headers).not.toHaveProperty("authorization");
    }
    // The contributor sends the file from their own account. The page lands in the reviewed path of the public repo.
    await expect(catalog.submit(mod)).resolves.toBe(
      `https://github.com/BuilderIO/agent-native/upload/main/community-mods/t3/${mod.base}`,
    );
    await expect(catalog.submit({ ...mod, patch: "bad" })).rejects.toThrow();
    expect(fetcher.mock.calls.every(([url]) => !String(url).includes("/pulls"))).toBe(true);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("skips public files whose bytes do not match the verified tree and treats a missing repo as unpublished", async () => {
  const tampered = Buffer.from(JSON.stringify({ ...mod, name: "Changed" }));
  const tamperedCatalog = createModCatalog(
    undefined,
    undefined,
    undefined,
    publicCatalog({ [path]: tampered }).fetch,
  );
  await expect(tamperedCatalog.list()).rejects.toThrow("Invalid team catalog download");
  const invalid = fixture({ ...mod, patch: "bad" });
  const mixed = createModCatalog(
    undefined,
    undefined,
    undefined,
    publicCatalog(
      {
        [path]: Buffer.from(JSON.stringify(mod)),
        "reviewed/t3/other.json": Buffer.from(JSON.stringify({ ...mod, patch: "bad" })),
      },
      [file, { ...invalid.file, path: "reviewed/t3/other.json" }],
    ).fetch,
  );
  await expect(mixed.list()).resolves.toEqual([mod]);
  const missing = createModCatalog(
    undefined,
    undefined,
    undefined,
    (async () => new Response("", { status: 404 })) as unknown as typeof fetch,
  );
  await expect(missing.list()).rejects.toThrow("not published yet");
});

it("lists the public catalog from the reviewed manifest without the rate-limited GitHub API", async () => {
  const published = publicCatalog({ [path]: Buffer.from(JSON.stringify(mod)) });
  await expect(
    createModCatalog(undefined, undefined, undefined, published.fetch).list(),
  ).resolves.toEqual([mod]);
  expect(published.fetcher.mock.calls.map(([url]) => String(url))).toEqual([
    manifestUrl,
    `https://raw.githubusercontent.com/BuilderIO/agent-native/main/community-mods/t3/${mod.base}/${id}.t3mod.json`,
  ]);

  // Before the manifest lands the catalog is simply unpublished, never an API error.
  const missing = publicCatalog({}, [file], null);
  await expect(
    createModCatalog(undefined, undefined, undefined, missing.fetch).list(),
  ).rejects.toThrow("not published yet");

  // A broken manifest and a manifest that lies about a file are never trusted.
  for (const bad of ["not json", { version: 2, files: [] }, { version: 1 }]) {
    await expect(
      createModCatalog(
        undefined,
        undefined,
        undefined,
        publicCatalog({ [path]: Buffer.from(JSON.stringify(mod)) }, [file], bad).fetch,
      ).list(),
    ).rejects.toThrow("Could not read the public mod catalog.");
  }
  const lying = createModCatalog(
    undefined,
    undefined,
    undefined,
    publicCatalog({ [path]: Buffer.from(JSON.stringify({ ...mod, name: "Changed" })) }).fetch,
  );
  await expect(lying.list()).rejects.toThrow("Invalid team catalog download");
  const wrongSize = createModCatalog(
    undefined,
    undefined,
    undefined,
    publicCatalog({ [path]: Buffer.from(JSON.stringify(mod)) }, [{ ...file, size: file.size + 1 }])
      .fetch,
  );
  await expect(wrongSize.list()).rejects.toThrow();
});

it("opens the approved T3 snapshot offline until a public refresh replaces it", async () => {
  await using tmp = await temp();
  const root = NodePath.join(tmp.path, "launcher-packages", "team-catalog");
  const { fetch, fetcher } = publicCatalog({}, []);
  const client = () =>
    createModCatalog(undefined, root, undefined, fetch, ["guest-preview-picker-v1"]);
  vi.stubEnv("AGENT_NATIVE_PRIVATE_MOD_CATALOG", "");
  try {
    const result = await client().cached();
    expect(result.map((item) => item.name)).toEqual([
      "Simple Sidebar",
      "Browser Element Picker",
      "Inbox",
    ]);
    expect(result.every((item) => item.base === sha)).toBe(true);
    const older = await createModCatalog(undefined, root, undefined, fetch).cached();
    expect(older.map((item) => item.name)).toEqual(["Simple Sidebar", "Inbox"]);
    expect(await createModCatalog(undefined, root, tmp.path).cached()).toEqual([]);
    expect(await createModCatalog(fake(), root).cached()).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await NodeFSP.readdir(tmp.path)).toEqual([]);
    // An intentionally empty manifest also retires bundled entries after restart.
    expect(await client().list()).toEqual([]);
    expect(await client().cached()).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("downloads only supported public mods and isolates the cache on downgrade", async () => {
  await using tmp = await temp();
  const root = NodePath.join(tmp.path, "launcher-packages", "team-catalog");
  const capability = "guest-preview-picker-v1";
  const picker = { ...mod, name: "Browser Element Picker", patch: mod.patch.replace("4px", "3px") };
  const pickerId = NodeCrypto.createHash("sha256").update(sha).update(picker.patch).digest("hex");
  const pickerPath = `reviewed/t3/${sha}/${capability}/${pickerId}.t3mod.json`;
  const entry = { ...fixture(picker).file, path: pickerPath };
  const { fetch, fetcher } = publicCatalog(
    { [path]: Buffer.from(JSON.stringify(mod)), [pickerPath]: Buffer.from(JSON.stringify(picker)) },
    [
      file,
      entry,
      { ...entry, path: pickerPath.replace(capability, "guest-preview-picker-v2") },
      { ...entry, path: pickerPath.replace(sha, "a".repeat(40)) },
      { ...entry, path: pickerPath.replace(capability, `${capability}/..`) },
    ],
  );
  vi.stubEnv("AGENT_NATIVE_PRIVATE_MOD_CATALOG", "");
  try {
    const client = (capabilities: readonly string[]) =>
      createModCatalog(undefined, root, undefined, fetch, capabilities);
    await expect(client([]).list()).resolves.toEqual([mod]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(client([capability]).cached()).resolves.toEqual([mod]);
    await expect(client([capability]).list()).resolves.toEqual([mod, picker]);
    expect(fetcher).toHaveBeenCalledTimes(5);
    await expect(client([capability]).cached()).resolves.toEqual([mod, picker]);
    await expect(client([]).cached()).resolves.toEqual([mod]);
    expect(fetcher).toHaveBeenCalledTimes(5);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("keeps public and private cached listings apart in both directions, including after a 404", async () => {
  await using tmp = await temp();
  const root = NodePath.join(tmp.path, "launcher-packages", "team-catalog");
  const privateMod = { ...mod, name: "Private review" };
  const publicMod = { ...mod, name: "Public starter" };
  const privateFixture = fixture(privateMod);
  const missing = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
  const publicAt = (fetcher: typeof fetch) => createModCatalog(undefined, root, undefined, fetcher);

  vi.stubEnv("AGENT_NATIVE_PRIVATE_MOD_CATALOG", "");
  try {
    // A listing cached by the private flow is never shown to public users, before or after a 404 refresh.
    await createModCatalog(
      fake(privateRepo, { ...base, tree: [privateFixture.file] }, privateFixture.blob),
      root,
    ).list();
    await expect(createModCatalog(fake(), root).cached()).resolves.toEqual([privateMod]);
    expect((await publicAt(missing).cached()).map((item) => item.name)).toEqual([
      "Simple Sidebar",
      "Inbox",
    ]);
    await expect(publicAt(missing).list()).rejects.toThrow("not published yet");
    expect((await publicAt(missing).cached()).map((item) => item.name)).toEqual([
      "Simple Sidebar",
      "Inbox",
    ]);

    // A successful public refresh neither shows nor overwrites the private listing.
    const published = publicCatalog({ [path]: Buffer.from(JSON.stringify(publicMod)) }, [
      fixture(publicMod).file,
    ]);
    await expect(publicAt(published.fetch).list()).resolves.toEqual([publicMod]);
    await expect(publicAt(missing).cached()).resolves.toEqual([publicMod]);
    await expect(createModCatalog(fake(), root).cached()).resolves.toEqual([privateMod]);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("uses the private GitHub CLI catalog only when a reviewer opts in", async () => {
  vi.stubEnv("AGENT_NATIVE_PRIVATE_MOD_CATALOG", "1");
  try {
    const fetcher = vi.fn();
    const catalog = createModCatalog(
      undefined,
      undefined,
      undefined,
      fetcher as unknown as typeof fetch,
    );
    expect(catalog.proposalOnly).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
  expect(createModCatalog(fake()).proposalOnly).toBe(false);
});

it("publishes only a proposal in a dedicated local Git catalog, then sees reviewer approval", async () => {
  await using tmp = await temp();
  const gitDir = NodePath.join(tmp.path, "sandbox.git");
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=Reviewer",
        "-c",
        "user.email=review@localhost",
        ...args,
      ],
      {
        cwd: tmp.path,
        encoding: "utf8",
        env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      },
    ).trim();
  git("init", "-q", "-b", "main", "review");
  git("-C", "review", "commit", "-q", "--allow-empty", "-m", "Start catalog");
  git("clone", "--bare", "-q", "review", gitDir);
  const gh = vi.fn(async () => {
    throw new Error("Unexpected GitHub request");
  });
  const cache = NodePath.join(tmp.path, "recipient", "team-catalog");
  const author = createModCatalog(gh, undefined, gitDir);
  const recipient = createModCatalog(gh, cache, gitDir);
  await expect(author.submit(mod)).rejects.toThrow();
  await expect(recipient.list()).rejects.toThrow();
  git("--git-dir", gitDir, "config", "agentnative.modCatalog", "true");
  await expect(recipient.list()).resolves.toEqual([]);
  await expect(author.submit(mod)).resolves.toBe(ref.ref);
  const proposed = git("--git-dir", gitDir, "rev-parse", ref.ref);
  await expect(author.submit({ ...mod, name: "Different description" })).rejects.toThrow();
  expect(git("--git-dir", gitDir, "rev-parse", ref.ref)).toBe(proposed);
  await expect(recipient.list()).resolves.toEqual([]);
  git("-C", "review", "fetch", "-q", gitDir, ref.ref);
  expect(git("-C", "review", "diff", "--name-only", "HEAD", "FETCH_HEAD")).toBe(path);
  expect(JSON.parse(git("-C", "review", "show", "FETCH_HEAD:" + path))).toEqual(mod);
  const review = (action: string, sha?: string) => reviewCatalog(gitDir, action, sha);
  expect(await review("list")).toEqual([{ head: proposed, ref: ref.ref, id }]);
  expect(await review("show", proposed)).toEqual(mod);
  await expect(review("approve", head)).rejects.toThrow("pending");
  const before = git("--git-dir", gitDir, "rev-parse", "main");
  await review("reject", proposed);
  expect(await review("list")).toEqual([]);
  expect(git("--git-dir", gitDir, "rev-parse", "main")).toBe(before);
  await expect(review("approve", proposed)).rejects.toThrow("pending");
  // A real proposal plus an unrelated file must never reach main, even with a valid ID.
  git("-C", "review", "switch", "-q", "-c", "extra", "FETCH_HEAD");
  await NodeFSP.writeFile(NodePath.join(tmp.path, "review", "extra.txt"), "unrelated");
  git("-C", "review", "add", "extra.txt");
  git("-C", "review", "commit", "-qm", "Extra file");
  const extra = git("-C", "review", "commit-tree", "HEAD^{tree}", "-p", before, "-m", "Two files");
  git("-C", "review", "push", "-q", gitDir, extra + ":" + ref.ref);
  await expect(review("approve", extra)).rejects.toThrow("one new mod");
  await review("reject", extra);
  git("-C", "review", "switch", "-q", "main");
  expect(git("--git-dir", gitDir, "rev-parse", "main")).toBe(before);
  await author.submit(mod);
  const accepted = git("--git-dir", gitDir, "rev-parse", ref.ref);
  git("-C", "review", "commit", "--allow-empty", "-qm", "Other approval");
  git("-C", "review", "push", "-q", gitDir, "main");
  await review("approve", accepted);
  expect(git("--git-dir", gitDir, "rev-parse", "main^")).toBe(
    git("-C", "review", "rev-parse", "HEAD"),
  );
  expect(await review("list")).toEqual([]);
  await expect(recipient.list()).resolves.toEqual([mod]);
  const reopened = createModCatalog(gh, cache, gitDir);
  await expect(reopened.cached()).resolves.toEqual([mod]);
  const stats = (download: number, install: number) =>
    expect(review("stats")).resolves.toEqual([
      { name: mod.name, base: sha, id, download, install },
    ]);
  await stats(0, 0);
  git("--git-dir", gitDir, "config", "agentnative.modCounts", "true");
  await recipient.list();
  await reopened.list();
  await stats(1, 0);
  await recipient.installed(mod);
  await reopened.installed(mod);
  await stats(1, 1);
  const teammate = createModCatalog(gh, NodePath.join(tmp.path, "second", "team-catalog"), gitDir);
  await teammate.list();
  await stats(2, 1);
  await teammate.installed(mod);
  await stats(2, 2);

  await expect(createModCatalog(gh, cache).cached()).resolves.toEqual([]);
  await expect(createModCatalog(gh, cache, "").list()).rejects.toThrow();
  await expect(
    createModCatalog(gh, cache, "https://example.invalid").submit(mod),
  ).rejects.toThrow();
  await expect(author.submit(mod)).rejects.toThrow("already");
  expect(gh).not.toHaveBeenCalled();
});

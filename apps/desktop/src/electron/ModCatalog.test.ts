// oxlint-disable effecttsgo/node-builtin-import -- Exercise real cache files in disposable profiles.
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
const path = `reviewed/t3/${mod.base}/${id}.t3mod.json`;
const head = "b".repeat(40);
const ref = { ref: `refs/heads/mods/t3-${id}` };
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

const { file } = fixture(mod);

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

async function cacheFixture() {
  const tmp = await temp();
  const empty = publicCatalog({}, []);
  const catalog = createModCatalog(tmp.path, undefined, empty.fetch);
  await catalog.list();
  const [filename] = await NodeFSP.readdir(tmp.path);
  return { tmp, catalog, empty, cache: NodePath.join(tmp.path, filename!) };
}

it("browses more than 32 valid mods from one manifest and keeps the last complete page cached", async () => {
  await using tmp = await temp();
  const entries = Array.from({ length: 33 }, (_, index) => {
    const item = {
      ...mod,
      name: "Sidebar " + index,
      patch: mod.patch.replace("4px", String(100 + index) + "px"),
    };
    const value = fixture(item);
    return { item, file: { ...value.file, path: `reviewed/t3/${index}.json` } };
  });
  const published = publicCatalog(
    Object.fromEntries(
      entries.map((entry) => [entry.file.path, Buffer.from(JSON.stringify(entry.item))]),
    ),
    entries.map((entry) => entry.file),
  );
  const catalog = createModCatalog(tmp.path, undefined, published.fetch);
  const expected = entries.slice(0, 32).map((entry) => entry.item);
  const last = entries[32]!.item;
  await expect(catalog.list()).resolves.toEqual(expected);
  expect(catalog.navigation()).toEqual({ nextPage: true });
  await expect(catalog.list("next")).resolves.toEqual([last]);
  expect(catalog.navigation()).toEqual({ previousPage: true });
  await expect(createModCatalog(tmp.path, undefined, published.fetch).cached()).resolves.toEqual([
    last,
  ]);
  await expect(catalog.list("previous")).resolves.toEqual(expected);
  expect(published.fetcher.mock.calls.filter(([url]) => String(url) === manifestUrl)).toHaveLength(
    1,
  );
});

it("keeps the last complete sync when a refresh fails", async () => {
  await using tmp = await temp();
  const published = publicCatalog({ [path]: Buffer.from(JSON.stringify(mod)) });
  const catalog = createModCatalog(tmp.path, undefined, published.fetch);
  await expect(catalog.list()).resolves.toEqual([mod]);
  const offline = (async () => {
    throw new Error("Connection lost");
  }) as unknown as typeof fetch;
  const tampered = publicCatalog({
    [path]: Buffer.from(JSON.stringify({ ...mod, name: "Changed" })),
  });
  for (const fetcher of [offline, tampered.fetch])
    await expect(createModCatalog(tmp.path, undefined, fetcher).list()).rejects.toThrow();
  await expect(createModCatalog(tmp.path, undefined, offline).cached()).resolves.toEqual([mod]);
});

it("rejects corrupt, oversized and linked cache files without contacting GitHub", async () => {
  const { tmp, catalog, empty, cache } = await cacheFixture();
  await using _tmp = tmp;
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
  await expect(createModCatalog(linked, undefined, empty.fetch).list()).rejects.toThrow();
  expect(await NodeFSP.readFile(outside, "utf8")).toBe(JSON.stringify([mod]));
});

it("cleans up a failed atomic replacement without touching the destination", async () => {
  const { tmp, catalog, cache } = await cacheFixture();
  await using _tmp = tmp;
  await NodeFSP.unlink(cache);
  await NodeFSP.mkdir(cache);
  await expect(catalog.list()).rejects.toThrow();
  expect((await NodeFSP.stat(cache)).isDirectory()).toBe(true);
  expect(await NodeFSP.readdir(tmp.path)).toEqual([NodePath.basename(cache)]);
});

it("lists public reviewed mods anonymously and sends the contributor to their own GitHub upload", async () => {
  const { fetcher, fetch } = publicCatalog({ [path]: Buffer.from(JSON.stringify(mod)) });
  const catalog = createModCatalog(undefined, undefined, fetch);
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
});

it("skips public files whose bytes do not match the verified tree and treats a missing repo as unpublished", async () => {
  const tampered = Buffer.from(JSON.stringify({ ...mod, name: "Changed" }));
  const tamperedCatalog = createModCatalog(
    undefined,
    undefined,
    publicCatalog({ [path]: tampered }).fetch,
  );
  await expect(tamperedCatalog.list()).rejects.toThrow("Invalid team catalog download");
  const invalid = fixture({ ...mod, patch: "bad" });
  const mixed = createModCatalog(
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
    (async () => new Response("", { status: 404 })) as unknown as typeof fetch,
  );
  await expect(missing.list()).rejects.toThrow("not published yet");
});

it("lists the public catalog from the reviewed manifest without the rate-limited GitHub API", async () => {
  const published = publicCatalog({ [path]: Buffer.from(JSON.stringify(mod)) });
  await expect(createModCatalog(undefined, undefined, published.fetch).list()).resolves.toEqual([
    mod,
  ]);
  expect(published.fetcher.mock.calls.map(([url]) => String(url))).toEqual([
    manifestUrl,
    `https://raw.githubusercontent.com/BuilderIO/agent-native/main/community-mods/t3/${mod.base}/${id}.t3mod.json`,
  ]);

  // Before the manifest lands the catalog is simply unpublished, never an API error.
  const missing = publicCatalog({}, [file], null);
  await expect(createModCatalog(undefined, undefined, missing.fetch).list()).rejects.toThrow(
    "not published yet",
  );

  // A broken manifest and a manifest that lies about a file are never trusted.
  for (const bad of ["not json", { version: 2, files: [] }, { version: 1 }]) {
    await expect(
      createModCatalog(
        undefined,
        undefined,
        publicCatalog({ [path]: Buffer.from(JSON.stringify(mod)) }, [file], bad).fetch,
      ).list(),
    ).rejects.toThrow("Could not read the public mod catalog.");
  }
  const lying = createModCatalog(
    undefined,
    undefined,
    publicCatalog({ [path]: Buffer.from(JSON.stringify({ ...mod, name: "Changed" })) }).fetch,
  );
  await expect(lying.list()).rejects.toThrow("Invalid team catalog download");
  const wrongSize = createModCatalog(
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
  const client = () => createModCatalog(root, undefined, fetch, ["guest-preview-picker-v1"]);
  const result = await client().cached();
  expect(result.map((item) => item.name)).toEqual([
    "Simple Sidebar",
    "Browser Element Picker",
    "Inbox",
  ]);
  expect(result.every((item) => item.base === sha)).toBe(true);
  const older = await createModCatalog(root, undefined, fetch).cached();
  expect(older.map((item) => item.name)).toEqual(["Simple Sidebar", "Inbox"]);
  expect(await createModCatalog(root, tmp.path).cached()).toEqual([]);
  expect(fetcher).not.toHaveBeenCalled();
  expect(await NodeFSP.readdir(tmp.path)).toEqual([]);
  // An intentionally empty manifest also retires bundled entries after restart.
  expect(await client().list()).toEqual([]);
  expect(await client().cached()).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(1);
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
  const client = (capabilities: readonly string[]) =>
    createModCatalog(root, undefined, fetch, capabilities);
  await expect(client([]).list()).resolves.toEqual([mod]);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await expect(client([capability]).cached()).resolves.toEqual([mod]);
  await expect(client([capability]).list()).resolves.toEqual([mod, picker]);
  expect(fetcher).toHaveBeenCalledTimes(5);
  await expect(client([capability]).cached()).resolves.toEqual([mod, picker]);
  await expect(client([]).cached()).resolves.toEqual([mod]);
  expect(fetcher).toHaveBeenCalledTimes(5);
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
  const cache = NodePath.join(tmp.path, "recipient", "team-catalog");
  const author = createModCatalog(undefined, gitDir);
  const recipient = createModCatalog(cache, gitDir);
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
  const reopened = createModCatalog(cache, gitDir);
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
  const teammate = createModCatalog(NodePath.join(tmp.path, "second", "team-catalog"), gitDir);
  await teammate.list();
  await stats(2, 1);
  await teammate.installed(mod);
  await stats(2, 2);

  await expect(createModCatalog(cache, "").list()).rejects.toThrow();
  await expect(createModCatalog(cache, "https://example.invalid").submit(mod)).rejects.toThrow();
  await expect(author.submit(mod)).rejects.toThrow("already");
});

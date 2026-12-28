// oxlint-disable effecttsgo/node-builtin-import -- The run stages files in disposable folders and tests abort cleanup of child process groups.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { zip } from "../../../../agent-native/upstream/packages/mods/src/modArchive.ts";
import { AN_MOD_CLI_PACKAGE } from "./CommunityAppCli.ts";
import { createFullSourceImports, NotFullSourceError } from "./FullSourceImport.ts";

const commit = "c".repeat(40);
const appCommit = "d".repeat(40);
const forkCommit = "f".repeat(40);
const manifest = {
  schemaVersion: 2,
  kind: "source",
  defaultOn: false,
  app: "some-editor",
  id: "dark-title",
  version: 1,
  title: "Dark title",
  summary: "Darken the title.",
  description: "Darken the title.",
  author: "example",
  base: "a".repeat(40),
  target: { repo: "someone/some-editor", subdir: "." },
  metadata: { intent: "Darken the title.", networkHosts: [], checks: [] },
};
const patchFor = (...paths: string[]) =>
  paths
    .map(
      (path) =>
        `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-a\n+b\n`,
    )
    .join("");
const files = (value: object = manifest, patch = patchFor("server/main.ts", "package.json")) => ({
  "mod.json": Buffer.from(JSON.stringify(value)),
  "README.md": Buffer.from("# Dark title\n"),
  "changes.patch": Buffer.from(patch),
});

let home: string;
let tmp: string;
beforeEach(async () => {
  home = await NodeFSP.realpath(await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fs-home-")));
  tmp = await NodeFSP.realpath(await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fs-tmp-")));
});
afterEach(async () => {
  await NodeFSP.rm(home, { recursive: true, force: true });
  await NodeFSP.rm(tmp, { recursive: true, force: true });
});

type Exec = NonNullable<Parameters<typeof createFullSourceImports>[0]["exec"]>;

function defaultFetcher() {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://api.github.com/repos/someone/some-editor/commits/HEAD")
      return new Response(appCommit);
    return new Response("missing", { status: 404 });
  }) as typeof fetch;
}

function imports(overrides: Partial<Parameters<typeof createFullSourceImports>[0]> = {}) {
  const checkRevoked = vi.fn(async () => {});
  const exec = vi.fn<Exec>(async () => ({ stdout: JSON.stringify({ state: "source_ready" }) }));
  const fetcher = overrides.fetcher ?? defaultFetcher();
  const value = createFullSourceImports({
    trash: async (dir) => NodeFSP.rename(dir, NodePath.join(home, "Trash")),
    checkRevoked,
    checkAppRevoked: async () => {},
    exec,
    fetcher,
    home,
    tmp,
    ...overrides,
  });
  return { value, checkRevoked, exec };
}

describe("reading a package", () => {
  it("reviews any repository from its own target, pins the target app HEAD and patch", async () => {
    const { value, checkRevoked } = imports();
    const review = await value.fromZip(zip(files()));
    expect(review).toMatchObject({
      repo: "someone/some-editor",
      appRevision: appCommit,
      title: "Dark title",
      author: "example",
      files: ["server/main.ts", "package.json"],
      patchSha: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    // The CLI decides what may run. The review only reports what it found.
    expect(review.notes.join(" ")).toContain("package.json: changes startup, dependencies");
    expect(checkRevoked).toHaveBeenCalledOnce();
  });

  it("refuses a withdrawn mod, an unavailable target app repo, and an unsafe or unidentified target", async () => {
    const withdrawn = imports({
      checkRevoked: async () => {
        throw new Error("This mod was blocked and can’t be installed.");
      },
    });
    await expect(withdrawn.value.fromZip(zip(files()))).rejects.toThrow("blocked");
    const missingHost = imports({
      fetcher: (async () => new Response("no", { status: 404 })) as typeof fetch,
    });
    await expect(missingHost.value.fromZip(zip(files()))).rejects.toThrow(
      "Could not find a public commit",
    );
    const { value } = imports();
    for (const target of [
      { repo: "someone/..", subdir: "." },
      { repo: "a/b/c", subdir: "." },
      { repo: "-bad/repo", subdir: "." },
      { repo: "someone/some-editor", subdir: "apps" },
      { repo: "someone/some editor", subdir: "." },
    ])
      await expect(value.fromZip(zip(files({ ...manifest, target })))).rejects.toThrow("an-mod");
    await expect(value.fromZip(zip(files({ ...manifest, app: "-flag" })))).rejects.toThrow(
      "an-mod",
    );
    await expect(value.fromZip(zip(files(manifest, "not a patch")))).rejects.toThrow("any files");
    await expect(
      value.fromZip(zip(files({ ...manifest, schemaVersion: 1 }))),
    ).rejects.toBeInstanceOf(NotFullSourceError);
  });

  it("pins a GitHub folder to an owned branch commit and resolves the target app HEAD", async () => {
    const requested: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      requested.push(url);
      if (url === "https://api.github.com/repos/author/mods/git/ref/heads/main")
        return new Response(
          JSON.stringify({ ref: "refs/heads/main", object: { type: "commit", sha: commit } }),
        );
      if (url === "https://api.github.com/repos/someone/some-editor/commits/HEAD")
        return new Response(appCommit);
      const prefix = `https://raw.githubusercontent.com/author/mods/${commit}/mods/dark-title/`;
      const body = url.startsWith(prefix)
        ? (files() as Record<string, Buffer>)[url.slice(prefix.length)]
        : undefined;
      return body ? new Response(Uint8Array.from(body)) : new Response("missing", { status: 404 });
    }) as typeof fetch;
    let withdrawn = false;
    const { value, exec } = imports({
      fetcher,
      checkRevoked: async (_, origin) => {
        expect(origin.revision).toBe(commit);
        if (withdrawn && origin.revision === commit) throw new Error("withdrawn commit");
      },
    });
    const review = await value.fromLink("https://github.com/author/mods/tree/main/mods/dark-title");
    await expect(
      value.run(review.reviewId, async () => {
        withdrawn = true;
        return true;
      }),
    ).rejects.toThrow("withdrawn commit");
    expect(exec).not.toHaveBeenCalled();
    expect(review.appRevision).toBe(appCommit);
    expect(review.source).toEqual({
      repo: "author/mods",
      url: `https://github.com/author/mods/tree/${commit}/mods/dark-title`,
    });
    expect(requested.every((url) => !url.includes("/main/"))).toBe(true);
    await expect(
      value.fromLink("https://github.com/author/mods/blob/main/mods/dark-title/mod.t3mod.json"),
    ).rejects.toThrow("an-mod share");
  });

  it("refuses a fork commit SHA on the mod repository before reading raw files", async () => {
    const requested: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      requested.push(url);
      if (
        url === `https://api.github.com/repos/author/mods/compare/HEAD...${forkCommit}?per_page=1`
      )
        return new Response(
          JSON.stringify({
            status: "diverged",
            ahead_by: 1,
            behind_by: 0,
            merge_base_commit: { sha: commit },
          }),
        );
      return new Response("missing", { status: 404 });
    }) as typeof fetch;
    await expect(
      imports({ fetcher }).value.fromLink(
        `https://github.com/author/mods/tree/${forkCommit}/mods/dark-title`,
      ),
    ).rejects.toThrow("not on the public default branch");
    expect(requested.some((url) => url.startsWith("https://raw.githubusercontent.com/"))).toBe(
      false,
    );
  });

  it("does not follow a name that GitHub cannot resolve", async () => {
    const fetcher = (async () => new Response("no", { status: 404 })) as typeof fetch;
    await expect(
      imports({ fetcher }).value.fromLink("https://github.com/author/mods"),
    ).rejects.toThrow("No mod found");
  });
});

describe("running through an-mod", () => {
  it("asks first, then passes owner/repo@appRevision to an-mod@^0.2.7 in a new folder", async () => {
    const bytes = zip(files());
    let staged: Buffer | undefined;
    const order: string[] = [];
    const { value, exec } = imports();
    exec.mockImplementation(async (_file, args) => {
      order.push("run");
      staged = await NodeFSP.readFile(args[3]!);
      const source = NodePath.join(args[7]!, "some-editor");
      await NodeFSP.mkdir(source, { recursive: true });
      return { stdout: JSON.stringify({ state: "source_ready", source }) };
    });
    const review = await value.fromZip(bytes);
    const confirm = vi.fn(async () => (order.push("confirm"), true));
    const result = await value.run(review.reviewId, confirm);
    const [file, args, options] = exec.mock.calls[0]!;
    const dir = NodePath.join(
      home,
      "Agent Native Source",
      "someone-some-editor-" + review.patchSha.slice(0, 12),
    );
    expect(order).toEqual(["confirm", "run"]);
    expect(file).toBe("npx");
    expect(args).toEqual([
      "--yes",
      AN_MOD_CLI_PACKAGE,
      `someone/some-editor@${appCommit}`,
      args[3],
      "--expect-patch",
      review.patchSha,
      "--dir",
      dir,
      "--yes",
      "--json",
    ]);
    expect(NodePath.extname(args[3]!)).toBe(".zip");
    expect(staged?.equals(bytes)).toBe(true);
    expect(result).toEqual({ outcome: "source", folder: NodePath.join(dir, "some-editor") });
    // Only the variables an-mod needs. Nothing from this process leaks into the child.
    expect(Object.keys(options.env).toSorted()).toEqual(["GIT_TERMINAL_PROMPT", "HOME", "PATH"]);
    expect(options.cwd.startsWith(tmp)).toBe(true);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(await NodeFSP.readdir(tmp)).toEqual([]);
  });

  it("hands over the pinned link and target app revision and reports a started app", async () => {
    const { value, exec } = imports({
      fetcher: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/author/mods/commits/HEAD")
          return new Response(commit);
        if (url === "https://api.github.com/repos/someone/some-editor/commits/HEAD")
          return new Response(appCommit);
        const name = url.split("/").at(-1)!;
        const body = (files() as Record<string, Buffer>)[name];
        return body ? new Response(Uint8Array.from(body)) : new Response("", { status: 404 });
      }) as typeof fetch,
    });
    exec.mockResolvedValue({ stdout: JSON.stringify({ state: "started", root: "/etc" }) });
    const review = await value.fromLink("https://github.com/author/mods");
    const result = await value.run(review.reviewId, async () => true);
    expect(exec.mock.calls[0]![1][2]).toBe(`someone/some-editor@${appCommit}`);
    expect(exec.mock.calls[0]![1][3]).toBe(`https://github.com/author/mods/tree/${commit}`);
    // A folder the CLI names outside the new one is never shown or revealed.
    expect(result).toEqual({
      outcome: "opened",
      folder: NodePath.join(
        home,
        "Agent Native Source",
        `someone-some-editor-${review.patchSha.slice(0, 12)}`,
      ),
    });
  });

  it("does nothing when declined, withdrawn or unknown", async () => {
    const { value, exec, checkRevoked } = imports();
    const review = await value.fromZip(zip(files()));
    expect(await value.run(review.reviewId, async () => false)).toEqual({ outcome: "cancelled" });
    checkRevoked.mockRejectedValueOnce(new Error("This mod was blocked and can’t be installed."));
    const confirm = vi.fn(async () => true);
    await expect(value.run(review.reviewId, confirm)).rejects.toThrow("blocked");
    await expect(value.run("0".repeat(32), confirm)).rejects.toThrow("again");
    expect(confirm).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
  });

  it("checks again when a withdrawal arrives during confirmation", async () => {
    const { value, exec, checkRevoked } = imports();
    const review = await value.fromZip(zip(files()));
    await expect(
      value.run(review.reviewId, async () => {
        checkRevoked.mockRejectedValueOnce(new Error("blocked"));
        return true;
      }),
    ).rejects.toThrow("blocked");
    expect(exec).not.toHaveBeenCalled();
    expect(await NodeFSP.readdir(home)).toEqual([]);
  });

  it("removes only newly created empty folders after a failed install", async () => {
    const { value, exec } = imports();
    const review = await value.fromZip(zip(files()));
    const parent = NodePath.join(home, "Agent Native Source");
    const dir = NodePath.join(parent, "someone-some-editor-" + review.patchSha.slice(0, 12));
    const fail = async () => {
      exec.mockRejectedValueOnce(
        Object.assign(new Error("exit"), {
          stdout: JSON.stringify({
            state: "needs_resolution",
            error: "Resolve dark-title in /private/tmp/xyz",
          }),
        }),
      );
      await expect(value.run(review.reviewId, async () => true)).rejects.toThrow(
        "version of the app",
      );
    };
    await fail();
    expect(await NodeFSP.readdir(parent)).toEqual([]);
    await NodeFSP.mkdir(dir);
    await fail();
    expect(await NodeFSP.readdir(dir)).toEqual([]);
    await NodeFSP.writeFile(NodePath.join(dir, "notes"), "keep me");
    await fail();
    expect(await NodeFSP.readFile(NodePath.join(dir, "notes"), "utf8")).toBe("keep me");
  });

  it("checks the target app revision before review and after confirmation", async () => {
    let withdrawn = true;
    const { value, exec } = imports({
      checkAppRevoked: async (revision) => {
        if (withdrawn && revision === appCommit) throw new Error("blocked app");
      },
    });
    await expect(value.fromZip(zip(files()))).rejects.toThrow("blocked app");
    withdrawn = false;
    const review = await value.fromZip(zip(files()));
    await expect(
      value.run(review.reviewId, async () => {
        withdrawn = true;
        return true;
      }),
    ).rejects.toThrow("blocked app");
    expect(exec).not.toHaveBeenCalled();
  });

  it.each(["null", "{", "", "missing checkout"])(
    "can retry with the parent folder and a stale CLI receipt (%s)",
    async (content) => {
      const { value, exec } = imports();
      const review = await value.fromZip(zip(files()));
      const dir = NodePath.join(
        home,
        "Agent Native Source",
        "someone-some-editor-" + review.patchSha.slice(0, 12),
      );
      await NodeFSP.mkdir(dir, { recursive: true });
      const id = "some-editor";
      const apps = NodePath.join(home, ".agent-native/mods/apps");
      await NodeFSP.mkdir(apps, { recursive: true });
      const file = NodePath.join(apps, NodeCrypto.hash("sha256", dir + "\n" + id) + ".json");
      const valid = content === "missing checkout";
      await NodeFSP.writeFile(
        file,
        valid ? JSON.stringify({ id, root: NodePath.join(dir, id) }) : content,
      );
      await value.run(review.reviewId, async () => true);
      expect(exec).toHaveBeenCalledOnce();
      const remaining = await NodeFSP.readdir(apps);
      expect(remaining.filter((name) => name.endsWith(".json"))).toEqual([]);
      if (!valid)
        expect(await NodeFSP.readFile(NodePath.join(apps, remaining[0]!), "utf8")).toBe(content);
    },
  );

  it("moves an interrupted install to Trash and retries even after the checkout was deleted by hand", async () => {
    const { value, exec } = imports();
    const review = await value.fromZip(zip(files()));
    const dir = NodePath.join(
      home,
      "Agent Native Source",
      "someone-some-editor-" + review.patchSha.slice(0, 12),
    );
    const id = "some-editor";
    const apps = NodePath.join(home, ".agent-native/mods/apps");
    await NodeFSP.mkdir(apps, { recursive: true });
    const file = NodePath.join(apps, NodeCrypto.hash("sha256", dir + "\n" + id) + ".json");
    const receipt = JSON.stringify({ id, root: NodePath.join(dir, id) });
    await NodeFSP.writeFile(file, receipt);
    const cancel = new AbortController();
    let clean = false;
    exec.mockImplementationOnce(async () => {
      clean = (await NodeFSP.readdir(apps)).length === 0;
      await NodeFSP.mkdir(NodePath.join(dir, id + "-source", "node_modules"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(dir, id));
      await NodeFSP.writeFile(file, receipt);
      cancel.abort();
      throw cancel.signal.reason;
    });
    expect(await value.run(review.reviewId, async () => true, cancel.signal)).toEqual({
      outcome: "cancelled",
    });
    expect(clean).toBe(true);
    expect(await NodeFSP.readdir(apps)).toEqual([]);
    expect(await NodeFSP.readdir(NodePath.join(home, "Trash", id + "-source"))).toEqual([
      "node_modules",
    ]);
    expect(await value.run(review.reviewId, async () => true)).toEqual({
      outcome: "source",
      folder: dir,
    });
  });

  it("protects what is already at the destination", async () => {
    const { value, exec } = imports();
    const review = await value.fromZip(zip(files()));
    const parent = NodePath.join(home, "Agent Native Source");
    await NodeFSP.mkdir(parent);
    const elsewhere = NodePath.join(home, "elsewhere");
    await NodeFSP.mkdir(elsewhere);
    await NodeFSP.symlink(
      elsewhere,
      NodePath.join(parent, "someone-some-editor-" + review.patchSha.slice(0, 12)),
    );
    await expect(value.run(review.reviewId, async () => true)).rejects.toThrow("already where");
    expect(exec).not.toHaveBeenCalled();
    expect(await NodeFSP.readdir(elsewhere)).toEqual([]);
  });

  it("explains failures with the CLI's own words and never reports success", async () => {
    const { value, exec } = imports();
    const review = await value.fromZip(zip(files()));
    const fail = (stdout: string, code?: string) =>
      exec.mockRejectedValueOnce(Object.assign(new Error("exit"), { stdout, code }));
    fail(JSON.stringify({ state: "invalid", error: "Mod blocked.\u202e\nChanges startup" }));
    await expect(value.run(review.reviewId, async () => true)).rejects.toThrow(
      "Mod blocked. Changes startup",
    );
    fail(JSON.stringify({ state: "invalid", error: "Unknown option '--expect-patch'" }));
    await expect(value.run(review.reviewId, async () => true)).rejects.toThrow("does not support");
    fail("", "ENOENT");
    await expect(value.run(review.reviewId, async () => true)).rejects.toThrow("Install Node.js");
    exec.mockResolvedValueOnce({ stdout: JSON.stringify({ state: "ok" }) });
    await expect(value.run(review.reviewId, async () => true)).rejects.toThrow("Could not prepare");
  });

  it("is not stopped by a build that prints a great deal", async () => {
    const bin = NodePath.join(tmp, "bin");
    await NodeFSP.mkdir(bin);
    await NodeFSP.writeFile(
      NodePath.join(bin, "npx"),
      "#!/bin/sh\nhead -c 3000000 /dev/zero | tr '\\0' x >&2\necho '{\"state\":\"started\"}'\n",
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", bin);
    try {
      const { value } = imports({ exec: undefined as never });
      const review = await value.fromZip(zip(files()));
      const result = await value.run(review.reviewId, async () => true);
      expect(result.outcome).toBe("opened");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("cancels an in-flight run when the launcher closes", async () => {
    const started = Promise.withResolvers<void>();
    const { value } = imports({
      exec: async (_file, _args, options) => {
        const signal = options.signal;
        if (!signal) throw new Error("Missing cancellation signal");
        started.resolve();
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        );
      },
    });
    const review = await value.fromZip(zip(files()));
    const pending = value.run(review.reviewId, async () => true);
    await started.promise;
    value.dispose();
    await expect(pending).resolves.toEqual({ outcome: "cancelled" });
  });
});

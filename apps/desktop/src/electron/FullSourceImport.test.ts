// oxlint-disable effecttsgo/node-builtin-import -- The run stages files in disposable folders that the test inspects.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { zip } from "../../../../agent-native/upstream/packages/mods/src/modArchive.ts";
import { createFullSourceImports, NotFullSourceError } from "./FullSourceImport.ts";

const commit = "c".repeat(40);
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

function imports(overrides: Partial<Parameters<typeof createFullSourceImports>[0]> = {}) {
  const checkRevoked = vi.fn(async () => {});
  const exec = vi.fn<Exec>(async () => ({ stdout: JSON.stringify({ state: "source_ready" }) }));
  const value = createFullSourceImports({ checkRevoked, exec, home, tmp, ...overrides });
  return { value, checkRevoked, exec };
}

describe("reading a package", () => {
  it("reviews any repository from its own target and pins the patch", async () => {
    const { value, checkRevoked } = imports();
    const review = await value.fromZip(zip(files()));
    expect(review).toMatchObject({
      repo: "someone/some-editor",
      title: "Dark title",
      author: "example",
      files: ["server/main.ts", "package.json"],
      patchSha: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    // The CLI decides what may run. The review only reports what it found.
    expect(review.notes.join(" ")).toContain("package.json: changes startup, dependencies");
    expect(checkRevoked).toHaveBeenCalledOnce();
  });

  it("refuses a withdrawn mod, and an unsafe or unidentified target", async () => {
    const withdrawn = imports({
      checkRevoked: async () => {
        throw new Error("This mod was blocked and can’t be installed.");
      },
    });
    await expect(withdrawn.value.fromZip(zip(files()))).rejects.toThrow("blocked");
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

  it("pins a GitHub folder to the commit it read", async () => {
    const requested: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      requested.push(url);
      if (url === "https://api.github.com/repos/author/mods/commits/main")
        return new Response(commit);
      const prefix = `https://raw.githubusercontent.com/author/mods/${commit}/mods/dark-title/`;
      const body = url.startsWith(prefix)
        ? (files() as Record<string, Buffer>)[url.slice(prefix.length)]
        : undefined;
      return body ? new Response(Uint8Array.from(body)) : new Response("missing", { status: 404 });
    }) as typeof fetch;
    const { value } = imports({ fetcher });
    const review = await value.fromLink("https://github.com/author/mods/tree/main/mods/dark-title");
    expect(review.source).toEqual({
      repo: "author/mods",
      url: `https://github.com/author/mods/tree/${commit}/mods/dark-title`,
    });
    expect(requested.every((url) => !url.includes("/main/"))).toBe(true);
    await expect(
      value.fromLink("https://github.com/author/mods/blob/main/mods/dark-title/mod.t3mod.json"),
    ).rejects.toThrow("an-mod share");
  });

  it("does not follow a name that GitHub cannot resolve", async () => {
    const fetcher = (async () => new Response("no", { status: 404 })) as typeof fetch;
    await expect(
      imports({ fetcher }).value.fromLink("https://github.com/author/mods"),
    ).rejects.toThrow("No mod found");
  });
});

describe("running through an-mod", () => {
  it("asks first, then runs only the reviewed ZIP in a new folder", async () => {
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
      "an-mod@latest",
      "someone/some-editor",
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
    expect(await NodeFSP.readdir(tmp)).toEqual([]);
  });

  it("hands over the pinned link and reports a started app", async () => {
    const { value, exec } = imports({
      fetcher: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("api.github.com")) return new Response(commit);
        const name = url.split("/").at(-1)!;
        const body = (files() as Record<string, Buffer>)[name];
        return body ? new Response(Uint8Array.from(body)) : new Response("", { status: 404 });
      }) as typeof fetch,
    });
    exec.mockResolvedValue({ stdout: JSON.stringify({ state: "started", root: "/etc" }) });
    const review = await value.fromLink("https://github.com/author/mods");
    const result = await value.run(review.reviewId, async () => true);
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
});

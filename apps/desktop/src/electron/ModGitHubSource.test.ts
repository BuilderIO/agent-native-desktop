// oxlint-disable effecttsgo/node-builtin-import -- Serve a checked-in package to the importer from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { zip } from "../../../../agent-native/upstream/packages/mods/src/modArchive.ts";
import { parseModUrl, previewGitHubMod, previewModZip } from "./ModGitHubSource.ts";

const mods = NodePath.resolve(import.meta.dirname, "../../../../agent-native/upstream/mods");
const packageDir = "cadcraft/cadcraft-group-circles";

function serve(files: Record<string, Buffer | string>) {
  const requested: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    requested.push(url);
    const path = url.replace("https://raw.githubusercontent.com/", "");
    const body = files[path];
    if (body === undefined) return new Response("missing", { status: 404 });
    return new Response(typeof body === "string" ? body : Uint8Array.from(body));
  }) as typeof fetch;
  return { fetcher, requested };
}

function packageFiles(prefix: string, base = "owner/repo/main/" + prefix) {
  const dir = NodePath.join(mods, packageDir);
  const files: Record<string, Buffer> = {};
  for (const name of ["mod.json", "README.md", "changes.patch"])
    files[base + "/" + name] = NodeFS.readFileSync(NodePath.join(dir, name));
  for (const name of NodeFS.readdirSync(NodePath.join(dir, "assets")))
    files[base + "/assets/" + name] = NodeFS.readFileSync(NodePath.join(dir, "assets", name));
  return files;
}

describe("parseModUrl", () => {
  it("reads repository, folder, file and shorthand links", () => {
    expect(parseModUrl("https://github.com/owner/repo")).toEqual({
      owner: "owner",
      repo: "repo",
      candidates: [{ ref: "HEAD", dir: "" }],
    });
    expect(parseModUrl("https://github.com/owner/repo.git/")).toMatchObject({ repo: "repo" });
    expect(parseModUrl("github:owner/repo/mods/cool")).toMatchObject({
      candidates: [{ ref: "HEAD", dir: "mods/cool" }],
    });
    expect(parseModUrl("https://github.com/owner/repo/tree/main/mods/cool").candidates).toEqual([
      { ref: "main", dir: "mods/cool" },
      { ref: "main/mods", dir: "cool" },
      { ref: "main/mods/cool", dir: "" },
    ]);
    expect(parseModUrl("https://github.com/owner/repo/blob/v1.2/mods/cool/mod.json")).toMatchObject(
      {
        file: "mod.json",
        candidates: [
          { ref: "v1.2", dir: "mods/cool" },
          { ref: "v1.2/mods", dir: "cool" },
          { ref: "v1.2/mods/cool", dir: "" },
        ],
      },
    );
    expect(
      parseModUrl("https://raw.githubusercontent.com/owner/repo/abc123/mod.t3mod.json"),
    ).toMatchObject({ file: "mod.t3mod.json", candidates: [{ ref: "abc123", dir: "" }] });
    expect(
      parseModUrl("https://github.com/owner/repo/blob/main/mods/mod-quiet-0a1b2c.t3mod.json"),
    ).toMatchObject({ file: "mod-quiet-0a1b2c.t3mod.json" });
  });

  it.each([
    "",
    "owner/repo",
    "http://github.com/owner/repo",
    "https://gitlab.com/owner/repo",
    "https://github.com.evil.test/owner/repo",
    "https://user@github.com/owner/repo",
    "https://github.com/owner/repo?ref=main",
    "https://github.com/owner/repo#readme",
    "https://github.com/owner",
    "https://github.com/owner/repo/issues/1",
    "https://github.com/owner/repo/tree/main/.git/config",
    "https://github.com/owner/repo/tree/main/a%2F..%2Fb",
    "github:owner",
    "github:owner/repo/../x",
    "https://github.com/owner/repo/blob/main/notes.txt",
    "https://github.com/owner/repo mods",
  ])("rejects %j", (input) => {
    expect(() => parseModUrl(input)).toThrow();
  });
});

describe("previewGitHubMod", () => {
  it("checks a folder package like a reviewed one and describes it", async () => {
    const { fetcher, requested } = serve(
      packageFiles("mods/circles", "owner/repo/main/mods/circles"),
    );
    const preview = await previewGitHubMod(
      "https://github.com/owner/repo/tree/main/mods/circles",
      fetcher,
    );
    expect(preview.mod.app).toBe("cadcraft");
    expect(preview.title).toBeTruthy();
    expect(preview.files.length).toBeGreaterThan(0);
    expect(preview.icon).toMatch(/^data:image\/(png|webp|jpeg|svg\+xml);base64,/);
    expect(preview.source).toEqual({
      repo: "owner/repo",
      url: "https://github.com/owner/repo/tree/main/mods/circles",
    });
    expect(preview.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(
      requested.every((url) => url.startsWith("https://raw.githubusercontent.com/owner/repo/")),
    ).toBe(true);
    const again = await previewGitHubMod(
      "github:owner/repo/mods/circles",
      serve(packageFiles("", "owner/repo/HEAD/mods/circles")).fetcher,
    );
    expect(again.digest).toBe(preview.digest);
  });

  it("finds a branch with a slash by trying longer refs", async () => {
    const { fetcher } = serve(packageFiles("", "owner/repo/feature/x/mods/circles"));
    const preview = await previewGitHubMod(
      "https://github.com/owner/repo/tree/feature/x/mods/circles",
      fetcher,
    );
    expect(preview.source.url).toBe("https://github.com/owner/repo/tree/feature/x/mods/circles");
  });

  it("imports the single file a published mod repository holds", async () => {
    const mod = {
      version: 1,
      app: "t3",
      base: "a".repeat(40),
      name: "Quiet sidebar",
      instructions: "Hide the sidebar footer.",
      patch:
        "diff --git a/apps/web/src/a.ts b/apps/web/src/a.ts\n--- a/apps/web/src/a.ts\n+++ b/apps/web/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n",
    };
    const { fetcher } = serve({ "owner/repo/HEAD/mod.t3mod.json": JSON.stringify(mod) });
    const preview = await previewGitHubMod("https://github.com/owner/repo", fetcher);
    expect(preview).toMatchObject({
      title: "Quiet sidebar",
      summary: "Hide the sidebar footer.",
      files: ["apps/web/src/a.ts"],
    });
    expect(preview.icon).toBeUndefined();
  });

  it("says plainly when nothing is there or the mod is incomplete", async () => {
    await expect(
      previewGitHubMod("https://github.com/owner/repo", serve({}).fetcher),
    ).rejects.toThrow("No mod found at this link");
    const files = packageFiles("", "owner/repo/HEAD");
    delete files["owner/repo/HEAD/changes.patch"];
    await expect(
      previewGitHubMod("https://github.com/owner/repo", serve(files).fetcher),
    ).rejects.toThrow("changes.patch is missing");
  });

  it("rejects mods for unsupported apps and patches outside the source folders", async () => {
    const mod = {
      version: 1,
      app: "not-an-app",
      base: "a".repeat(40),
      name: "x",
      instructions: "x",
      patch: "x\n",
    };
    await expect(
      previewGitHubMod(
        "https://github.com/owner/repo",
        serve({ "owner/repo/HEAD/mod.t3mod.json": JSON.stringify(mod) }).fetcher,
      ),
    ).rejects.toThrow("not valid for Agent Native");
  });

  it("surfaces network and rate-limit failures without leaking details", async () => {
    const down = (async () => {
      throw new Error("ECONNRESET private-host");
    }) as typeof fetch;
    await expect(previewGitHubMod("https://github.com/owner/repo", down)).rejects.toThrow(
      "Could not reach GitHub",
    );
    const limited = (async () => new Response("", { status: 429 })) as typeof fetch;
    await expect(previewGitHubMod("https://github.com/owner/repo", limited)).rejects.toThrow(
      "GitHub did not return this mod",
    );
  });

  it("stops a package whose files add up past the package limit", async () => {
    const files = packageFiles("", "owner/repo/HEAD");
    const manifest = JSON.parse(String(files["owner/repo/HEAD/mod.json"]));
    const names = Array.from({ length: 12 }, (_, i) => `assets/s${i}.png`);
    files["owner/repo/HEAD/mod.json"] = Buffer.from(
      JSON.stringify({
        ...manifest,
        icon: names[0],
        promoTile: names[1],
        screenshots: names.slice(2),
      }),
    );
    for (const name of names) files["owner/repo/HEAD/" + name] = Buffer.alloc(4 * 1024 * 1024);
    const { fetcher, requested } = serve(files);
    await expect(previewGitHubMod("https://github.com/owner/repo", fetcher)).rejects.toThrow(
      "too large",
    );
    expect(requested.length).toBeLessThan(names.length + 3);
  });

  it("stops reading an oversized download", async () => {
    const huge = (async () =>
      new Response(Buffer.alloc(5 * 1024 * 1024), { status: 200 })) as typeof fetch;
    await expect(previewGitHubMod("https://github.com/owner/repo", huge)).rejects.toThrow(
      "too large",
    );
  });
});

describe("portable packages", () => {
  const manifest = {
    schemaVersion: 2,
    kind: "source",
    defaultOn: false,
    app: "squoosh",
    id: "compact-label",
    version: 1,
    title: "Compact label",
    summary: "Shorten the label.",
    description: "Shorten the label.",
    author: "Example",
    base: "a".repeat(40),
    target: { repo: "GoogleChromeLabs/squoosh", subdir: "." },
    metadata: { intent: "Shorten the label.", networkHosts: ["example.com"], checks: [] },
  };
  const file = "src/client/lazy-app/Compress/index.tsx";
  const files = (value: object = manifest) => ({
    "mod.json": Buffer.from(JSON.stringify(value)),
    "README.md": Buffer.from("# Compact label\n"),
    "changes.patch": Buffer.from(
      `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-a\n+b\n`,
    ),
  });

  it("reads the same three files from a repository folder and a ZIP", async () => {
    const hosted = Object.fromEntries(
      Object.entries(files()).map(([name, bytes]) => [
        "author/agent-native-mods/main/mods/compact-label/" + name,
        bytes,
      ]),
    );
    const linked = await previewGitHubMod(
      "https://github.com/author/agent-native-mods/tree/main/mods/compact-label",
      serve(hosted).fetcher,
    );
    const zipped = previewModZip(zip(files()));
    expect(linked).toMatchObject({ title: "Compact label", hosts: ["example.com"] });
    expect(zipped.digest).toBe(linked.digest);
    expect(zipped.files).toEqual([file]);
  });

  it("refuses another repository's target and damaged archives", () => {
    const elsewhere = { ...manifest, target: { repo: "someone/else", subdir: "." } };
    expect(() => previewModZip(zip(files(elsewhere)))).toThrow("not supported");
    expect(() => previewModZip(Buffer.from("not a zip"))).toThrow("an-mod share");
  });
});

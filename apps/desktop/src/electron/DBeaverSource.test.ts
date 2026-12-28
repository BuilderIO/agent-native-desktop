// oxlint-disable effecttsgo/node-builtin-import -- Unit tests run real Git on temp repositories with a fake Maven.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { buildSlots } from "./buildSlots.ts";
import {
  DBEAVER_SOURCE,
  createDBeaverSource,
  isEditableDBeaverPath,
  type DBeaverSourceExec,
} from "./DBeaverSource.ts";
import { checkNativeDiscard, checkNativeRollback } from "./NativeRollback.testHelpers.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const cleanupDirs: string[] = [];

async function temp() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "dbeaver-source-test-"));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanupDirs.length) {
    await NodeFSP.rm(cleanupDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

async function fixture(options: { withCheckout?: boolean } = {}) {
  const root = await temp();
  const base = NodePath.join(root, "source");
  const tools = NodePath.join(base, "tools");
  const jdk = NodePath.join(tools, "jdk-248353ea41be", "Contents", "Home");
  const mvn = NodePath.join(tools, "maven-4b7195b6a4f5", "bin", "mvn");
  await NodeFSP.mkdir(NodePath.join(jdk, "bin"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(jdk, "lib"), { recursive: true });
  await NodeFSP.mkdir(NodePath.dirname(mvn), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(jdk, "bin", "java"), "");
  await NodeFSP.writeFile(NodePath.join(jdk, "lib", "libjli.dylib"), "");
  await NodeFSP.writeFile(mvn, "");
  const git = (cwd: string, ...args: string[]) =>
    execFile("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });
  if (options.withCheckout !== false) {
    for (const repo of DBEAVER_SOURCE.repos) {
      const dir = NodePath.join(base, "src", repo.dir);
      await NodeFSP.mkdir(dir, { recursive: true });
      await git(dir, "init", "-q");
      await NodeFSP.mkdir(NodePath.join(dir, "plugins", "org.example.sql", "src"), {
        recursive: true,
      });
      await NodeFSP.writeFile(
        NodePath.join(dir, "plugins", "org.example.sql", "src", "Query.java"),
        "class Query {}\n",
      );
      await NodeFSP.writeFile(NodePath.join(dir, "pom.xml"), "<project/>\n");
      await NodeFSP.writeFile(NodePath.join(dir, ".gitignore"), "target/\n");
      await git(dir, "add", "-A");
      await git(dir, "commit", "-q", "-m", "base");
      await git(dir, "tag", "agent-native-base");
    }
  }
  const repo = NodePath.join(base, "src", "dbeaver");
  const builds: string[] = [];
  const exec: DBeaverSourceExec = {
    run: async (file, args, options) => {
      if (file === mvn) {
        builds.push(args.join(" "));
        const app = NodePath.join(options.cwd, DBEAVER_SOURCE.product);
        await NodeFSP.mkdir(NodePath.join(app, "Contents", "MacOS"), { recursive: true });
        await NodeFSP.writeFile(
          NodePath.join(app, "Contents", "MacOS", "dbeaver"),
          `build ${builds.length}`,
          { mode: 0o755 },
        );
        return { stdout: "", stderr: "" };
      }
      if (file === "/usr/bin/ditto") {
        const [from, to] = args;
        await NodeFSP.cp(from!, to!, { recursive: true, verbatimSymlinks: true });
        return { stdout: "", stderr: "" };
      }
      return execFile(file, [...args], {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
      });
    },
    download: async () => {
      throw new Error("no downloads in this test");
    },
  };
  const source = createDBeaverSource({
    root: base,
    env: process.env,
    findGit: async () => ({ program: "git", env: process.env }),
    installGit: async () => {},
    gitDownload: { title: "Git", bytes: 1 },
    exec,
  });
  return { root, base, repo, source, builds, jdk };
}

async function editAndReview(
  repo: string,
  source: Awaited<ReturnType<typeof fixture>>["source"],
  text: string,
) {
  await NodeFSP.writeFile(
    NodePath.join(repo, "plugins", "org.example.sql", "src", "Query.java"),
    text,
  );
  return source.diff();
}

describe("DBeaverSource pin", () => {
  it("pins three full upstream repos to 40-hex commits", () => {
    expect(DBEAVER_SOURCE.repos.map((repo) => repo.dir)).toEqual([
      "dbeaver",
      "dbeaver-common",
      "datadam-api",
    ]);
    for (const repo of DBEAVER_SOURCE.repos) {
      expect(repo.commit).toMatch(/^[a-f0-9]{40}$/);
      expect(repo.url).toMatch(/^https:\/\/github\.com\/dbeaver\//);
    }
    expect(DBEAVER_SOURCE.repos[0]?.commit).toBe("152768e134fedc4c03c0a5c6e8181343e39a914b");
  });

  it("only lets edits touch plugin source, never build files or paths outside plugins", () => {
    expect(isEditableDBeaverPath("plugins/org.jkiss.dbeaver.ui.editors.sql/src/A.java")).toBe(true);
    expect(isEditableDBeaverPath("plugins/org.jkiss.dbeaver.ui.editors.sql/plugin.xml")).toBe(true);
    expect(isEditableDBeaverPath("plugins/org.x/pom.xml")).toBe(false);
    expect(isEditableDBeaverPath("plugins/org.x/build.properties")).toBe(false);
    expect(isEditableDBeaverPath("pom.xml")).toBe(false);
    expect(isEditableDBeaverPath("product/aggregate/pom.xml")).toBe(false);
    expect(isEditableDBeaverPath("plugins/../pom.xml")).toBe(false);
    expect(isEditableDBeaverPath("plugins/.mvn/maven.config")).toBe(false);
  });
});

describe("DBeaverSource setup", () => {
  it("asks before downloading and stops when the user declines", async () => {
    const { source } = await fixture({ withCheckout: false });
    await NodeFSP.rm(NodePath.join(NodeOS.tmpdir(), "unused"), { force: true });
    let asked = 0;
    const result = await source.prepare(async (plan) => {
      asked += 1;
      expect(plan.checkout).toBe(true);
      expect(plan.downloadBytes).toBeGreaterThan(100_000_000);
      return false;
    });
    expect(asked).toBe(1);
    expect(result.setupIssue).toMatch(/cancelled/);
    expect((await source.status()).prepared).toBe(false);
  });

  it("does not ask again once tools and source are in place", async () => {
    const { source } = await fixture();
    expect(await source.prepare(async () => false)).toEqual({});
    expect((await source.status()).prepared).toBe(true);
  });
});

describe("DBeaverSource edit, rebuild, keep and roll back", () => {
  it("uninstalls at once while a preview waits for another build", async () => {
    const { base, repo, source, builds } = await fixture();
    const patch = await editAndReview(repo, source, "class Query { int edited; }\n");
    const release = await buildSlots.acquire();
    try {
      const preview = expect(source.preview(patch)).rejects.toThrow(/abort/i);
      await source.remove();
      await preview;
      await expect(NodeFSP.stat(base)).rejects.toThrow(/ENOENT/);
    } finally {
      release();
    }
    // The dropped preview gave its place back.
    await buildSlots.run(async () => {});
    expect(builds).toHaveLength(0);
  });

  it("reviews the diff, builds exactly what was reviewed, keeps it and rolls it back", async () => {
    const { repo, source, builds, jdk } = await fixture();
    expect(await source.edition()).toBeNull();
    const patch = await editAndReview(repo, source, "class Query { int edited; }\n");
    expect(patch).toContain("+class Query { int edited; }");
    expect((await source.status()).changed).toBe(true);

    await expect(source.preview("stale")).rejects.toThrow(/Review them again/);
    const { editionId } = await source.preview(patch);
    expect(builds).toHaveLength(1);
    expect(builds[0]).toContain("-Pproduct-dbeaver-ce");
    expect(builds[0]).toContain("-DskipTests");
    expect((await source.previewEdition())?.appPath).toContain(editionId);
    expect(await source.edition()).toBeNull();

    await source.save();
    const kept = await source.edition();
    expect(kept?.appPath).toContain(editionId);
    expect(kept?.vm).toBe(NodePath.join(jdk, "lib", "libjli.dylib"));
    expect((await source.status()).changed).toBe(false);

    const second = await editAndReview(repo, source, "class Query { int second; }\n");
    await source.preview(second);
    await source.save();
    expect((await source.edition())?.appPath).not.toContain(editionId);

    await source.rollback();
    expect((await source.edition())?.appPath).toContain(editionId);
    expect(
      await NodeFSP.readFile(
        NodePath.join(repo, "plugins", "org.example.sql", "src", "Query.java"),
        "utf8",
      ),
    ).toBe("class Query { int edited; }\n");

    await source.rollback();
    expect(await source.edition()).toBeNull();
    expect(
      await NodeFSP.readFile(
        NodePath.join(repo, "plugins", "org.example.sql", "src", "Query.java"),
        "utf8",
      ),
    ).toBe("class Query {}\n");
  });

  it("refuses to review or build edits outside editable source", async () => {
    const { repo, source, builds } = await fixture();
    await NodeFSP.writeFile(NodePath.join(repo, "pom.xml"), "<project><evil/></project>\n");
    await expect(source.diff()).rejects.toThrow(/outside DBeaver's editable source/);
    await expect(source.preview("anything")).rejects.toThrow(/outside DBeaver's editable source/);
    expect(builds).toHaveLength(0);
  });

  it("includes new files in the diff", async () => {
    const { repo, source } = await fixture();
    await NodeFSP.writeFile(
      NodePath.join(repo, "plugins", "org.example.sql", "src", "Added.java"),
      "class Added {}\n",
    );
    expect(await source.diff()).toContain("Added.java");
  });

  it("will not keep a preview whose source changed after the build", async () => {
    const { repo, source } = await fixture();
    const patch = await editAndReview(repo, source, "class Query { int a; }\n");
    await source.preview(patch);
    await NodeFSP.writeFile(
      NodePath.join(repo, "plugins", "org.example.sql", "src", "Query.java"),
      "class Query { int b; }\n",
    );
    await expect(source.save()).rejects.toThrow(/moved after the preview/);
    expect(await source.edition()).toBeNull();
  });

  it("discard drops unsaved edits and the preview but keeps the saved edition", async () => {
    const { repo, source } = await fixture();
    await source.preview(await editAndReview(repo, source, "class Query { int a; }\n"));
    await source.save();
    const patch = await editAndReview(repo, source, "class Query { int unsaved; }\n");
    await source.preview(patch);
    await source.discard();
    expect((await source.status()).changed).toBe(false);
    expect((await source.status()).previewReady).toBe(false);
    expect(await source.previewEdition()).toBeNull();
    expect(await source.edition()).not.toBeNull();
    expect(
      await NodeFSP.readFile(
        NodePath.join(repo, "plugins", "org.example.sql", "src", "Query.java"),
        "utf8",
      ),
    ).toBe("class Query { int a; }\n");
  });

  it("protects pending changes and refuses rollback until the previous edition is usable", async () => {
    const { base, repo, source } = await fixture();
    await source.preview(await editAndReview(repo, source, "class Query { int one; }\n"));
    await source.save();
    await source.preview(await editAndReview(repo, source, "class Query { int two; }\n"));
    await source.save();
    const activeBefore = (await source.edition())!.appPath;
    const queryPath = NodePath.join(repo, "plugins", "org.example.sql", "src", "Query.java");
    const extraPath = NodePath.join(repo, "plugins", "org.example.sql", "src", "Draft.java");

    await NodeFSP.writeFile(queryPath, "class Query { int draft; }\n");
    await NodeFSP.writeFile(extraPath, "class Draft {}\n");
    expect((await source.status()).canRollback).toBe(false);
    await expect(source.rollback()).rejects.toThrow(/unsaved source changes/);
    expect((await source.edition())!.appPath).toBe(activeBefore);
    expect(await NodeFSP.readFile(queryPath, "utf8")).toBe("class Query { int draft; }\n");
    expect(await NodeFSP.readFile(extraPath, "utf8")).toBe("class Draft {}\n");

    await source.preview(await source.diff());
    expect((await source.status()).canRollback).toBe(false);
    await expect(source.rollback()).rejects.toThrow(/preview before rolling back/);
    expect((await source.edition())!.appPath).toBe(activeBefore);
    await source.discard();

    await checkNativeDiscard(
      source,
      queryPath,
      extraPath,
      "class Query { int guard; }\n",
      "class Extra {}\n",
    );
    await checkNativeRollback(source, base, queryPath, "dbeaver");
  });
});

// oxlint-disable effecttsgo/node-builtin-import -- Exercise real Git private-index verification on isolated repos.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { resolveModAdaptationModel } from "@agent-native/shell/modAdaptationModel";
import { expect, it } from "vite-plus/test";
import { buildModAdaptationBrief, verifyAdaptedWorkspace } from "./ModAdaptation.ts";

function git(cwd: string, args: readonly string[]): string {
  return NodeChildProcess.execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", process.env.PATH]
        .filter(Boolean)
        .join(NodePath.delimiter),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_PAGER: "cat",
    },
  });
}

async function createRepo(files: Record<string, string>) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mod-adaptation-"));
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.name", "Test"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  for (const [rel, content] of Object.entries(files)) {
    const abs = NodePath.join(dir, rel);
    await NodeFSP.mkdir(NodePath.dirname(abs), { recursive: true });
    await NodeFSP.writeFile(abs, content);
  }
  git(dir, ["add", "."]);
  git(dir, ["commit", "-q", "-m", "v1"]);
  const baseTree = git(dir, ["rev-parse", "HEAD^{tree}"]).trim();
  return {
    dir,
    baseTree,
    async cleanup() {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    },
  };
}

it("resolves GPT Sol for ChatGPT and Claude Sonnet for Claude with zero silent substitution", () => {
  expect(
    resolveModAdaptationModel({
      driverKind: "codex",
      availableModels: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-sol"],
    }),
  ).toEqual({
    ok: true,
    driverKind: "codex",
    model: "gpt-6.2-sol",
    scope: "mod-apply-only",
  });

  expect(
    resolveModAdaptationModel({
      driverKind: "claudeAgent",
      availableModels: ["claude-fable-6", "claude-sonnet-5-5"],
    }),
  ).toEqual({
    ok: true,
    driverKind: "claudeAgent",
    model: "claude-sonnet-5-5",
    scope: "mod-apply-only",
  });

  // No silent substitution when Sol or Sonnet is absent on the connected provider.
  const noSol = resolveModAdaptationModel({
    driverKind: "codex",
    availableModels: ["gpt-6.3-astra"],
  });
  expect(noSol.ok).toBe(false);

  const noSonnet = resolveModAdaptationModel({
    driverKind: "claudeAgent",
    availableModels: ["claude-haiku-4-5"],
  });
  expect(noSonnet.ok).toBe(false);

  const other = resolveModAdaptationModel({
    driverKind: "pi",
    availableModels: ["openrouter/~anthropic/claude-sonnet-latest"],
  });
  expect(other.ok).toBe(false);
});

it("verifyAdaptedWorkspace never deletes private-index saved mod files or unrelated untracked files on rejection", async () => {
  const repo = await createRepo({
    "apps/web/src/Original.ts": 'export const label = "baseline";\n',
  });
  const privateIndexDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mod-priv-idx-"));
  try {
    const privateIndex = NodePath.join(privateIndexDir, "private-index");
    const keptFile = NodePath.join(repo.dir, "apps/web/src/KeptMod.ts");
    const unrelatedNote = NodePath.join(repo.dir, "Notes.txt");

    // Record a new mod file in preservedTree via a private index (still untracked in real .git/index).
    const runWithPrivateIndex = (args: readonly string[]) =>
      NodeChildProcess.execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
        cwd: repo.dir,
        encoding: "utf8",
        env: {
          PATH: ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", process.env.PATH]
            .filter(Boolean)
            .join(NodePath.delimiter),
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
          GIT_PAGER: "cat",
          GIT_INDEX_FILE: privateIndex,
        },
      }).trim();

    runWithPrivateIndex(["read-tree", repo.baseTree]);
    await NodeFSP.writeFile(keptFile, "export const keep = 1;\n");
    runWithPrivateIndex(["add", "apps/web/src"]);
    const preservedTree = runWithPrivateIndex(["write-tree"]);
    const userIndexBefore = git(repo.dir, ["write-tree"]).trim();

    // Pre-existing unrelated file outside editable roots.
    await NodeFSP.writeFile(unrelatedNote, "pre-existing, outside editable roots\n");

    const rejectedDisallowed = await verifyAdaptedWorkspace({
      cwd: repo.dir,
      app: "t3",
      baseTree: repo.baseTree,
      preservedTree,
      editableRoots: ["apps/web/src/"],
    });
    expect(rejectedDisallowed.ok).toBe(false);
    if (rejectedDisallowed.ok) throw new Error("expected disallowed-path rejection");
    expect(rejectedDisallowed.reason).toBe("disallowed-path");
    expect(rejectedDisallowed.preservedState).toBe(true);
    // Tracked file, private-index saved mod file, unrelated Notes.txt, and real .git/index are ALL intact.
    expect(
      await NodeFSP.readFile(NodePath.join(repo.dir, "apps/web/src/Original.ts"), "utf8"),
    ).toContain("baseline");
    expect(await NodeFSP.readFile(keptFile, "utf8")).toBe("export const keep = 1;\n");
    expect(await NodeFSP.readFile(unrelatedNote, "utf8")).toBe(
      "pre-existing, outside editable roots\n",
    );
    expect(git(repo.dir, ["write-tree"]).trim()).toBe(userIndexBefore);

    // Also verify empty-adaptation and verification-failed paths leave private-index KeptMod.ts intact.
    await NodeFSP.rm(unrelatedNote, { force: true });
    const rejectedEmpty = await verifyAdaptedWorkspace({
      cwd: repo.dir,
      app: "t3",
      baseTree: repo.baseTree,
      preservedTree,
      editableRoots: ["apps/web/src/"],
    });
    expect(rejectedEmpty.ok).toBe(false);
    if (rejectedEmpty.ok) throw new Error("expected empty-adaptation rejection");
    expect(rejectedEmpty.reason).toBe("empty-adaptation");
    expect(await NodeFSP.readFile(keptFile, "utf8")).toBe("export const keep = 1;\n");
    expect(git(repo.dir, ["write-tree"]).trim()).toBe(userIndexBefore);

    await NodeFSP.writeFile(
      NodePath.join(repo.dir, "apps/web/src/Original.ts"),
      'export const label = "candidate";\n',
    );
    const rejectedVerify = await verifyAdaptedWorkspace({
      cwd: repo.dir,
      app: "t3",
      baseTree: repo.baseTree,
      preservedTree,
      editableRoots: ["apps/web/src/"],
      verify: async () => ({ ok: false, message: "behavioral check failed" }),
    });
    expect(rejectedVerify.ok).toBe(false);
    if (rejectedVerify.ok) throw new Error("expected verification-failed rejection");
    expect(rejectedVerify.reason).toBe("verification-failed");
    expect(await NodeFSP.readFile(keptFile, "utf8")).toBe("export const keep = 1;\n");
    expect(git(repo.dir, ["write-tree"]).trim()).toBe(userIndexBefore);
  } finally {
    await NodeFSP.rm(privateIndexDir, { recursive: true, force: true });
    await repo.cleanup();
  }
});

it("tells the reviewed adaptation agent to leave installs, builds, tests and servers to Desktop", () => {
  const { prompt } = buildModAdaptationBrief("t3", {
    preservedTree: "tree",
    reason: "upstream-drift",
    agentContextMarkdown: "context",
  });
  expect(prompt).toContain(
    "Do not install dependencies or run builds, tests, or dev servers. Desktop builds and verifies the reviewed adaptation after you finish.",
  );
});

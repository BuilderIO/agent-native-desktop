// oxlint-disable effecttsgo/node-builtin-import -- Temporary git fixture tests for Zed Compare syntax helper.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  buildZedCompareSyntaxScript,
  compareSyntaxSources,
  detectSyntaxLanguage,
  formatSyntaxDiffReport,
  ZED_COMPARE_SYNTAX_KEYSTROKE,
  ZED_COMPARE_SYNTAX_MOD_ID,
  ZED_COMPARE_SYNTAX_TASK_LABEL,
  zedCompareSyntaxScriptPath,
} from "./ZedCompareSyntaxSupport.ts";
import {
  createNativeExternalApps,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";
import { ZED_OPEN_WORKSPACE_MOD_ID, zedWorkspaceScriptPath } from "./ZedWorkspaceSupport.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    await NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

const SAMPLE_TS_BEFORE = [
  "// Pricing rules for checkout totals",
  "export interface OrderLine {",
  "  sku: string;",
  "  unitPriceCents: number;",
  "  quantity: number;",
  "  taxable?: boolean;",
  "}",
  "",
  "export interface CheckoutOptions {",
  "  currency: 'USD' | 'EUR';",
  "  freeShippingThreshold: number;",
  "  discountRate: number;",
  "}",
  "",
  "export function calculateCheckoutTotal(lines: readonly OrderLine[], options: CheckoutOptions) {",
  "  const subtotal = lines.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);",
  "  const discount = Math.round(subtotal * options.discountRate);",
  "  const discounted = subtotal - discount;",
  "  const shipping = discounted >= options.freeShippingThreshold ? 0 : 795;",
  "  return { currency: options.currency, subtotal, discount, shipping, total: discounted + shipping };",
  "}",
].join("\n");

const SAMPLE_TS_FORMATTING_ONLY = [
  "/* Reformatted with Prettier + double quotes + trailing commas */",
  "export interface OrderLine {",
  "  sku: string",
  "  unitPriceCents: number",
  "  quantity: number",
  "  taxable?: boolean",
  "}",
  "",
  "export interface CheckoutOptions {",
  '  currency: "USD" | "EUR"',
  "  freeShippingThreshold: number",
  "  discountRate: number",
  "}",
  "",
  "export function calculateCheckoutTotal(",
  "  lines: readonly OrderLine[],",
  "  options: CheckoutOptions,",
  ") {",
  "  const subtotal = lines.reduce(",
  "    (sum, item) => sum + item.unitPriceCents * item.quantity,",
  "    0,",
  "  )",
  "  const discount = Math.round(subtotal * options.discountRate)",
  "  const discounted = subtotal - discount",
  "  const shipping =",
  "    discounted >= options.freeShippingThreshold ? 0 : 795",
  "  return {",
  "    currency: options.currency,",
  "    subtotal,",
  "    discount,",
  "    shipping,",
  "    total: discounted + shipping,",
  "  }",
  "}",
].join("\n");

const SAMPLE_TS_ONE_EXPRESSION_BUG = SAMPLE_TS_FORMATTING_ONLY.replace(
  "discounted >= options.freeShippingThreshold ? 0 : 795",
  "discounted > options.freeShippingThreshold ? 0 : 795",
);

describe("ZedCompareSyntaxSupport", () => {
  it("detects syntax language by file extension", () => {
    expect(detectSyntaxLanguage("src/pricing.ts")).toBe("js-ts");
    expect(detectSyntaxLanguage("src/App.tsx")).toBe("js-ts");
    expect(detectSyntaxLanguage("config/settings.jsonc")).toBe("json");
    expect(detectSyntaxLanguage("styles/theme.css")).toBe("css");
    expect(detectSyntaxLanguage("public/index.html")).toBe("html");
    expect(detectSyntaxLanguage("src/main.rs")).toBe("generic");
  });

  it("ignores formatting-only edits across line wraps, quotes, semicolons and trailing commas", () => {
    const result = compareSyntaxSources(
      SAMPLE_TS_BEFORE,
      SAMPLE_TS_FORMATTING_ONLY,
      "src/pricing.ts",
    );
    expect(result.language).toBe("js-ts");
    expect(result.rawChangedLines).toBeGreaterThan(20);
    expect(result.changes).toHaveLength(0);

    const report = formatSyntaxDiffReport(result, { color: false });
    expect(report).toContain("No syntax changes");
    expect(report).toContain("formatting lines ignored");
  });

  it("treats parentheses around a lone arrow parameter as formatting", () => {
    const result = compareSyntaxSources(
      "const f = items.map(i => i.price);\n",
      "const f = items\n  .map((i) => i.price);\n",
      "src/pricing.ts",
    );
    expect(result.changes).toHaveLength(0);
    const real = compareSyntaxSources(
      "const f = x => x + 1;\n",
      "const f = (x) => x + 2;\n",
      "a.ts",
    );
    expect(real.changes).toHaveLength(1);
  });

  it("isolates the single changed expression inside a heavily reformatted TypeScript file", () => {
    const result = compareSyntaxSources(
      SAMPLE_TS_BEFORE,
      SAMPLE_TS_ONE_EXPRESSION_BUG,
      "src/pricing.ts",
    );
    expect(result.rawChangedLines).toBeGreaterThan(20);
    expect(result.formattingLinesHidden).toBeGreaterThan(20);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.beforeTokens.map((t) => t.raw)).toEqual([">="]);
    expect(result.changes[0]?.afterTokens.map((t) => t.raw)).toEqual([">"]);
    expect(result.changes[0]?.afterStartLine).toBe(26);

    const report = formatSyntaxDiffReport(result, { color: false });
    expect(report).toContain("1 expression changed");
    expect(report).toContain("src/pricing.ts:26:");
    expect(report).toContain(">= -> >");
  });

  it("supports JSON, CSS and HTML structural comparisons", () => {
    const jsonDiff = compareSyntaxSources(
      '{"retries":3,"region":"us-west"}\n',
      '{\n  // reformatted\n  "retries": 5,\n  "region": "us-west",\n}\n',
      "config.jsonc",
    );
    expect(jsonDiff.changes).toHaveLength(1);
    expect(jsonDiff.changes[0]?.beforeTokens.map((t) => t.raw)).toEqual(["3"]);
    expect(jsonDiff.changes[0]?.afterTokens.map((t) => t.raw)).toEqual(["5"]);

    const cssDiff = compareSyntaxSources(
      ".btn{padding:8px 12px;color:#fff}",
      ".btn {\n  padding: 8px 16px;\n  color: #fff;\n}\n",
      "button.css",
    );
    expect(cssDiff.changes).toHaveLength(1);
    expect(cssDiff.changes[0]?.beforeTokens.map((t) => t.raw)).toEqual(["12px"]);
    expect(cssDiff.changes[0]?.afterTokens.map((t) => t.raw)).toEqual(["16px"]);

    const htmlDiff = compareSyntaxSources(
      "<button class='primary' disabled>Save</button>",
      '<button\n  class="danger"\n  disabled\n>\n  Save\n</button>',
      "dialog.html",
    );
    expect(htmlDiff.changes).toHaveLength(1);
    expect(htmlDiff.changes[0]?.beforeTokens.map((t) => t.raw)).toEqual(["'primary'"]);
    expect(htmlDiff.changes[0]?.afterTokens.map((t) => t.raw)).toEqual(['"danger"']);
  });

  it("executes the generated helper script against a real git repository", async () => {
    const root = await makeTempDir("an-zed-compare-syntax-git-");
    const repoDir = NodePath.join(root, "repo");
    const binDir = NodePath.join(root, "bin");
    await NodeFSP.mkdir(NodePath.join(repoDir, "src"), { recursive: true });
    await NodeFSP.mkdir(binDir, { recursive: true });

    const pricingFile = NodePath.join(repoDir, "src", "pricing.ts");
    await NodeFSP.writeFile(pricingFile, SAMPLE_TS_BEFORE, "utf8");

    await execFileAsync("git", ["init", "-q"], { cwd: repoDir });
    await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: repoDir });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
    await execFileAsync("git", ["add", "src/pricing.ts"], { cwd: repoDir });
    await execFileAsync("git", ["commit", "-q", "-m", "initial"], { cwd: repoDir });

    await NodeFSP.writeFile(pricingFile, SAMPLE_TS_ONE_EXPRESSION_BUG, "utf8");

    const scriptPath = NodePath.join(binDir, "an-zed-compare-syntax.sh");
    const script = buildZedCompareSyntaxScript([
      "#!/bin/sh",
      "set -eu",
      `runtime=${JSON.stringify(process.execPath)}`,
    ]);
    await NodeFSP.writeFile(scriptPath, script, { encoding: "utf8", mode: 0o700 });

    const { stdout: jsonStdout } = await execFileAsync(
      "/bin/sh",
      [scriptPath, "--builtin", "--json"],
      {
        cwd: repoDir,
        env: { ...process.env, ZED_FILE: pricingFile },
      },
    );
    const payload = JSON.parse(jsonStdout) as {
      displayPath: string;
      engine: string;
      changes: Array<{
        afterStartLine: number;
        beforeTokens: Array<{ raw: string }>;
        afterTokens: Array<{ raw: string }>;
      }>;
      formattingLinesHidden: number;
    };
    expect(payload.displayPath).toBe("src/pricing.ts");
    expect(payload.engine).toBe("builtin");
    expect(payload.formattingLinesHidden).toBeGreaterThan(20);
    expect(payload.changes).toHaveLength(1);
    expect(payload.changes[0]?.beforeTokens.map((t) => t.raw)).toEqual([">="]);
    expect(payload.changes[0]?.afterTokens.map((t) => t.raw)).toEqual([">"]);

    const { stdout: textStdout } = await execFileAsync(
      "/bin/sh",
      [scriptPath, "--builtin", "--no-color"],
      {
        cwd: repoDir,
        env: { ...process.env, ZED_FILE: pricingFile },
      },
    );
    expect(textStdout).toContain("Compare syntax · src/pricing.ts (HEAD -> working tree)");
    expect(textStdout).toContain("1 expression changed");
    expect(textStdout).toContain("src/pricing.ts:26:");

    // Also works when ZED_FILE is unset (e.g. triggered from Project Panel or terminal dock).
    const { stdout: workspaceStdout } = await execFileAsync(
      "/bin/sh",
      [scriptPath, "--builtin", "--no-color"],
      {
        cwd: repoDir,
        env: { ...process.env, ZED_FILE: "", ZED_WORKTREE_ROOT: repoDir },
      },
    );
    expect(workspaceStdout).toContain("Compare syntax · src/pricing.ts (HEAD -> working tree)");
    expect(workspaceStdout).toContain("1 expression changed");
  });

  it("installs and cleanly reverts Compare syntax in Zed's isolated profile alongside Open workspace", async () => {
    const userDataDir = await makeTempDir("an-zed-compare-profile-");
    const fakeSystemZed = NodePath.join(userDataDir, "system-apps", "Zed.app");
    await NodeFSP.mkdir(NodePath.join(fakeSystemZed, "Contents", "MacOS"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(fakeSystemZed, "Contents", "MacOS", "zed"),
      "#!/bin/sh\nexit 0\n",
      { mode: 0o755 },
    );

    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS.zed;
    const runner: NativeExternalRunner = {
      execFile: async (file, args) => {
        if (file === "/usr/bin/codesign" && args[0] === "-dv") {
          return {
            stdout: "",
            stderr: `Identifier=${manifest.bundleId}\nTeamIdentifier=${manifest.teamId}\n`,
          };
        }
        if (file === "/usr/bin/codesign") {
          return { stdout: "", stderr: "" };
        }
        if (file === "/usr/bin/defaults") {
          return { stdout: "1.33.0\n", stderr: "" };
        }
        return { stdout: "", stderr: "" };
      },
      spawn: () => ({ pid: process.pid, exitCode: null, signalCode: null }),
      fetchImpl: async () => new Response(null, { status: 404 }),
      systemSearchPaths: { zed: [fakeSystemZed] },
    };

    const manager = createNativeExternalApps(userDataDir, true, runner);

    const initial = await manager.setMod("zed", ZED_OPEN_WORKSPACE_MOD_ID, true);
    expect(initial.enabledMods).toContain(ZED_OPEN_WORKSPACE_MOD_ID);

    const enabled = await manager.setMod("zed", ZED_COMPARE_SYNTAX_MOD_ID, true);
    expect(enabled.enabledMods).toEqual(
      expect.arrayContaining([ZED_OPEN_WORKSPACE_MOD_ID, ZED_COMPARE_SYNTAX_MOD_ID]),
    );

    const tasksPath = NodePath.join(enabled.profileDir, "config", "tasks.json");
    const keymapPath = NodePath.join(enabled.profileDir, "config", "keymap.json");
    const helperPath = zedCompareSyntaxScriptPath(enabled.profileDir);
    const workspaceHelperPath = zedWorkspaceScriptPath(enabled.profileDir);

    expect(NodeFS.existsSync(helperPath)).toBe(true);
    expect(NodeFS.existsSync(workspaceHelperPath)).toBe(true);

    const tasks = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<{ label: string }>;
    expect(tasks.map((t) => t.label)).toEqual(
      expect.arrayContaining(["Open workspace", ZED_COMPARE_SYNTAX_TASK_LABEL]),
    );

    const keymap = JSON.parse(await NodeFSP.readFile(keymapPath, "utf8")) as Array<{
      bindings: Record<string, unknown>;
    }>;
    expect(
      keymap.some((entry) => Object.hasOwn(entry.bindings, ZED_COMPARE_SYNTAX_KEYSTROKE)),
    ).toBe(true);

    const disabled = await manager.setMod("zed", ZED_COMPARE_SYNTAX_MOD_ID, false);
    expect(disabled.enabledMods).toEqual([ZED_OPEN_WORKSPACE_MOD_ID]);
    expect(NodeFS.existsSync(helperPath)).toBe(false);
    expect(NodeFS.existsSync(workspaceHelperPath)).toBe(true);

    const tasksAfter = JSON.parse(await NodeFSP.readFile(tasksPath, "utf8")) as Array<{
      label: string;
    }>;
    expect(tasksAfter.map((t) => t.label)).toEqual(["Open workspace"]);

    const keymapAfter = JSON.parse(await NodeFSP.readFile(keymapPath, "utf8")) as Array<{
      bindings: Record<string, unknown>;
    }>;
    expect(
      keymapAfter.some((entry) => Object.hasOwn(entry.bindings, ZED_COMPARE_SYNTAX_KEYSTROKE)),
    ).toBe(false);
  });
});

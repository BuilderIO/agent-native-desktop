// Builds a DBeaver plugin from the unified mod package against an installed DBeaver and runs its Java tests.
//   node native/dbeaver-assistant/build.ts --jdk <JDK home> --dbeaver <DBeaver.app/Contents/Eclipse> [--package <dir>] [--out <jar>] [--check] [--skip-tests]
// --check rebuilds and fails unless the result matches the committed jar and manifest jarSha256 byte for byte.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { readModPackage } from "../../agent-native/upstream/packages/mods/desktop/modPackage.ts";

const here = import.meta.dirname;
const defaultPackage = NodePath.resolve(
  here,
  "../../agent-native/upstream/mods/dbeaver/dbeaver-assistant",
);
const { values } = NodeUtil.parseArgs({
  options: {
    jdk: { type: "string" },
    dbeaver: { type: "string" },
    package: { type: "string" },
    out: { type: "string" },
    check: { type: "boolean", default: false },
    "skip-tests": { type: "boolean", default: false },
  },
});
if (!values.jdk || !values.dbeaver) throw new Error("Pass --jdk and --dbeaver.");

const packageDir = NodePath.resolve(values.package ?? defaultPackage);
const pkg = readModPackage(packageDir);
const mermaid = pkg.manifest.id === "dbeaver-copy-mermaid";
const compare = pkg.manifest.id === "dbeaver-compare-results";
const plugin = compare ? "compare" : mermaid ? "mermaid" : "assistant";
const committed = NodePath.resolve(here, `../../agent-native/upstream/mods/dbeaver/${plugin}.jar`);
if (
  pkg.manifest.app !== "dbeaver" ||
  (!compare && !mermaid && pkg.manifest.id !== "dbeaver-assistant") ||
  pkg.manifest.kind !== "compiled" ||
  pkg.manifest.defaultOn
) {
  throw new Error("Invalid DBeaver mod package identity.");
}

const javac = NodePath.join(values.jdk, "bin/javac");
const jar = NodePath.join(values.jdk, "bin/jar");
const plugins = NodePath.join(values.dbeaver, "plugins");
const classpath = NodeFS.readdirSync(plugins)
  .filter((name) => name.endsWith(".jar"))
  .sort()
  .map((name) => NodePath.join(plugins, name))
  .join(":");

const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "dbeaver-" + plugin + "-"));
try {
  const srcRoot = NodePath.join(work, "src-tree");
  const classes = NodePath.join(work, "classes");
  const stage = NodePath.join(work, "stage");
  const testClasses = NodePath.join(work, "test");
  NodeFS.mkdirSync(srcRoot);
  NodeFS.mkdirSync(classes);
  NodeFS.mkdirSync(testClasses);

  NodeChildProcess.execFileSync("git", ["apply", NodePath.join(packageDir, "changes.patch")], {
    cwd: srcRoot,
    env: { ...process.env, GIT_CEILING_DIRECTORIES: work },
    stdio: "inherit",
  });

  const javaDir = NodePath.join(srcRoot, "src/com/agentnative/dbeaver", plugin);
  const sources = NodeFS.readdirSync(javaDir)
    .filter((name) => name.endsWith(".java"))
    .sort()
    .map((name) => NodePath.join(javaDir, name));
  if (sources.length === 0) throw new Error("No Java sources materialized from changes.patch.");

  NodeChildProcess.execFileSync(
    javac,
    ["--release", "21", "-Xlint:all", "-Xlint:-path", "-d", classes, "-cp", classpath, ...sources],
    { stdio: "inherit" },
  );

  if (!values["skip-tests"]) {
    NodeChildProcess.execFileSync(
      javac,
      [
        "--release",
        "21",
        "-Xlint:-path",
        "-d",
        testClasses,
        "-cp",
        `${classes}:${classpath}`,
        NodePath.join(
          srcRoot,
          compare
            ? "test/ComparisonTest.java"
            : mermaid
              ? "test/DiagramTest.java"
              : "test/BridgeTest.java",
        ),
      ],
      { stdio: "inherit" },
    );
    const bundledJre = NodePath.join(values.dbeaver, "jre/Contents/Home/bin/java");
    const runtime = NodeFS.existsSync(bundledJre)
      ? bundledJre
      : NodePath.join(values.jdk, "bin/java");
    const gsonJar = NodeFS.readdirSync(plugins).find((name) => name.startsWith("com.google.gson_"));
    if (!compare && !mermaid && !gsonJar)
      throw new Error("Could not find com.google.gson plugin jar.");
    NodeChildProcess.execFileSync(
      runtime,
      [
        "-cp",
        [testClasses, classes, ...(gsonJar ? [NodePath.join(plugins, gsonJar)] : [])].join(
          NodePath.delimiter,
        ),
        compare
          ? "com.agentnative.dbeaver.compare.ComparisonTest"
          : mermaid
            ? "com.agentnative.dbeaver.mermaid.DiagramTest"
            : "BridgeTest",
      ],
      { stdio: "inherit" },
    );
  }

  NodeFS.cpSync(classes, stage, { recursive: true });
  NodeFS.cpSync(NodePath.join(srcRoot, "plugin.xml"), NodePath.join(stage, "plugin.xml"));
  const built = NodePath.join(work, plugin + ".jar");
  NodeChildProcess.execFileSync(
    jar,
    [
      "--create",
      "--file",
      built,
      "--manifest",
      NodePath.join(srcRoot, "META-INF/MANIFEST.MF"),
      "--date",
      "2026-01-01T00:00:00Z",
      "-C",
      stage,
      ".",
    ],
    { stdio: "inherit" },
  );
  const digest = (path: string) =>
    NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(path)).digest("hex");
  const builtDigest = digest(built);
  console.log(`${plugin}.jar sha256 ${builtDigest}`);
  if (values.check) {
    if (builtDigest !== digest(committed)) {
      throw new Error("The committed plugin JAR does not match this source.");
    }
    if (
      typeof pkg.manifest.metadata?.jarSha256 === "string" &&
      builtDigest !== pkg.manifest.metadata.jarSha256
    ) {
      throw new Error("The built plugin JAR does not match mod.json metadata.jarSha256.");
    }
    console.log("committed jar matches");
  } else {
    const out = NodePath.resolve(values.out ?? committed);
    NodeFS.mkdirSync(NodePath.dirname(out), { recursive: true });
    NodeFS.writeFileSync(out, NodeFS.readFileSync(built));
    console.log(`wrote ${out}`);
  }
} finally {
  NodeFS.rmSync(work, { recursive: true, force: true });
}

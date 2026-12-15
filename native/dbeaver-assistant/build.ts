// Builds the DBeaver assistant bundle against an installed DBeaver and runs its Java tests.
//   node native/dbeaver-assistant/build.ts --jdk <JDK home> --dbeaver <DBeaver.app/Contents/Eclipse> [--out <jar>] [--check]
// --check rebuilds and fails unless the result matches the committed jar byte for byte.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const here = import.meta.dirname;
const committed = NodePath.resolve(here, "../../agent-native/mods/dbeaver/assistant.jar");
const { values } = NodeUtil.parseArgs({
  options: {
    jdk: { type: "string" },
    dbeaver: { type: "string" },
    out: { type: "string" },
    check: { type: "boolean", default: false },
  },
});
if (!values.jdk || !values.dbeaver) throw new Error("Pass --jdk and --dbeaver.");

const javac = NodePath.join(values.jdk, "bin/javac");
const jar = NodePath.join(values.jdk, "bin/jar");
const plugins = NodePath.join(values.dbeaver, "plugins");
const classpath = NodeFS.readdirSync(plugins)
  .filter((name) => name.endsWith(".jar"))
  .sort()
  .map((name) => NodePath.join(plugins, name))
  .join(":");

const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "dbeaver-assistant-"));
try {
  const classes = NodePath.join(work, "classes");
  const stage = NodePath.join(work, "stage");
  const testClasses = NodePath.join(work, "test");
  NodeFS.mkdirSync(classes);
  NodeFS.mkdirSync(testClasses);
  const sources = NodeFS.readdirSync(
    NodePath.join(here, "src/com/agentnative/dbeaver/assistant"),
  ).map((name) => NodePath.join(here, "src/com/agentnative/dbeaver/assistant", name));
  NodeChildProcess.execFileSync(
    javac,
    ["--release", "21", "-Xlint:all", "-Xlint:-path", "-d", classes, "-cp", classpath, ...sources],
    { stdio: "inherit" },
  );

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
      NodePath.join(here, "test/BridgeTest.java"),
    ],
    { stdio: "inherit" },
  );
  const runtime = NodePath.join(values.dbeaver, "jre/Contents/Home/bin/java");
  NodeChildProcess.execFileSync(
    runtime,
    [
      "-cp",
      `${testClasses}:${classes}:${NodePath.join(
        plugins,
        NodeFS.readdirSync(plugins).find((name) => name.startsWith("com.google.gson_"))!,
      )}`,
      "BridgeTest",
    ],
    { stdio: "inherit" },
  );

  NodeFS.cpSync(classes, stage, { recursive: true });
  NodeFS.cpSync(NodePath.join(here, "plugin.xml"), NodePath.join(stage, "plugin.xml"));
  const built = NodePath.join(work, "assistant.jar");
  NodeChildProcess.execFileSync(
    jar,
    [
      "--create",
      "--file",
      built,
      "--manifest",
      NodePath.join(here, "META-INF/MANIFEST.MF"),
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
  console.log(`assistant.jar sha256 ${digest(built)}`);
  if (values.check) {
    if (digest(built) !== digest(committed))
      throw new Error("The committed assistant.jar does not match this source.");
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

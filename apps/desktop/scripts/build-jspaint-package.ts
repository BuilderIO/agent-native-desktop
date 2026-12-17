// Packs JS Paint's pinned upstream commit into the web zip the Store installs, then proves
// it installs and serves through the app's own package installer. Run only on a disposable
// worker without signing or publishing permissions.
// Usage: node apps/desktop/scripts/build-jspaint-package.ts <out-dir>
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { jspaintSource } from "@agent-native/shell/jspaintSource";
import { createLauncherPackages } from "../src/electron/LauncherPackages.ts";

const outArg = process.argv[2];
if (!outArg) {
  console.error("Usage: build-jspaint-package.ts <out-dir>");
  process.exit(2);
}
const out = NodePath.resolve(outArg);
const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "jspaint-package-"));
const git = (...args: string[]) =>
  NodeChildProcess.execFileSync("git", args, { cwd: NodePath.join(work, "source"), stdio: "pipe" });
try {
  NodeFS.mkdirSync(NodePath.join(work, "source"));
  git("init", "-q");
  git("fetch", "-q", "--depth=1", jspaintSource.upstream + ".git", jspaintSource.revision);
  git("checkout", "-q", "--detach", jspaintSource.revision);
  if (git("rev-parse", "HEAD").toString().trim() !== jspaintSource.revision)
    throw new Error("The checkout is not the pinned revision.");

  const stage = NodePath.join(work, "jspaint");
  for (const name of jspaintSource.files)
    NodeFS.cpSync(NodePath.join(work, "source", name), NodePath.join(stage, name), {
      recursive: true,
      verbatimSymlinks: true,
    });
  NodeFS.mkdirSync(out, { recursive: true });
  const archive = NodePath.join(out, `jspaint-web-${jspaintSource.version}.zip`);
  NodeFS.rmSync(archive, { force: true });
  // Without -y a symbolic link is stored as its target's bytes, and the installer refuses links.
  NodeChildProcess.execFileSync("zip", ["-X", "-q", "-r", archive, "."], { cwd: stage });
  const data = NodeFS.readFileSync(archive);
  const release = {
    version: jspaintSource.version,
    url: "https://release.invalid/jspaint.zip",
    sha256: NodeCrypto.hash("sha256", data),
  };

  // Install and serve the archive exactly as the app would.
  globalThis.fetch = async () =>
    new Response(new Uint8Array(data), { headers: { "content-length": String(data.length) } });
  const packages = createLauncherPackages(NodePath.join(work, "device"), "t3code://app", [
    { id: jspaintSource.id, web: release },
  ]);
  try {
    const installed = await packages.ensure(jspaintSource.id, "manual");
    if (installed.version !== jspaintSource.version)
      throw new Error("The package did not install.");
    const page = await packages.serve(new Request("t3code://jspaint.artcraft.invalid/"));
    if (page.status !== 200 || !(await page.text()).includes("JS Paint"))
      throw new Error("index.html did not serve.");
    // Every packaged file must serve with the bytes that were packed.
    const files = NodeFS.readdirSync(stage, { recursive: true, withFileTypes: true }).filter(
      (entry) => entry.isFile(),
    );
    for (const entry of files) {
      const path = NodePath.join(entry.parentPath, entry.name);
      const name = NodePath.relative(stage, path).split(NodePath.sep).map(encodeURIComponent);
      if (name.join("/") === "index.html") continue;
      const response = await packages.serve(
        new Request("t3code://jspaint.artcraft.invalid/" + name.join("/")),
      );
      const body = Buffer.from(await response.arrayBuffer());
      if (response.status !== 200 || !body.equals(NodeFS.readFileSync(path)))
        throw new Error(`${name.join("/")} did not serve as packed.`);
    }
    console.error(`Served ${files.length} packaged files.`);
  } finally {
    packages.close();
  }

  const record = { ...release, size: data.length, revision: jspaintSource.revision };
  NodeFS.writeFileSync(
    NodePath.join(out, `jspaint-web-${jspaintSource.version}.json`),
    JSON.stringify(record, null, 2) + "\n",
  );
  console.log(JSON.stringify(record));
} finally {
  NodeFS.rmSync(work, { recursive: true, force: true });
}

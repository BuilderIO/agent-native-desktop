// oxlint-disable effecttsgo/node-builtin-import -- Each run installs into a real temporary folder with a stand-in interpreter.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { installPythonPackages, pythonRuntimeEnv } from "./LocalWebPython.ts";
import { downloadPinned } from "./T3BuildTools.ts";

vi.mock("./T3BuildTools.ts", () => ({ downloadPinned: vi.fn() }));

const packages = {
  lock: { url: "https://example.test/requirements.lock", bytes: 10, sha256: "a".repeat(64) },
  wheel: {
    url: "https://example.test/packages/app-1.0-py3-none-any.whl",
    bytes: 10,
    sha256: "b".repeat(64),
  },
};

// A stand-in interpreter: it records how it was called, and fails when told to. The installer
// passes a clean environment, so the record and the switch are files next to the stand-in.
const script = `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(__dirname + "/calls", JSON.stringify({ args: process.argv.slice(2), env: process.env }) + "\\n");
if (fs.existsSync(__dirname + "/fail")) process.exit(1);
`;

let folder: string;
beforeEach(async () => {
  folder = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "anw-py-"));
  vi.mocked(downloadPinned).mockImplementation(async (_spec, destination) => {
    await NodeFSP.writeFile(destination, "x", { flag: "wx" });
  });
});
afterEach(async () => {
  vi.clearAllMocks();
  await NodeFSP.rm(folder, { recursive: true, force: true });
});

async function stand() {
  const python = NodePath.join(folder, "python");
  await NodeFSP.writeFile(python, script, { mode: 0o700 });
  return python;
}

it("installs the hash-locked packages and then the pinned wheel, wheels only, in a clean environment", async () => {
  const python = await stand();
  await installPythonPackages(packages, python, folder, new AbortController().signal);
  const calls = (await NodeFSP.readFile(NodePath.join(folder, "calls"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { args: string[]; env: Record<string, string> });
  expect(calls).toHaveLength(2);
  for (const { args, env } of calls) {
    expect(args.slice(0, 3)).toEqual(["-m", "pip", "install"]);
    expect(args).toEqual(
      expect.arrayContaining(["--require-hashes", "--no-deps", "--no-cache-dir"]),
    );
    expect(args[args.indexOf("--only-binary") + 1]).toBe(":all:");
    expect(args[args.indexOf("--target") + 1]).toBe(NodePath.join(folder, "site"));
    expect(env.PIP_CONFIG_FILE).toBe("/dev/null");
    expect(env.PYTHONNOUSERSITE).toBe("1");
    expect(env.HOME).toBe(NodePath.join(folder, ".pip", "home"));
  }
  expect(calls[0]!.args).toContain("--index-url");
  expect(calls[1]!.args).toContain("--no-index");
  expect(vi.mocked(downloadPinned).mock.calls.map(([spec]) => spec.hash)).toEqual([
    packages.lock.sha256,
    packages.wheel.sha256,
  ]);
  // Nothing from the install stays behind except the packages themselves.
  await expect(NodeFSP.stat(NodePath.join(folder, ".pip"))).rejects.toThrow();
});

it("unpacks a pinned source archive, patches it and checks every patched file", async () => {
  const python = await stand();
  const tree = NodePath.join(folder, "upstream", "app-1");
  await NodeFSP.mkdir(tree, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(tree, "main.py"), "tcp\n");
  const archive = NodePath.join(folder, "source.tar.gz");
  NodeChildProcess.execFileSync("/usr/bin/tar", [
    "-czf",
    archive,
    "-C",
    NodePath.dirname(tree),
    "app-1",
  ]);
  vi.mocked(downloadPinned).mockImplementation(async (_spec, destination) => {
    await NodeFSP.copyFile(archive, destination);
  });
  const source = {
    archive: { url: "https://example.test/app.tar.gz", bytes: 1000, sha256: "c".repeat(64) },
    patch: "--- a/main.py\n+++ b/main.py\n@@ -1 +1 @@\n-tcp\n+unix\n",
    patched: { "main.py": NodeCrypto.createHash("sha256").update("unix\n").digest("hex") },
  };
  const signal = new AbortController().signal;
  const lock = { text: "pkg==1 --hash=sha256:" + "d".repeat(64) + "\n" };
  const stage = NodePath.join(folder, "stage");
  await installPythonPackages({ lock, source }, python, stage, signal);
  expect(await NodeFSP.readFile(NodePath.join(stage, "app", "main.py"), "utf8")).toBe("unix\n");
  const calls = (await NodeFSP.readFile(NodePath.join(folder, "calls"), "utf8")).trim().split("\n");
  expect(calls).toHaveLength(1);
  const wrong = { ...source, patched: { "main.py": "0".repeat(64) } };
  await expect(
    installPythonPackages({ lock, source: wrong }, python, NodePath.join(folder, "other"), signal),
  ).rejects.toThrow("Could not install the app's packages");
});

it("refuses a package that is not served over https and an unexpected wheel name", async () => {
  const python = await stand();
  const signal = new AbortController().signal;
  await expect(
    installPythonPackages(
      { ...packages, lock: { ...packages.lock, url: "http://example.test/l" } },
      python,
      folder,
      signal,
    ),
  ).rejects.toThrow("https");
  await expect(
    installPythonPackages(
      { ...packages, wheel: { ...packages.wheel, url: "https://example.test/app.zip" } },
      python,
      folder,
      signal,
    ),
  ).rejects.toThrow("wheel");
  expect(downloadPinned).not.toHaveBeenCalled();
});

it("reports a failed install in plain words and still cleans up", async () => {
  const python = await stand();
  await NodeFSP.writeFile(NodePath.join(folder, "fail"), "");
  await expect(
    installPythonPackages(packages, python, folder, new AbortController().signal),
  ).rejects.toThrow("Could not install the app's packages");
  await expect(NodeFSP.stat(NodePath.join(folder, ".pip"))).rejects.toThrow();
});

it("keeps the app's module path to its own packages", () => {
  expect(pythonRuntimeEnv("/runtime")).toEqual({
    PYTHONPATH: "/runtime/site",
    PYTHONNOUSERSITE: "1",
    PYTHONSAFEPATH: "1",
    PYTHONDONTWRITEBYTECODE: "1",
  });
});

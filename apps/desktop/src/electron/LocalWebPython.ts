// oxlint-disable effecttsgo/node-builtin-import -- The launcher installs a pinned Python app into its own private runtime folder.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { downloadPinned } from "./T3BuildTools.ts";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const PACKAGE_INSTALL_TIMEOUT_MS = 900_000;

export interface PinnedDownload {
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

// A pinned source archive for an app that publishes no wheel. It is unpacked into `<folder>/app`,
// patched with the given unified diff, and every patched file must then match its digest.
export interface PinnedSource {
  readonly archive: PinnedDownload;
  readonly patch: string;
  readonly patched: Readonly<Record<string, string>>;
}

// What a Python app adds to a manifest: the interpreter is the manifest's own release. The lock
// lists every dependency with its hashes (downloaded, or carried in the manifest as text), and the
// app itself is either a wheel or a patched source archive. Nothing else is resolved or built.
export type LocalWebPythonPackages = {
  readonly lock: PinnedDownload | { readonly text: string };
} & (
  | { readonly wheel: PinnedDownload; readonly source?: never }
  | { readonly source: PinnedSource; readonly wheel?: never }
);

const PYTHON_SITE_FOLDER = "site";
export const PYTHON_SOURCE_FOLDER = "app";

// Installs the app into `<folder>/site`. Missing or mismatched hashes fail the install, and only
// prebuilt wheels are accepted, so no package runs a build script on the person's machine.
export async function installPythonPackages(
  packages: LocalWebPythonPackages,
  python: string,
  folder: string,
  signal: AbortSignal,
) {
  const downloads = [
    "url" in packages.lock ? packages.lock : undefined,
    packages.wheel ?? packages.source.archive,
  ];
  if (!downloads.every((pinned) => !pinned || pinned.url.startsWith("https://")))
    throw new Error("The Python packages must come from https.");
  const work = NodePath.join(folder, ".pip");
  const wheelName = packages.wheel
    ? NodePath.posix.basename(new URL(packages.wheel.url).pathname)
    : undefined;
  if (
    wheelName !== undefined &&
    !/^[A-Za-z0-9_.]+-[A-Za-z0-9_.!+]+-[A-Za-z0-9_.]+-[A-Za-z0-9_.]+-[A-Za-z0-9_.]+\.whl$/.test(
      wheelName,
    )
  )
    throw new Error("The app wheel has an unexpected name.");
  await NodeFSP.mkdir(NodePath.join(work, "home"), { recursive: true, mode: 0o700 });
  await NodeFSP.mkdir(NodePath.join(work, "tmp"), { recursive: true, mode: 0o700 });
  const lock = NodePath.join(work, "requirements.lock");
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(PACKAGE_INSTALL_TIMEOUT_MS)]);
  if ("text" in packages.lock)
    await NodeFSP.writeFile(lock, packages.lock.text, { flag: "wx", mode: 0o600 });
  else
    await downloadPinned(
      {
        title: "the app's package list",
        url: packages.lock.url,
        bytes: packages.lock.bytes,
        hash: packages.lock.sha256,
      },
      lock,
      bounded,
    );
  let wheelRequirement: string | undefined;
  if (packages.wheel) {
    const wheel = NodePath.join(work, wheelName!);
    await downloadPinned(
      {
        title: "the app",
        url: packages.wheel.url,
        bytes: packages.wheel.bytes,
        hash: packages.wheel.sha256,
      },
      wheel,
      bounded,
    );
    wheelRequirement = NodePath.join(work, "wheel.txt");
    await NodeFSP.writeFile(wheelRequirement, `${wheel} --hash=sha256:${packages.wheel.sha256}\n`, {
      flag: "wx",
      mode: 0o600,
    });
  }
  // A clean environment: no pip configuration, user site, proxy or index from the person's own setup.
  const env = {
    HOME: NodePath.join(work, "home"),
    TMPDIR: NodePath.join(work, "tmp"),
    PATH: "/usr/bin:/bin",
    LANG: "en_US.UTF-8",
    PIP_CONFIG_FILE: "/dev/null",
    PIP_NO_INPUT: "1",
    PIP_DISABLE_PIP_VERSION_CHECK: "1",
    PYTHONNOUSERSITE: "1",
    PYTHONSAFEPATH: "1",
  };
  const target = NodePath.join(folder, PYTHON_SITE_FOLDER);
  const common = [
    "-m",
    "pip",
    "install",
    "--require-hashes",
    "--only-binary",
    ":all:",
    "--no-deps",
    "--no-cache-dir",
    "--target",
    target,
  ];
  try {
    if (packages.source) await unpackSource(packages.source, folder, work, bounded);
    await exec(python, [...common, "--index-url", "https://pypi.org/simple", "-r", lock], {
      env,
      cwd: work,
      signal: bounded,
      maxBuffer: 1024 * 1024,
    });
    if (wheelRequirement)
      await exec(python, [...common, "--no-index", "-r", wheelRequirement], {
        env,
        cwd: work,
        signal: bounded,
        maxBuffer: 1024 * 1024,
      });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error("Could not install the app's packages. Check your connection and try again.", {
      cause: error,
    });
  } finally {
    await NodeFSP.rm(work, { recursive: true, force: true });
  }
}

async function unpackSource(
  source: PinnedSource,
  folder: string,
  work: string,
  signal: AbortSignal,
) {
  const archive = NodePath.join(work, "source.tar.gz");
  await downloadPinned(
    {
      title: "the app",
      url: source.archive.url,
      bytes: source.archive.bytes,
      hash: source.archive.sha256,
    },
    archive,
    signal,
  );
  const target = NodePath.join(folder, PYTHON_SOURCE_FOLDER);
  await NodeFSP.mkdir(target, { mode: 0o700 });
  const options = { env: { PATH: "/usr/bin:/bin" }, signal };
  await exec("/usr/bin/tar", ["-xzf", archive, "-C", target, "--strip-components=1"], options);
  const patch = NodePath.join(work, "app.patch");
  await NodeFSP.writeFile(patch, source.patch, { flag: "wx", mode: 0o600 });
  await exec("/usr/bin/patch", ["-p1", "-s", "-N", "-d", target, "-i", patch], options);
  for (const [file, sha256] of Object.entries(source.patched)) {
    const data = await NodeFSP.readFile(NodePath.join(target, file));
    if (NodeCrypto.createHash("sha256").update(data).digest("hex") !== sha256)
      throw new Error("The app's source did not match after patching.");
  }
}

// The app imports from its own site folder only. The person's folders, the profile (which is the
// app's working directory) and any user site stay out of the module path.
export function pythonRuntimeEnv(folder: string): Record<string, string> {
  return {
    PYTHONPATH: NodePath.join(folder, PYTHON_SITE_FOLDER),
    PYTHONNOUSERSITE: "1",
    PYTHONSAFEPATH: "1",
    PYTHONDONTWRITEBYTECODE: "1",
  };
}

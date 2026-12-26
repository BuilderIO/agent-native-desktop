// oxlint-disable effecttsgo/node-builtin-import -- Private Mac build tools for openDAW's npm workspace.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { intelMac } from "./MacToolReleases.ts";
import { nodeWithNpm, unpackNodeWithNpm, unpackPinnedTool, verifyTool } from "./T3BuildTools.ts";

const arch = intelMac ? "x86_64" : "aarch64";
const host = arch + "-apple-darwin";
const wasm = "wasm32-unknown-unknown";
const date = "2026-11-12";
const component = (name: string, bytes: number, hash: string, ...entries: string[]) => ({
  url: "https://static.rust-lang.org/dist/" + date + "/" + name + ".tar.xz",
  bytes,
  hash,
  entries: entries.map((entry) => name + "/" + entry),
});

const components = [
  component(
    "rustc-nightly-" + host,
    intelMac ? 61_731_392 : 51_353_676,
    intelMac
      ? "db6058f8539ad8fdb5381d6b1e4451e370f315aab6e0008bb1f7f4ddbeda373f"
      : "08f2b02c5b6f86b9c6070bbc4991b1d410a93cb1d467c6a16a8c8be6bd684bb3",
    "rustc/bin",
    "rustc/lib",
    "rustc/libexec",
  ),
  component(
    "cargo-nightly-" + host,
    intelMac ? 9_419_932 : 8_789_744,
    intelMac
      ? "f38b8bf20df97ecbea21cd5276731913fe62e25d55d56ac44a11f1f1692e5e1b"
      : "2a8693a5948c78a5441e4b07b925bfde074d4895bee8445fac59d3defd6ef3f6",
    "cargo/bin",
  ),
  component(
    "rust-std-nightly-" + host,
    intelMac ? 31_106_980 : 31_208_052,
    intelMac
      ? "f3c7fabe81325ec35bdaf00dc0bc9c41b1dc939ae48eead5e117a483a3dbf9cc"
      : "27cc6d6269387874a70c91044fe837599183f7013dcc3e462d004a3a9656be03",
    "rust-std-" + host + "/lib",
  ),
  component(
    "rust-std-nightly-" + wasm,
    23_492_592,
    "58b596a8e05ba0ddc90660ef4ebf52308289be3716e561bfc56e5f34491066f4",
    "rust-std-" + wasm + "/lib",
  ),
  component(
    "rust-src-nightly",
    6_034_488,
    "2ff616c155a39eac35c582aed87095560a88fd059c12abd7b23b9c371293aaa1",
    "rust-src/lib",
  ),
];

export const nightlyRelease = {
  title: "Rust nightly (rust-src, wasm32)",
  bytes: components.reduce((sum, item) => sum + item.bytes, 0),
  components,
  directory: "tool-rust-nightly-" + date + "-" + arch,
};

// Upstream runs both cargo and cargo +nightly. This sysroot already is nightly.
const cargoLauncher =
  '#!/bin/sh\nif [ "$1" = +nightly ]; then shift; fi\nexec "${0%/*}/cargo-nightly" "$@"\n';

export async function prepareNightly(directory: string, signal?: AbortSignal) {
  const cargo = NodePath.join(directory, "bin/cargo");
  await NodeFSP.rename(cargo, cargo + "-nightly");
  await NodeFSP.writeFile(cargo, cargoLauncher, { mode: 0o755 });
  await verifyNightly(directory, signal);
}

export async function verifyNightly(directory: string, signal?: AbortSignal) {
  const bin = NodePath.join(directory, "bin");
  const libs = NodePath.join(directory, "lib/rustlib");
  await verifyTool(
    NodePath.join(bin, "rustc"),
    intelMac
      ? "ac1e3b6f6f3c64e235e508646850b216a17eb52aa21f37778d09379cb88bd51d"
      : "d0aa278a6ecc58d786af9bc6024aaab14e99ba41f43767221ecaf95f3017d1cc",
    signal,
  );
  await verifyTool(
    NodePath.join(bin, "cargo-nightly"),
    intelMac
      ? "b58e2b6173f4755277205a9effa1e183c55da280c4ebebcbaf2a122fbeb9e9a0"
      : "f1bf945947ce48dd80f90f97a97f158a21fd8b702b65dc287bfe726b3bbd8f79",
    signal,
  );
  if ((await NodeFSP.readFile(NodePath.join(bin, "cargo"), "utf8")) !== cargoLauncher)
    throw new Error("Invalid Cargo launcher.");
  await NodeFSP.access(NodePath.join(libs, "src/rust/library/core/Cargo.toml"));
  for (const target of [host, wasm]) {
    const files = await NodeFSP.readdir(NodePath.join(libs, target, "lib"));
    if (!files.some((file) => file.startsWith("libstd-") && file.endsWith(".rlib")))
      throw new Error("Incomplete Rust standard library.");
  }
  return bin;
}

const zig = "zig-" + arch + "-macos-0.15.2";
export const linkerRelease = {
  title: "Zig (Mac linker)",
  url: "https://pkg.hexops.org/zig/" + zig + ".tar.xz",
  bytes: intelMac ? 55_800_460 : 50_635_984,
  hash: intelMac
    ? "375b6909fc1495d16fc2c7db9538f707456bfc3373b14ee83fdd3e22b3d43f7f"
    : "3cc2bab367e185cdfb27501c4b30b1b0653c28d9f73df8dc91488e66ece5fa6b",
  executable: intelMac
    ? "f76ad95c3f2ba6c8fd2ae0337bfb0fedd27e1223183597cfa0ddc517db1d5b20"
    : "c65cd34917923f575448cc0603dd7c2326da0af0e5c323043d090662dcdf351c",
};
// Zig has no -exported_symbols_list, which Rust passes when it links a proc macro. Drop it with
// its path, in the forms that Rust and Clang use, and pass on everything else unchanged.
const linker = `#!/bin/sh
next=
for arg do
  shift
  case "$next:$arg" in
    :-Wl,-exported_symbols_list | linker:-exported_symbols_list) next=path ;;
    :-Wl,-exported_symbols_list,*) ;;
    path:-Xlinker) ;;
    path:*) next= ;;
    :-Xlinker) next=linker ;;
    linker:*) set -- "$@" -Xlinker "$arg"; next= ;;
    *) set -- "$@" "$arg" ;;
  esac
done
exec "\${0%/*}/zig" cc -target ${arch}-macos-none "$@"
`;
// Build scripts compile C and C++ with options for Apple's SDK, which Zig brings itself.
const compiler = (language: string) => `#!/bin/sh
next=
for arg do
  shift
  case "$next:$arg" in
    value:*) next= ;;
    :-isysroot | :-arch) next=value ;;
    :--target=* | :-mmacosx-version-min=*) ;;
    *) set -- "$@" "$arg" ;;
  esac
done
exec "\${0%/*}/zig" ${language} -target ${arch}-macos-none "$@"
`;
export const launchers = {
  cc: linker,
  "compile-c": compiler("cc"),
  "compile-c++": compiler("c++"),
  ar: '#!/bin/sh\nexec "${0%/*}/zig" ar "$@"\n',
};

export async function managedLinker(directory: string, signal?: AbortSignal) {
  await verifyTool(NodePath.join(directory, "zig"), linkerRelease.executable, signal);
  for (const [name, script] of Object.entries(launchers))
    if ((await NodeFSP.readFile(NodePath.join(directory, name), "utf8")) !== script)
      throw new Error("Invalid linker.");
  const target = arch + "_apple_darwin";
  return {
    ["CARGO_TARGET_" + target.toUpperCase() + "_LINKER"]: NodePath.join(directory, "cc"),
    ["CC_" + target]: NodePath.join(directory, "compile-c"),
    ["CXX_" + target]: NodePath.join(directory, "compile-c++"),
    ["AR_" + target]: NodePath.join(directory, "ar"),
    // Without these, Rust and its build scripts run Apple's xcrun shim, which opens the same
    // install prompt.
    SDKROOT: NodePath.join(directory, "lib/libc/darwin"),
    MACOSX_DEPLOYMENT_TARGET: "11.0",
  };
}

let placing: Promise<unknown> = Promise.resolve();
/** Two apps can set up at once. Keep a working copy, because the other build may be using it. */
export function placeTool(out: string, destination: string, valid: () => Promise<unknown>) {
  const placed = placing.then(async () => {
    if (await valid().catch(() => false)) return;
    await NodeFSP.rm(destination, { recursive: true, force: true });
    await NodeFSP.rename(out, destination);
  });
  placing = placed.catch(() => undefined);
  return placed;
}

export async function installRuntime(
  root: string,
  destination: string,
  release: typeof nodeWithNpm | typeof linkerRelease,
  signal: AbortSignal,
) {
  const stage = await NodeFSP.mkdtemp(NodePath.join(root, "tool-runtime-"));
  try {
    let out: string;
    if (release === linkerRelease) {
      await unpackPinnedTool(
        stage,
        release,
        [zig + "/zig", zig + "/lib", zig + "/LICENSE"],
        signal,
      );
      out = NodePath.join(stage, zig);
      for (const [name, script] of Object.entries(launchers))
        await NodeFSP.writeFile(NodePath.join(out, name), script, { mode: 0o755 });
      await managedLinker(out, signal);
    } else {
      out = await unpackNodeWithNpm(stage, signal);
      // Turbo invokes both commands by name in nested workspace builds.
      for (const name of ["npm", "npx"]) {
        await NodeFSP.symlink(
          `../lib/node_modules/npm/bin/${name}-cli.js`,
          NodePath.join(out, "bin", name),
        );
      }
    }
    signal.throwIfAborted();
    await placeTool(out, destination, async () => {
      if (release === linkerRelease) return managedLinker(destination);
      await verifyTool(NodePath.join(destination, "bin/node"), nodeWithNpm.executable);
      // Both are links, so this also finds an incomplete npm folder.
      for (const name of ["npm", "npx"])
        await NodeFSP.access(NodePath.join(destination, "bin", name));
      return true;
    });
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}

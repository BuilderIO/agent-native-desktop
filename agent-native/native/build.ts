import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { buildLocalVoiceResources } from "./build-local-voice.ts";
import { extensionPublicKey } from "../chrome/installation.ts";
import { assertMinimumMacOS, MINIMUM_MACOS } from "./minimumMacOS.ts";
const root = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "../..");
const output = process.argv[2];
const arch = process.argv[3] ?? process.arch;
if (arch !== "arm64" && arch !== "x64") throw new Error("Unsupported Mac architecture");
if (!output) throw new Error("A macOS output directory is required");
await NodeFSP.mkdir(output, { recursive: true, mode: 0o700 });
// Without -target, swiftc builds for the build machine's macOS and older Macs refuse to start it.
const swiftTarget = (version: string) => [
  "-target",
  (arch === "x64" ? "x86_64" : "arm64") + "-apple-macosx" + version,
];
NodeChildProcess.execFileSync("/usr/bin/clang", [
  ...swiftTarget(MINIMUM_MACOS),
  "-dynamiclib",
  "-fobjc-arc",
  "-framework",
  "Foundation",
  "-framework",
  "UserNotifications",
  NodePath.join(root, "agent-native/native/NotificationSettings.m"),
  "-o",
  NodePath.join(output, "notification-settings.dylib"),
]);
NodeChildProcess.execFileSync(
  "/usr/bin/swiftc",
  [
    NodePath.join(root, "agent-native/native/PhotoCutout.swift"),
    ...swiftTarget("14.0"),
    "-Xlinker",
    "-sectcreate",
    "-Xlinker",
    "__TEXT",
    "-Xlinker",
    "__info_plist",
    "-Xlinker",
    NodePath.join(root, "agent-native/native/PhotoCutout.plist"),
    "-O",
    "-o",
    NodePath.join(output, "agent-native-cutout"),
  ],
  { stdio: "inherit" },
);
await buildLocalVoiceResources({
  source: process.env.AGENT_NATIVE_VOICE_RUNTIME_SOURCE,
  output,
  builderScript: NodePath.join(root, "agent-native/native/dictation/local-helper/build.ts"),
});
const extensionRoot = NodePath.join(root, "agent-native/chrome/extension");
NodeChildProcess.execFileSync(NodePath.join(extensionRoot, "node_modules/.bin/wxt"), ["build"], {
  cwd: extensionRoot,
  stdio: "inherit",
});
const extensionOutput = NodePath.join(extensionRoot, ".output/chrome-mv3");
const extensionManifest = JSON.parse(
  await NodeFSP.readFile(NodePath.join(extensionOutput, "manifest.json"), "utf8"),
);
if (extensionManifest.key !== extensionPublicKey || extensionManifest.manifest_version !== 3)
  throw new Error("Packaged extension identity is invalid");
await NodeFSP.cp(extensionOutput, NodePath.join(output, "../chrome-extension"), {
  recursive: true,
  errorOnExist: true,
  force: false,
});
NodeChildProcess.execFileSync(
  "/usr/bin/swiftc",
  [
    ...swiftTarget(MINIMUM_MACOS),
    ...[
      "main",
      "Bruno",
      "CompareEdits",
      "CompareFolders",
      "ReviewChanges",
      "DiagramReview",
      "Handy",
      "Hex",
      "MeetingReview",
      "MeetingReviewPanel",
      "Meetily",
      "OpenWhispr",
      "NativeGuestWindow",
    ].map((name) => NodePath.join(root, "native/StoreTools", name + ".swift")),
    NodePath.join(
      root,
      "agent-native/upstream/mods/openwhispr/mods/transcript-corrections/TranscriptCorrections.swift",
    ),
    NodePath.join(
      root,
      "agent-native/upstream/mods/openwhispr/mods/caption-check/CaptionCheck.swift",
    ),
    "-O",
    "-o",
    NodePath.join(output, "agent-native-store-tools"),
  ],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  "/usr/bin/swiftc",
  [
    ...swiftTarget(MINIMUM_MACOS),
    NodePath.join(root, "agent-native/upstream/mods/ghostty/mods/toggle-tabs/ToggleTabs.swift"),
    "-O",
    "-o",
    NodePath.join(output, "agent-native-ghostty-tabs"),
  ],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  "/usr/bin/swiftc",
  [
    ...swiftTarget(MINIMUM_MACOS),
    NodePath.join(
      root,
      "agent-native/upstream/mods/ghostty/mods/floating-hud/GhosttyHudHelper.swift",
    ),
    "-O",
    "-o",
    NodePath.join(output, "agent-native-ghostty-hud"),
  ],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  "/usr/bin/swiftc",
  [
    ...swiftTarget(MINIMUM_MACOS),
    NodePath.join(root, "agent-native/native/audio/Input.swift"),
    "-O",
    "-o",
    NodePath.join(output, "agent-native-audio-input-helper"),
    "-framework",
    "AppKit",
    "-framework",
    "CoreAudio",
  ],
  { stdio: "inherit" },
);
const sdk = NodePath.join(output, "sdk");
await NodeFSP.mkdir(NodePath.join(sdk, "local"), { recursive: true });
await NodeFSP.mkdir(NodePath.join(sdk, "audio"), { recursive: true });
await NodeFSP.writeFile(NodePath.join(sdk, "package.json"), JSON.stringify({ type: "module" }));
for (const file of ["local/client.ts", "audio/owner.ts"])
  await NodeFSP.copyFile(
    NodePath.join(root, "agent-native/native", file),
    NodePath.join(sdk, file),
  );
const swift = NodePath.join(root, "agent-native/native/dictation/helper");
NodeChildProcess.execFileSync(
  "/usr/bin/swiftc",
  [
    ...swiftTarget(MINIMUM_MACOS),
    NodePath.join(swift, "PastePlan.swift"),
    NodePath.join(swift, "HotkeyPlan.swift"),
    NodePath.join(swift, "main.swift"),
    "-O",
    "-o",
    NodePath.join(output, "agent-native-input-helper"),
  ],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  "/usr/bin/swiftc",
  [
    ...swiftTarget(MINIMUM_MACOS),
    NodePath.join(root, "agent-native/native/computer/helper/Observe.swift"),
    "-O",
    "-o",
    NodePath.join(output, "agent-native-observe-helper"),
  ],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  "/usr/bin/swiftc",
  [
    ...swiftTarget(MINIMUM_MACOS),
    NodePath.join(root, "agent-native/native/computer/helper/Control.swift"),
    "-O",
    "-o",
    NodePath.join(output, "agent-native-computer-helper"),
    "-framework",
    "AppKit",
    "-framework",
    "ApplicationServices",
  ],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  NodePath.join(root, "node_modules/.bin/vp"),
  [
    "pack",
    "--no-config",
    "--no-clean",
    "--format",
    "cjs",
    "--shims",
    "--out-dir",
    output,
    NodePath.join(root, "agent-native/chrome/native-host/bundled-main.ts"),
  ],
  { stdio: "inherit", cwd: root },
);
NodeChildProcess.execFileSync(
  "/usr/bin/swiftc",
  [
    ...swiftTarget(MINIMUM_MACOS),
    NodePath.join(root, "agent-native/native/clips/CompanionIdentity.swift"),
    "-O",
    "-o",
    NodePath.join(output, "agent-native-companion-identity"),
    "-framework",
    "AppKit",
    "-framework",
    "Security",
  ],
  { stdio: "inherit" },
);
const manifest = NodePath.join(root, "agent-native/native/meetings/helper/Cargo.toml");
NodeChildProcess.execFileSync(
  "cargo",
  ["build", "--release", "--locked", "--manifest-path", manifest],
  { stdio: "inherit" },
);
await NodeFSP.copyFile(
  NodePath.join(NodePath.dirname(manifest), "target/release/agent-native-capture-helper"),
  NodePath.join(output, "agent-native-capture-helper"),
);
for (const file of [
  "trayTemplate.png",
  "trayTemplate@2x.png",
  ...["meetings", "calendar", "clips", "voice"].flatMap((name) => [
    `${name}Template.png`,
    `${name}Template@2x.png`,
  ]),
])
  await NodeFSP.copyFile(
    NodePath.join(root, "agent-native/brand/assets", file),
    NodePath.join(output, file),
  );
for (const file of [
  "agent-native-store-tools",
  "agent-native-cutout",
  "agent-native-input-helper",
  "agent-native-capture-helper",
  "agent-native-observe-helper",
  "agent-native-ghostty-hud",
])
  await NodeFSP.chmod(NodePath.join(output, file), 0o755);
await assertMinimumMacOS(output, (file) =>
  NodeChildProcess.execFileSync("/usr/bin/xcrun", ["vtool", "-show-build", file], {
    encoding: "utf8",
  }),
);
console.log("Native helpers staged");

const metadata = JSON.parse(
  NodeChildProcess.execFileSync(
    "cargo",
    ["metadata", "--locked", "--format-version", "1", "--manifest-path", manifest],
    { encoding: "utf8" },
  ),
);
const notices: { name: string; version: string; license: string | null }[] = [];
for (const pkg of metadata.packages as {
  name: string;
  version: string;
  license: string | null;
  manifest_path: string;
  license_file?: string | null;
}[]) {
  const directory = NodePath.dirname(pkg.manifest_path);
  const names = (await NodeFSP.readdir(directory)).filter((name) =>
    /^(license|licence|copying|notice|copyright)([.\-_]|$)/i.test(name),
  );
  if (pkg.license_file && !names.includes(pkg.license_file)) names.push(pkg.license_file);
  const destination = NodePath.join(output, "licenses", `${pkg.name}-${pkg.version}`);
  await NodeFSP.mkdir(destination, { recursive: true });
  for (const name of names) {
    const source = NodePath.resolve(directory, name);
    if ((await NodeFSP.stat(source)).isFile())
      await NodeFSP.copyFile(source, NodePath.join(destination, NodePath.basename(name)));
  }
  notices.push({ name: pkg.name, version: pkg.version, license: pkg.license });
}
await NodeFSP.copyFile(
  NodePath.join(root, "agent-native/native/LICENSE"),
  NodePath.join(output, "LICENSE"),
);
await NodeFSP.writeFile(
  NodePath.join(output, "licenses.json"),
  JSON.stringify(notices, null, 2) + "\n",
);

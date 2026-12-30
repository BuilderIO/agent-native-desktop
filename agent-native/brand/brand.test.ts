import * as NodeChildProcess from "node:child_process";
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { Rolldown } from "vite-plus/pack";
import { rawAssets } from "../../apps/desktop/scripts/rawAssets.ts";
import { build } from "vite-plus";
import { transformStage } from "./transform.ts";
import { scan } from "./scan.ts";
import { adHocProductName, brand } from "./brand.ts";

NodeTest.test(
  "branding preserves the exact patch bytes used to identify packaged T3 mods",
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-patch-"));
    try {
      await NodeFSP.writeFile(NodePath.join(dir, "package.json"), JSON.stringify({ build: {} }));
      const entry = NodePath.resolve("agent-native/upstream/packages/mods/desktop/PackagedT3.ts");
      const bundle = await Rolldown.rolldown({
        input: entry,
        platform: "node",
        plugins: [rawAssets],
      });
      const file = NodePath.join(dir, "mods.mjs");
      try {
        await bundle.write({ file, format: "es" });
      } finally {
        await bundle.close();
      }
      await transformStage(dir);
      const entries = Object.values(await import(file)) as { name: string; patch: string }[];
      const { sourcePackages } =
        await import("../upstream/packages/mods/desktop/sourcePackages.ts");
      for (const { manifest } of Object.values(sourcePackages)) {
        if (manifest.app !== "t3") continue;
        const mod = entries.find((item) => item.name === manifest.title);
        const patch = await NodeFSP.readFile(
          NodePath.join("agent-native/upstream/mods/t3", manifest.id, "changes.patch"),
          "utf8",
        );
        NodeAssert.ok(mod?.patch === patch, manifest.id);
      }
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "the packaged Store keeps the guest name separate from the desktop host",
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-guest-"));
    try {
      const client = NodePath.join(dir, "apps/server/dist/client");
      await NodeFSP.writeFile(
        NodePath.join(dir, "package.json"),
        JSON.stringify({ build: { appId: brand.appId } }),
      );
      await build({
        configFile: false,
        publicDir: false,
        logLevel: "silent",
        build: {
          outDir: client,
          minify: true,
          lib: {
            entry: NodePath.resolve("agent-native/shell/appNames.ts"),
            formats: ["es"],
            fileName: () => "catalog.mjs",
          },
        },
      });
      await transformStage(dir);
      const catalog = await import(NodePath.join(client, "catalog.mjs"));
      NodeAssert.equal(catalog.T3_APP_NAME, "T3 Code");
      NodeAssert.equal(catalog.firstPartyAppName("dispatch", brand.name), brand.name);
      NodeChildProcess.execFileSync(process.execPath, ["scripts/brand-url-guard.mjs", client]);
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "brands JavaScript with literal NUL separators while leaving binary data intact",
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-chunk-"));
    try {
      await NodeFSP.writeFile(NodePath.join(dir, "package.json"), JSON.stringify({ build: {} }));
      const chunk = NodePath.join(dir, "chunk.mjs");
      const binary = NodePath.join(dir, "binary.mjs");
      const plist = NodePath.join(dir, "binary.plist");
      const source = 'export default "a\0b T3 Code";';
      const invalid = Buffer.concat([Buffer.of(0xff), Buffer.from(source)]);
      await NodeFSP.writeFile(chunk, source);
      await NodeFSP.writeFile(binary, invalid);
      await NodeFSP.writeFile(plist, source);
      const before = await scan(dir);
      NodeAssert.deepEqual(
        before.map((finding) => NodePath.basename(finding.path)),
        ["chunk.mjs"],
      );
      await transformStage(dir);
      NodeAssert.equal(
        await NodeFSP.readFile(chunk, "utf8"),
        'export default "a\0b Agent-Native";',
      );
      NodeAssert.deepEqual(await NodeFSP.readFile(binary), invalid);
      NodeAssert.equal(await NodeFSP.readFile(plist, "utf8"), source);
      NodeAssert.deepEqual(await scan(dir), []);
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("launcher branding preserves the T3 Code catalog entry", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-launcher-"));
  try {
    const client = NodePath.join(dir, "apps/server/dist/client");
    await NodeFSP.mkdir(client, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(dir, "package.json"),
      JSON.stringify({ build: { appId: "com.agentnative.launcher.preview" } }),
    );
    const catalog = NodePath.join(client, "catalog.js");
    const server = NodePath.join(dir, "apps/server/dist/server.js");
    await NodeFSP.writeFile(catalog, 'const name = "T3 Code";');
    await NodeFSP.writeFile(server, 'const name = "T3 Code";');
    await transformStage(dir);
    NodeAssert.equal(await NodeFSP.readFile(catalog, "utf8"), 'const name = "T3 Code";');
    NodeAssert.equal(await NodeFSP.readFile(server, "utf8"), 'const name = "Agent-Native";');
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

NodeTest.test(
  "transforms a copied stage and preserves notices, security and internal identifiers",
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-stage-"));
    try {
      await NodeFSP.mkdir(NodePath.join(dir, "apps/desktop/dist-electron"), { recursive: true });
      await NodeFSP.cp(
        "apps/desktop/dist-electron/main.cjs",
        NodePath.join(dir, "apps/desktop/dist-electron/main.cjs"),
      );
      // Check the real CLI and server chunks after the same transform as the signed package.
      const server = NodePath.join(dir, "apps/server/dist");
      await NodeFSP.mkdir(server, { recursive: true });
      for (const name of await NodeFSP.readdir("apps/server/dist")) {
        if (name.endsWith(".mjs"))
          await NodeFSP.copyFile(
            NodePath.join("apps/server/dist", name),
            NodePath.join(server, name),
          );
      }
      const license = "Copyright (c) 2026 T3 Tools Inc.\nT3 Code\n";
      await NodeFSP.writeFile(NodePath.join(dir, "LICENSE"), license);
      await NodeFSP.writeFile(NodePath.join(dir, "third-party-licenses.txt"), license);
      await NodeFSP.writeFile(
        NodePath.join(dir, "package.json"),
        JSON.stringify({
          productName: "T3 Code",
          build: {
            appId: "com.agentnative.t3proof",
            publish: [{ url: "https://www.agent-native.com/api/desktop-updates" }],
            mac: {},
          },
        }),
      );
      await NodeFSP.writeFile(
        NodePath.join(dir, "surface.js"),
        `const menu="T3 Code"; const title="Agent-Native T3 Proof"; const about="T3 Code Desktop"; const credit=${JSON.stringify(brand.credit)}; const key="t3code:session"; const pkg="@t3tools/core"; const pairing="https://app.t3.codes/pair";`,
      );
      const before = await scan(dir);
      NodeAssert.ok(before.some((f) => f.rule.includes("product copy")));
      const changes = await transformStage(dir);
      NodeChildProcess.execFileSync(process.execPath, ["scripts/brand-url-guard.mjs", server]);
      const surface = await NodeFSP.readFile(NodePath.join(dir, "surface.js"), "utf8");
      NodeAssert.match(surface, /menu="Agent-Native"/);
      NodeAssert.match(surface, /title="Agent-Native"/);
      NodeAssert.match(surface, /about="Agent-Native Desktop"/);
      NodeAssert.ok(surface.includes(brand.credit));
      NodeAssert.ok(
        surface.includes("t3code:session") &&
          surface.includes("@t3tools/core") &&
          surface.includes("https://app.t3.codes/pair"),
      );
      NodeAssert.equal(await NodeFSP.readFile(NodePath.join(dir, "LICENSE"), "utf8"), license);
      NodeAssert.equal(
        await NodeFSP.readFile(NodePath.join(dir, "third-party-licenses.txt"), "utf8"),
        license,
      );
      const pkg = JSON.parse(await NodeFSP.readFile(NodePath.join(dir, "package.json"), "utf8"));
      NodeAssert.equal(pkg.build.appId, brand.appId);
      NodeAssert.equal(pkg.build.publish, null);
      NodeAssert.deepEqual(pkg.build.protocols[0].schemes, [brand.scheme]);
      NodeAssert.ok(changes.some((c) => c.path.endsWith("main.cjs")));
      NodeAssert.ok((await scan(dir)).some((f) => f.rule.includes("cloud endpoint")));
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("retains the approved team feed and strips every other publish shape", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-feed-"));
  const approvedStable = {
    provider: "github",
    owner: "BuilderIO",
    repo: "agent-native-desktop-releases",
    releaseType: "release",
  };
  try {
    await NodeFSP.writeFile(
      NodePath.join(dir, "package.json"),
      JSON.stringify({ build: { publish: approvedStable } }),
    );
    await transformStage(dir);
    const kept = JSON.parse(await NodeFSP.readFile(NodePath.join(dir, "package.json"), "utf8"));
    NodeAssert.deepEqual(kept.build.publish, approvedStable);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

NodeTest.test("retains an approved nightly feed with its channel", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-feed-nightly-"));
  const approvedNightly = {
    provider: "github",
    owner: "BuilderIO",
    repo: "agent-native-desktop-releases",
    releaseType: "prerelease",
    channel: "nightly",
  };
  try {
    await NodeFSP.writeFile(
      NodePath.join(dir, "package.json"),
      JSON.stringify({ build: { publish: approvedNightly } }),
    );
    await transformStage(dir);
    const kept = JSON.parse(await NodeFSP.readFile(NodePath.join(dir, "package.json"), "utf8"));
    NodeAssert.deepEqual(kept.build.publish, approvedNightly);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

NodeTest.test("strips feed shapes that are not the approved team repository", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-feed-deny-"));
  const denied = [
    [{ url: "https://www.agent-native.com/api/desktop-updates" }],
    {
      provider: "generic",
      owner: "BuilderIO",
      repo: "agent-native-desktop-releases",
      releaseType: "release",
    },
    {
      provider: "github",
      owner: "someone",
      repo: "agent-native-desktop-releases",
      releaseType: "release",
    },
    { provider: "github", owner: "BuilderIO", repo: "other-releases", releaseType: "release" },
    {
      provider: "github",
      owner: "BuilderIO",
      repo: "agent-native-desktop-releases",
      releaseType: "draft",
    },
    {
      provider: "github",
      owner: "BuilderIO",
      repo: "agent-native-desktop-releases",
      releaseType: "release",
      channel: "beta",
    },
    {
      provider: "github",
      owner: "BuilderIO",
      repo: "agent-native-desktop-releases",
      releaseType: "release",
      token: "secret",
    },
    {
      provider: "github",
      owner: "BuilderIO",
      repo: "agent-native-desktop-releases",
      releaseType: "release",
      unknown: true,
    },
    null,
    ["anything"],
  ];
  try {
    for (const publish of denied) {
      await NodeFSP.writeFile(
        NodePath.join(dir, "package.json"),
        JSON.stringify({ build: { publish } }),
      );
      await transformStage(dir);
      const stripped = JSON.parse(
        await NodeFSP.readFile(NodePath.join(dir, "package.json"), "utf8"),
      );
      NodeAssert.equal(stripped.build.publish, null);
    }
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

NodeTest.test("validator flags update URLs and refuses assembled app transforms", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-test-"));
  try {
    await NodeFSP.writeFile(
      NodePath.join(dir, "app-update.yml"),
      "url: https://www.agent-native.com/api/desktop-updates\n",
    );
    NodeAssert.ok((await scan(dir)).some((f) => f.rule.includes("update URL")));
    const app = NodePath.join(dir, "App.app");
    await NodeFSP.mkdir(app);
    await NodeAssert.rejects(transformStage(app), /assembled app/);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

NodeTest.test("clean fixture passes and a newly introduced product label fails", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-clean-"));
  try {
    await NodeFSP.writeFile(
      NodePath.join(dir, "screen.js"),
      `const menu="Agent-Native"; const credit=${JSON.stringify(brand.credit)};`,
    );
    NodeAssert.deepEqual(await scan(dir), []);
    await NodeFSP.writeFile(NodePath.join(dir, "screen.js"), "const menu='T3 Code';");
    NodeAssert.ok((await scan(dir)).some((finding) => finding.rule.includes("product copy")));
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

NodeTest.test("web protocols survive and preflight rejects archives before editing", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-preflight-"));
  try {
    const pkg = {
      build: {
        mac: {
          protocols: [
            { name: "T3 Code", schemes: ["agent-native-proof"] },
            { name: "Web site URL", schemes: ["http", "https"], role: "Viewer" },
          ],
        },
      },
    };
    await NodeFSP.writeFile(NodePath.join(dir, "package.json"), JSON.stringify(pkg));
    await NodeFSP.writeFile(NodePath.join(dir, "app.asar"), "archive");
    await NodeAssert.rejects(transformStage(dir), /pre-ASAR/);
    NodeAssert.deepEqual(
      JSON.parse(await NodeFSP.readFile(NodePath.join(dir, "package.json"), "utf8")),
      pkg,
    );
    await NodeFSP.rm(NodePath.join(dir, "app.asar"));
    await transformStage(dir);
    const result = JSON.parse(await NodeFSP.readFile(NodePath.join(dir, "package.json"), "utf8"));
    NodeAssert.deepEqual(result.build.mac.protocols[0].schemes, [brand.scheme]);
    NodeAssert.deepEqual(result.build.mac.protocols[1].schemes, ["http", "https"]);
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

NodeTest.test(
  "rebrands product phrases inside combined copy and preserves legal attribution",
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-phrases-"));
    try {
      await NodeFSP.writeFile(NodePath.join(dir, "package.json"), JSON.stringify({ build: {} }));
      await NodeFSP.writeFile(
        NodePath.join(dir, "screen.js"),
        `const message="Welcome to T3 Code. Open T3 Code settings."; const namespace="@t3tools/core"; const credit=${JSON.stringify(brand.credit)};`,
      );
      await transformStage(dir);
      const output = await NodeFSP.readFile(NodePath.join(dir, "screen.js"), "utf8");
      NodeAssert.ok(output.includes("Welcome to Agent-Native. Open Agent-Native settings."));
      NodeAssert.ok(output.includes(brand.credit));
      NodeAssert.ok(output.includes("@t3tools/core"));
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("preserves a verified embedded ad-hoc companion seal", async (t) => {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- This node:test invokes actual macOS signing tools on the build host.
  if (NodeOS.platform() !== "darwin") return t.skip("Requires the macOS signing tools");
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-companion-"));
  try {
    const child = NodePath.join(dir, "apps/desktop/prod-resources/companion/Clips.app");
    await NodeFSP.mkdir(NodePath.join(child, "Contents/MacOS"), { recursive: true });
    await NodeFSP.mkdir(NodePath.join(child, "Contents/Resources"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(child, "Contents/Info.plist"),
      '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.clips.tray</string><key>CFBundleExecutable</key><string>Clips</string><key>CFBundlePackageType</key><string>APPL</string><key>AgentNativeReturnProtocol</key><integer>1</integer></dict></plist>',
    );
    await NodeFSP.writeFile(NodePath.join(child, "Contents/Resources/text.txt"), "T3 Code");
    NodeChildProcess.execFileSync(
      "/usr/bin/xcrun",
      ["clang", "-x", "c", "-", "-o", NodePath.join(child, "Contents/MacOS/Clips")],
      { input: "int main(void){return 0;}", stdio: ["pipe", "pipe", "pipe"] },
    );
    NodeChildProcess.execFileSync(
      "/usr/bin/codesign",
      ["--force", "--sign", "-", "--timestamp=none", child],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    await NodeFSP.writeFile(
      NodePath.join(dir, "package.json"),
      JSON.stringify({ build: { mac: { extendInfo: { AgentNativeLocalCompanionProtocol: 1 } } } }),
    );
    await transformStage(dir);
    NodeAssert.equal(
      await NodeFSP.readFile(NodePath.join(child, "Contents/Resources/text.txt"), "utf8"),
      "T3 Code",
    );
    NodeChildProcess.execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", child], {
      stdio: ["ignore", "pipe", "pipe"],
    });
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

async function stagedIdentity(build: Record<string, unknown>) {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "brand-identity-"));
  try {
    await NodeFSP.writeFile(
      NodePath.join(dir, "package.json"),
      JSON.stringify({ productName: "T3 Code", build }),
    );
    await transformStage(dir);
    return JSON.parse(await NodeFSP.readFile(NodePath.join(dir, "package.json"), "utf8"));
  } finally {
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
}

NodeTest.test("ad-hoc stages get a coherent Agent-Native Dev product name", async () => {
  const pkg = await stagedIdentity({
    appId: "com.agentnative.app",
    productName: "Agent-Native",
    extraMetadata: { productName: "Agent-Native" },
    mac: { identity: "-", extendInfo: {} },
  });
  NodeAssert.equal(adHocProductName, "Agent-Native Dev");
  NodeAssert.equal(pkg.productName, "Agent-Native Dev");
  NodeAssert.equal(pkg.build.productName, "Agent-Native Dev");
  NodeAssert.equal(pkg.build.extraMetadata.productName, "Agent-Native Dev");
  NodeAssert.equal(pkg.build.appId, "com.agentnative.app");
  NodeAssert.equal(pkg.build.mac.executableName, "Agent-Native");
  NodeAssert.equal(pkg.build.mac.extendInfo.CFBundleName, undefined);
  NodeAssert.equal(pkg.build.protocols[0].name, "Agent-Native");
  // electron-builder names the helpers from productName and Electron probes
  // "<CFBundleName> Helper", so the derived names must line up with the bundle name.
  const helpers = ["", " (GPU)", " (Plugin)", " (Renderer)"].map(
    (suffix) => `${pkg.build.productName} Helper${suffix}`,
  );
  NodeAssert.deepEqual(helpers, [
    "Agent-Native Dev Helper",
    "Agent-Native Dev Helper (GPU)",
    "Agent-Native Dev Helper (Plugin)",
    "Agent-Native Dev Helper (Renderer)",
  ]);
});

NodeTest.test("signed, proof and launcher stages keep the production product name", async () => {
  for (const build of [
    { appId: "com.agentnative.app", mac: {} },
    { appId: "com.agentnative.app", mac: { identity: "Developer ID Application" } },
    { appId: "com.agentnative.nativeproof", mac: { identity: "-" } },
    { appId: "com.agentnative.launcher.preview", mac: { identity: "-" } },
  ]) {
    const pkg = await stagedIdentity(build);
    NodeAssert.equal(pkg.productName, "Agent-Native");
    NodeAssert.equal(pkg.build.productName, "Agent-Native");
    NodeAssert.equal(pkg.build.extraMetadata.productName, "Agent-Native");
    NodeAssert.equal(pkg.build.mac.executableName, undefined);
  }
});

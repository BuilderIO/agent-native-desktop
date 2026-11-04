import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { assert, it } from "vite-plus/test";

it("executes production JSX even when the parent build uses development NODE_ENV", async () => {
  const desktop = NodeURL.fileURLToPath(new URL("../", import.meta.url));
  await NodeFSP.mkdir(NodePath.join(desktop, "node_modules/.cache"), { recursive: true });
  const directory = await NodeFSP.mkdtemp(NodePath.join(desktop, "node_modules/.cache/clips-jsx-"));
  try {
    const entry = NodePath.join(directory, "fixture.tsx");
    await NodeFSP.writeFile(entry, "globalThis.rendered = <button>Ready</button>;");
    const child = NodeChildProcess.spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import { build } from "vite-plus";
      import * as fs from "node:fs/promises";
      import * as vm from "node:vm";
      import { clipsUiBuildConfig as config } from ${JSON.stringify(new URL("./clips-ui-build-config.ts", import.meta.url).href)};
      await build({ ...config, root: ${JSON.stringify(directory)}, logLevel: "silent",
        build: { ...config.build, outDir: ${JSON.stringify(NodePath.join(directory, "out"))},
          lib: { ...config.build.lib, entry: ${JSON.stringify(entry)} } } });
      const context = {};
      vm.runInNewContext(await fs.readFile(${JSON.stringify(NodePath.join(directory, "out/recorder.js"))}, "utf8"), context);
      if (context.rendered?.type !== "button" || context.rendered?.props.children !== "Ready") throw Error("JSX did not render");
    `,
      ],
      { cwd: desktop, env: { ...process.env, NODE_ENV: "development" }, encoding: "utf8" },
    );
    assert.equal(child.status, 0, child.stderr || child.stdout);
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});

// oxlint-disable effecttsgo/node-builtin-import -- Exercise the real bundle publish on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { editorSourceById, nativeAppSpec } from "@agent-native/shell/editorSources";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { fingerprint } from "./EditionAssets.ts";
import { validEditorPatch } from "./EditorSourceEditions.ts";
import { genOfficeSourcePatch } from "./GenOfficeSource.ts";
import { buildElectronApp, nativeIdentity } from "./NativeSourceApp.ts";

const spec = nativeAppSpec(editorSourceById("genoffice")!);
const app = spec.native!;
const roots: string[] = [];
async function temp() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "genoffice-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  for (const root of roots.splice(0)) await NodeFSP.rm(root, { recursive: true, force: true });
});

describe("GenOffice source app", () => {
  it("turns the maker's updater off with a patch the source policy accepts", () => {
    expect(validEditorPatch(spec, genOfficeSourcePatch, "base")).toBe(true);
    expect(genOfficeSourcePatch).toContain("app.getName() === 'GenOffice Mod'");
  });

  it("installs dependencies once, then packages the app under its own name", async () => {
    const workspace = await temp();
    const dist = await temp();
    await NodeFSP.mkdir(NodePath.join(workspace, "node_modules"));
    await NodeFSP.writeFile(NodePath.join(workspace, "package-lock.json"), "{}");
    const commands: string[] = [];
    const run = vi.fn(async (_cwd: string, program: string, args: string[]) => {
      commands.push([program, ...args].join(" "));
      if (program !== "node") return;
      const output = args.find((arg) => arg.startsWith("-c.directories.output="))!.split("=")[1]!;
      const mac = HostProcess.Architecture.defaultValue() === "x64" ? "mac" : "mac-arm64";
      await NodeFSP.mkdir(NodePath.join(output, mac, "GenOffice Mod.app/Contents/Resources"), {
        recursive: true,
      });
    });
    const exec = vi.fn(async () => ({ stdout: "", stderr: "" }));
    await buildElectronApp(app, workspace, dist, run, exec);
    const first = await NodeFSP.readFile(NodePath.join(dist, nativeIdentity(app)), "utf8");
    await NodeFSP.rm(dist, { recursive: true });
    await NodeFSP.mkdir(dist);
    await buildElectronApp(app, workspace, dist, run, exec);

    expect(commands.filter((command) => command.startsWith("npm ci"))).toHaveLength(1);
    expect(commands.filter((command) => command === "npm run build:all")).toHaveLength(2);
    expect(commands.at(-1)).toContain("-c.appId=com.agentnative.genoffice-mod");
    expect(commands.at(-1)).toContain("-c.publish=null");
    // Each build is told apart, although Electron's own executable never changes.
    expect(await NodeFSP.readFile(NodePath.join(dist, nativeIdentity(app)), "utf8")).not.toBe(
      first,
    );
  });

  it("fingerprints framework links inside a bundle and refuses links that leave it", async () => {
    const root = await temp();
    const versions = NodePath.join(root, "dist/App.app/Contents/Frameworks/F.framework/Versions");
    await NodeFSP.mkdir(NodePath.join(versions, "A"), { recursive: true });
    await NodeFSP.symlink("A", NodePath.join(versions, "Current"));
    await expect(fingerprint(root)).resolves.toMatch(/^[a-f0-9]{64}$/);
    await NodeFSP.writeFile(NodePath.join(root, "outside"), "x");
    await NodeFSP.symlink("../../../../../../outside", NodePath.join(versions, "escape"));
    await expect(fingerprint(root)).rejects.toThrow("links or special files");
  });
});

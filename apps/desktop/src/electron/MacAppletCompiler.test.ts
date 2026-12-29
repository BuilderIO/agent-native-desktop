// oxlint-disable effecttsgo/node-builtin-import -- Stub the macOS tools and inspect staged files on any host.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { expect, it, vi } from "vite-plus/test";
import { compileMacApplet } from "./MacAppletCompiler.ts";

const exec = vi.hoisted(() =>
  vi.fn<(file: string, args: readonly string[]) => Promise<{ stdout: string; stderr: string }>>(),
);

vi.mock("node:child_process", () => ({
  execFile: Object.assign(() => {}, { [NodeUtil.promisify.custom]: exec }),
}));

const tempStage = () => NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mac-applet-"));
const script = 'return "Applet"';

it("renders the fallback icon and signs the bundle after updating its plist", async () => {
  await using stage = await tempStage();
  const applet = NodePath.join(stage.path, "Example.app");
  const contents = NodePath.join(applet, "Contents");
  const plist = NodePath.join(contents, "Info.plist");
  const source = NodePath.join(stage.path, "icon.png");
  const fallback = NodePath.join(stage.path, "fallback.svg");
  const iconset = NodePath.join(stage.path, "App.iconset");
  const png = NodePath.join(iconset, "icon_512x512@2x.png");
  exec.mockReset().mockImplementation(async (tool, args) => {
    if (tool === "/usr/bin/security")
      return { stdout: "1) " + "A".repeat(40) + ' "Agent Native Local"', stderr: "" };
    if (tool === "/usr/bin/sips" && args.includes(source)) throw new Error("Invalid icon");
    return { stdout: "", stderr: "" };
  });

  await compileMacApplet(applet, script, {
    name: "App",
    source: () => ({ filename: "icon.png", data: Buffer.from("custom icon") }),
    size: 1024,
    fallbackSvg: () => "<svg>fallback</svg>",
    displayName: "Example",
  });

  expect(await NodeFSP.readFile(source, "utf8")).toBe("custom icon");
  expect(await NodeFSP.readFile(fallback, "utf8")).toBe("<svg>fallback</svg>");
  expect(exec.mock.calls).toEqual([
    ["/usr/bin/osacompile", ["-o", applet, "-e", script]],
    ["/usr/bin/sips", ["-s", "format", "png", "-z", "1024", "1024", source, "--out", png]],
    ["/usr/bin/sips", ["-s", "format", "png", "-z", "1024", "1024", fallback, "--out", png]],
    [
      "/usr/bin/iconutil",
      ["-c", "icns", iconset, "-o", NodePath.join(contents, "Resources/App.icns")],
    ],
    ["/usr/bin/plutil", ["-replace", "CFBundleIconFile", "-string", "App", plist]],
    ["/usr/bin/plutil", ["-replace", "CFBundleIconName", "-string", "App", plist]],
    ["/usr/bin/plutil", ["-replace", "CFBundleName", "-string", "Example", plist]],
    ["/usr/bin/plutil", ["-replace", "CFBundleDisplayName", "-string", "Example", plist]],
    ["/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"]],
    ["/usr/bin/codesign", ["--force", "--sign", "A".repeat(40), applet]],
    ["/usr/bin/codesign", ["--verify", "--strict", applet]],
  ]);
});

it("leaves a compiled applet untouched when no icon is requested", async () => {
  await using stage = await tempStage();
  const applet = NodePath.join(stage.path, "Original.app");
  exec.mockReset().mockResolvedValue({ stdout: "", stderr: "" });

  await compileMacApplet(applet, script);

  expect(exec.mock.calls).toEqual([["/usr/bin/osacompile", ["-o", applet, "-e", script]]]);
  expect(await NodeFSP.readdir(stage.path)).toEqual([]);
});

it("passes through a render error when there is no fallback", async () => {
  await using stage = await tempStage();
  const applet = NodePath.join(stage.path, "Code.app");
  const err = new Error("Could not render Code.svg");
  exec.mockReset().mockResolvedValueOnce({ stdout: "", stderr: "" }).mockRejectedValueOnce(err);

  await expect(
    compileMacApplet(applet, script, {
      name: "Code",
      source: () => ({ filename: "Code.svg", data: "<svg>code</svg>" }),
    }),
  ).rejects.toBe(err);
  expect(exec).toHaveBeenCalledTimes(2);
  expect(exec).toHaveBeenLastCalledWith("/usr/bin/sips", [
    "-s",
    "format",
    "png",
    NodePath.join(stage.path, "Code.svg"),
    "--out",
    NodePath.join(stage.path, "Code.iconset/icon_512x512@2x.png"),
  ]);
});

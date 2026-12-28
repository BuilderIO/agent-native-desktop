import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it } from "vitest";
import { assertMinimumMacOS, minimumVersions } from "./minimumMacOS.ts";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => NodeFSP.rm(directory, { recursive: true, force: true })),
  );
});

async function staged(...names: string[]) {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "minimum-macos-"));
  directories.push(directory);
  for (const name of names)
    await NodeFSP.writeFile(NodePath.join(directory, name), Buffer.from("cffaedfe", "hex"));
  await NodeFSP.writeFile(NodePath.join(directory, "LICENSE"), "text");
  return directory;
}

const built = (version: string) => `      cmd LC_BUILD_VERSION
 platform MACOS
    minos ${version}
      sdk 26.2
`;

it("reads both Mach-O version commands", () => {
  expect(minimumVersions(built("13.0"))).toEqual(["13.0"]);
  expect(
    minimumVersions(`      cmd LC_VERSION_MIN_MACOSX
  cmdsize 16
  version 10.12
      sdk 26.2
`),
  ).toEqual(["10.12"]);
});

it("accepts helpers that start on the oldest supported macOS", async () => {
  const directory = await staged("agent-native-store-tools", "agent-native-cutout");
  await assertMinimumMacOS(directory, (file) => built(file.endsWith("cutout") ? "14.0" : "11.0"));
});

it("fails the build when a helper needs a newer macOS", async () => {
  const directory = await staged("agent-native-store-tools");
  await expect(assertMinimumMacOS(directory, () => built("26.0"))).rejects.toThrow(
    "agent-native-store-tools needs macOS 26.0, above 13.0",
  );
});

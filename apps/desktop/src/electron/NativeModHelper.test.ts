// oxlint-disable effecttsgo/node-builtin-import -- Runs a real helper process.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createNativeModHelper } from "./NativeModHelper.ts";

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "starts a helper that an app refused while it was still opening",
  async () => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "helper-"));
    const count = NodePath.join(root.path, "count");
    const script = NodePath.join(root.path, "helper.sh");
    await NodeFSP.writeFile(
      script,
      `#!/bin/sh\necho x >> "${count}"\n[ "$(wc -l < "${count}")" -lt 3 ] && exit 1\necho ready\nexec sleep 60\n`,
      { mode: 0o755 },
    );
    const helper = createNativeModHelper(
      async () => ({ file: script, args: [] }),
      "Could not start.",
      5,
    );
    await helper.start(1, "/App.app");
    expect(await NodeFSP.readFile(count, "utf8")).toBe("x\nx\nx\n");
    helper.stop();
  },
);

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "stops trying once it is stopped",
  async () => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "helper-"));
    const count = NodePath.join(root.path, "count");
    const script = NodePath.join(root.path, "helper.sh");
    await NodeFSP.writeFile(script, `#!/bin/sh\necho x >> "${count}"\nexit 1\n`, { mode: 0o755 });
    const helper = createNativeModHelper(
      async () => ({ file: script, args: [] }),
      "Could not start.",
      5,
    );
    const refused = expect(helper.start(1, "/App.app")).rejects.toThrow("Could not start.");
    await vi.waitFor(async () => expect(await NodeFSP.readFile(count, "utf8")).toContain("x\nx\n"));
    helper.stop();
    await refused;
  },
);

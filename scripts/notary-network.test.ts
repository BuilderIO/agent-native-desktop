// Exercise the copy used by electron-builder without contacting Apple or signing anything.
import * as NodeModule from "node:module";
import { expect, it, vi } from "vite-plus/test";

const desktop = NodeModule.createRequire(new URL("../apps/desktop/package.json", import.meta.url));
const builder = NodeModule.createRequire(desktop.resolve("electron-builder"));
const packager = NodeModule.createRequire(builder.resolve("app-builder-lib"));
const notarize = NodeModule.createRequire(packager.resolve("@electron/notarize"));
const { notarizeAndWaitForNotaryTool } = notarize("./notarytool") as {
  notarizeAndWaitForNotaryTool(options: {
    appPath: string;
    keychainProfile: string;
  }): Promise<void>;
};
const runner = notarize("./spawn") as {
  spawn(command: string, args: string[]): Promise<{ code: number; output: string }>;
};
const id = "12345678-1234-1234-1234-123456789abc";
const offline =
  "NSURLErrorDomain Code=-1009 https://appstoreconnect.apple.com/notary/v2/submissions/" + id;

it.each([
  { result: "upload", waits: 0 },
  { result: "Accepted", waits: 1 },
  { result: "Rejected", waits: 1 },
  { result: "offline", waits: 3 },
  { result: "unknown", waits: 0 },
])(
  "resumes the issued submission only on transport errors ($result)",
  async ({ result, waits }) => {
    const calls: string[] = [];
    const spawn = vi.spyOn(runner, "spawn").mockImplementation(async (_, args) => {
      const [, action, target] = args;
      if (action === "log") return { code: 0, output: "" };
      calls.push(action!);
      if (result === "upload") {
        if (calls.length === 2)
          return { code: 0, output: JSON.stringify({ id, status: "Accepted" }) };
        setImmediate(() => vi.runOnlyPendingTimers());
        return { code: 1, output: offline.slice(0, -id.length - 1) };
      }
      if (action === "wait") {
        expect(target).toBe(id);
        expect(args).toContain("--timeout");
        if (result !== "offline")
          return { code: 0, output: JSON.stringify({ id, status: result }) };
      }
      setImmediate(() => vi.runOnlyPendingTimers());
      return { code: 1, output: result === "unknown" ? "unknown error" : offline };
    });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const run = notarizeAndWaitForNotaryTool({
        appPath: "fixture.dmg",
        keychainProfile: "fixture",
      });
      if (result === "Accepted" || result === "upload") await run;
      else await expect(run).rejects.toThrow();
      expect(calls).toEqual(
        result === "upload" ? ["submit", "submit"] : ["submit", ...Array(waits).fill("wait")],
      );
    } finally {
      vi.useRealTimers();
      spawn.mockRestore();
    }
  },
);

import * as NodeChildProcess from "node:child_process";
import { CaptureHelperHost } from "./meetings/host.ts";

/** Explicit synthetic binary only; the packaged production helper rejects --fake-capture. */
export function fixtureCapture(executable: string, stateDir: string) {
  return new CaptureHelperHost(executable, stateDir, {
    spawn: (socket, token) =>
      NodeChildProcess.spawn(executable, ["--socket", socket, "--fake-capture"], {
        env: {
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
          LANG: "en_US.UTF-8",
          CAPTURE_HELPER_TOKEN: token,
        },
        stdio: ["ignore", "ignore", "ignore"],
      }),
  });
}

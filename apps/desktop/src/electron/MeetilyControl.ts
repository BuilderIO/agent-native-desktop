// oxlint-disable effecttsgo/node-builtin-import -- Only the bundled Store helper sees this local request.
import * as NodeChildProcess from "node:child_process";
import { storeToolPath } from "./StoreTool.ts";

export type MeetingCommand =
  | { action: "selection" | "inspect" }
  | { action: "rename"; token: string; title: string };

export type MeetingResult = {
  token: string;
  title: string;
  count: number;
  selection?: string;
};

export async function meetingStart(pid: number, appPath: string): Promise<string> {
  const binary = await storeToolPath();
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      binary,
      ["--meetily-start", String(pid), appPath],
      { timeout: 5000, maxBuffer: 128 },
      (error, stdout) => {
        const stamp = stdout.trim();
        if (!error && /^\d{9,12}\.\d+$/.test(stamp)) resolve(stamp);
        else reject(new Error("Could not identify the managed Meetily window."));
      },
    );
  });
}

export async function controlMeeting(
  pid: number,
  path: string,
  start: string,
  command: MeetingCommand,
): Promise<MeetingResult> {
  const binary = await storeToolPath();
  const failed = () =>
    new Error("Keep one Meetily transcript in front. Check the title before trying again.");
  return new Promise((resolve, reject) => {
    // Never put titles, excerpts, or tokens in argv, logs or shell commands.
    const child = NodeChildProcess.execFile(
      binary,
      ["--meetily-control", String(pid), path, start],
      { timeout: 20000, maxBuffer: 32768 },
      (error, stdout) => {
        if (!error) {
          try {
            const value = JSON.parse(stdout) as Partial<MeetingResult>;
            if (
              typeof value.token === "string" &&
              /^[a-f0-9]{64}$/.test(value.token) &&
              typeof value.title === "string" &&
              value.title.length > 0 &&
              value.title.length <= 512 &&
              typeof value.count === "number" &&
              Number.isSafeInteger(value.count) &&
              value.count > 0 &&
              (command.action === "selection"
                ? typeof value.selection === "string" &&
                  value.selection.length > 0 &&
                  value.selection.length <= 2000
                : value.selection === undefined)
            ) {
              resolve({
                token: value.token,
                title: value.title,
                count: value.count,
                ...(value.selection ? { selection: value.selection } : {}),
              });
              return;
            }
          } catch {
            /* A partial response cannot identify the target. */
          }
        }
        reject(failed());
      },
    );
    child.stdin?.on("error", () => reject(failed()));
    child.stdin?.end(JSON.stringify(command));
  });
}

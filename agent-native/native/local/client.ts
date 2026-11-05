import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import { parseAudioInputState } from "../audio/owner.ts";

/** Server-side only: the Desktop credential never reaches extension HTML. */
export async function localAudioInput(
  root: string,
  appId: string,
  action: "status" | "set-enabled",
  enabled?: boolean,
) {
  const file = NodePath.join(root, ".agent-native/native-bridge.json");
  const handle = await NodeFSP.open(file, NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW);
  let bridge: unknown;
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o7777) !== 0o600 ||
      stat.size > 4096
    )
      throw new Error("Unreadable native bridge credential");
    bridge = JSON.parse(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
  if (
    !bridge ||
    typeof bridge !== "object" ||
    !("socket" in bridge) ||
    typeof bridge.socket !== "string" ||
    !("token" in bridge) ||
    typeof bridge.token !== "string" ||
    !/^[a-f0-9]{64}$/.test(bridge.token)
  )
    throw new Error("Invalid native bridge credential");
  const socket = NodeNet.createConnection(bridge.socket);
  const request = JSON.stringify({
    token: bridge.token,
    appId,
    capability: "audio.input@1",
    action,
    ...(enabled === undefined ? {} : { enabled }),
  });
  return new Promise<ReturnType<typeof parseAudioInputState>>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("Desktop native bridge timed out"));
    }, 7000);
    const lines = NodeReadline.createInterface({ input: socket });
    let replied = false;
    socket.once("connect", () => socket.write(request + "\n"));
    socket.once("error", reject);
    socket.once("close", () => {
      clearTimeout(timer);
      lines.close();
      if (!replied) reject(new Error("Desktop native bridge disconnected"));
    });
    lines.once("line", (line) => {
      replied = true;
      try {
        if (line.length > 65536) throw new Error("Native response too large");
        const reply: unknown = JSON.parse(line);
        if (
          !reply ||
          typeof reply !== "object" ||
          !("ok" in reply) ||
          reply.ok !== true ||
          !("value" in reply)
        )
          throw new Error(
            reply &&
              typeof reply === "object" &&
              "error" in reply &&
              typeof reply.error === "string"
              ? reply.error
              : "Native action failed",
          );
        resolve(parseAudioInputState(reply.value));
      } catch (error) {
        reject(error);
      } finally {
        clearTimeout(timer);
        socket.destroy();
      }
    });
  });
}

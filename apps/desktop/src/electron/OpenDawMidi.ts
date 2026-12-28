// oxlint-disable effecttsgo/node-builtin-import -- This owns a signed, input-only CoreMIDI helper for one studio document.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type * as Electron from "electron";

// Chromium 152 requests midiSysex even for sysex:false. Never grant Web MIDI to the guest.
export function startOpenDawMidi(contents: Electron.WebContents, signal: AbortSignal) {
  const file = NodePath.join(process.resourcesPath, "native", "agent-native-audio-input-helper");
  const child = NodeChildProcess.spawn(file, ["--midi-input"], {
    stdio: ["pipe", "pipe", "ignore"],
    signal,
  });
  const lines = NodeReadline.createInterface({ input: child.stdout });
  return new Promise<boolean>((resolve) => {
    child.once("error", () => resolve(false));
    child.once("exit", () => resolve(false));
    lines.on("line", (line) => {
      if (signal.aborted || contents.isDestroyed()) return;
      if (line === "ready") return resolve(true);
      const data = line.split(" ").map(Number);
      const status = data[0]!;
      if (
        !(status >= 0x80 && status < 0xf0) ||
        data.length !== (status >= 0xc0 && status < 0xe0 ? 2 : 3) ||
        !data.every((byte, i) => Number.isInteger(byte) && byte >= 0 && (!i || byte < 128))
      )
        return;
      contents.send("opendaw-midi-message", data);
    });
  });
}

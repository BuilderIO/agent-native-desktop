// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the bundled CoreMIDI helper.
// oxlint-disable effecttsgo/global-timers -- Bound the native startup handshake.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import type * as Electron from "electron";

function spawnKeyboard() {
  const file = NodePath.join(process.resourcesPath, "native", "agent-native-audio-input-helper");
  return NodeChildProcess.spawn(file, ["--midi-input"], {
    stdio: ["pipe", "pipe", "ignore"],
    env: {},
  });
}

// Chromium 152 asks for midiSysex even for sysex:false. Keep browser MIDI disabled.
export function startOpenDawMidi(
  contents: Electron.WebContents,
  signal: AbortSignal,
  current: () => boolean,
  disconnected: () => void,
  child = spawnKeyboard(),
) {
  return new Promise<boolean>((resolve) => {
    let ready = false;
    let closed = false;
    let buffer = "";
    let waiting = false;
    const timeout = setTimeout(stop, 5000);
    function stop() {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", stop);
      contents.ipc.off("opendaw-midi-consumed", resume);
      if (child.exitCode === null) child.kill();
      if (ready && !signal.aborted) {
        disconnected();
        if (!contents.isDestroyed()) contents.send("opendaw-midi-disconnected");
      }
      resolve(false);
    }
    function resume(event: Electron.IpcMainEvent) {
      if (!waiting || !event.senderFrame || event.senderFrame !== contents.mainFrame) return;
      waiting = false;
      drain();
    }
    // Keep one batch in flight. The pipe backs up instead of accumulating renderer IPC.
    function drain() {
      if (closed) return;
      const batch: number[][] = [];
      while (batch.length < 128) {
        const end = buffer.indexOf("\n");
        if (end === -1) {
          if (buffer.length > 11) return stop();
          break;
        }
        if (end > 11) return stop();
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!ready) {
          if (line !== "ready" || !current()) return stop();
          ready = true;
          clearTimeout(timeout);
          resolve(true);
          continue;
        }
        if (!/^\d{3} \d{1,3}( \d{1,3})?$/.test(line)) return stop();
        const data = line.split(" ").map(Number);
        const status = data[0]!;
        if (
          !(status >= 0x80 && status < 0xf0) ||
          data.length !== (status >= 0xc0 && status < 0xe0 ? 2 : 3) ||
          data.slice(1).some((byte) => byte > 127)
        )
          return stop();
        batch.push(data);
      }
      if (batch.length === 0) child.stdout.resume();
      else {
        waiting = true;
        contents.send("opendaw-midi-message", batch);
      }
    }
    signal.addEventListener("abort", stop, { once: true });
    contents.ipc.on("opendaw-midi-consumed", resume);
    child.once("error", stop);
    child.once("exit", stop);
    child.stdout.once("error", stop);
    child.stdout.once("end", stop);
    child.stdout.setEncoding("ascii").on("data", (chunk: string) => {
      child.stdout.pause();
      buffer += chunk;
      drain();
    });
    if (signal.aborted) stop();
  });
}

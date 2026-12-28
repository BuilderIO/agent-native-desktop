// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the bundled CoreMIDI helper.
// oxlint-disable effecttsgo/global-timers -- Bound native startup and renderer acknowledgements.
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
    const ipc = contents.ipc;
    let waiting: "connected" | "consumed" | undefined;
    let deadline: number | undefined;
    let timeout = setTimeout(stop, 5000);
    function waitFor(reply: "connected" | "consumed") {
      waiting = reply;
      clearTimeout(timeout);
      // One deadline for a backlog, even if individual acknowledgements keep arriving.
      deadline ??= performance.now() + 1500;
      timeout = setTimeout(stop, Math.max(0, deadline - performance.now()));
    }
    function stop() {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", stop);
      child.stdout.off("readable", drain);
      ipc.off("opendaw-midi-connected", connected);
      ipc.off("opendaw-midi-consumed", consumed);
      if (child.exitCode === null) child.kill();
      if (ready && !signal.aborted) {
        disconnected();
        if (!contents.isDestroyed()) contents.send("opendaw-midi-disconnected");
      }
      resolve(false);
    }
    function connected(event: Electron.IpcMainEvent) {
      resume(event, "connected");
    }
    function consumed(event: Electron.IpcMainEvent) {
      resume(event, "consumed");
    }
    function resume(event: Electron.IpcMainEvent, reply: "connected" | "consumed") {
      if (
        closed ||
        waiting !== reply ||
        contents.isDestroyed() ||
        !event.senderFrame ||
        event.senderFrame !== contents.mainFrame
      )
        return;
      if (deadline !== undefined && performance.now() >= deadline) return stop();
      clearTimeout(timeout);
      waiting = undefined;
      drain();
    }
    // Pull all available chunks together. A keyboard may write each event separately,
    // so waiting for a renderer reply per chunk cannot keep up with pitch bends.
    function drain() {
      if (closed || waiting) return;
      if (contents.isDestroyed()) return stop();
      const batch: number[][] = [];
      while (batch.length < 128) {
        const end = buffer.indexOf("\n");
        if (end === -1) {
          if (buffer.length > 11) return stop();
          const chunk: string | null = child.stdout.read();
          if (chunk === null) break;
          buffer += chunk;
          continue;
        }
        if (end > 11) return stop();
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!ready) {
          if (line !== "ready" || !current()) return stop();
          ready = true;
          // Keep even same-chunk notes paused until the guest has opened the input.
          waitFor("connected");
          resolve(true);
          return;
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
      // An incomplete batch drained the entire pipe. Give the next reply its own
      // timeout, but keep one deadline while complete batches are queued.
      if (batch.length < 128) deadline = undefined;
      if (batch.length > 0) {
        waitFor("consumed");
        contents.send("opendaw-midi-message", batch);
      }
    }
    signal.addEventListener("abort", stop, { once: true });
    ipc.on("opendaw-midi-connected", connected);
    ipc.on("opendaw-midi-consumed", consumed);
    child.once("error", stop);
    child.once("exit", stop);
    child.stdout.once("error", stop);
    child.stdout.once("end", stop);
    child.stdout.setEncoding("ascii").on("readable", drain);
    if (signal.aborted) stop();
  });
}

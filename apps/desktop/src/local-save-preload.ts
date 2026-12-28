import { contextBridge, ipcRenderer } from "electron";
import { installLocalSave } from "./electron/LocalSaveGuest.ts";

if (process.isMainFrame) {
  const prefix = "--local-save-extension=";
  const extension = process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
  const finish = contextBridge.executeInMainWorld({
    func: installLocalSave,
    args: [extension ?? ""],
  });
  ipcRenderer.on("local-save-result", (_, url: string, name: string | null) => finish(url, name));
}

if (process.isMainFrame && globalThis.location?.origin === "https://opendaw.invalid") {
  const receive = contextBridge.executeInMainWorld({
    func: (request: () => Promise<boolean>, confirm: () => void) => {
      const input = Object.assign(new EventTarget(), {
        id: "core-midi",
        type: "input",
        name: "Core MIDI",
        manufacturer: "Apple",
        state: "disconnected",
        connection: "closed",
      });
      const access = Object.assign(new EventTarget(), {
        inputs: new Map<string, typeof input>(),
        outputs: new Map(),
        sysexEnabled: false,
      });
      const notes = new Set<number>();
      const sustain = new Set<number>();
      function dispatch(bytes: number[]) {
        input.dispatchEvent(new MIDIMessageEvent("midimessage", { data: new Uint8Array(bytes) }));
      }
      let generation = 0;
      function connected(active: boolean) {
        const changed = active !== (input.state === "connected");
        if (active) {
          access.inputs.set(input.id, input);
        } else {
          generation++;
          for (const channel of sustain) dispatch([0xb0 | channel, 64, 0]);
          for (const note of notes) dispatch([0x80 | (note >> 7), note & 127, 0]);
          sustain.clear();
          notes.clear();
          access.inputs.clear();
        }
        if (!changed) return;
        input.state = active ? "connected" : "disconnected";
        input.connection = active ? "open" : "closed";
        for (const target of [input, access]) {
          target.dispatchEvent(Object.assign(new Event("statechange"), { port: input }));
        }
      }
      Object.defineProperty(navigator, "requestMIDIAccess", {
        value: async (options?: { sysex?: boolean }) => {
          const attempt = generation;
          if (options?.sysex || !(await request()) || attempt !== generation) {
            throw new DOMException("MIDI input was not allowed", "NotAllowedError");
          }
          if (input.state !== "connected") {
            connected(true);
            // Let the caller subscribe before the first MIDI message arrives.
            window.setTimeout(() => {
              if (attempt === generation) confirm();
            }, 0);
          }
          return access;
        },
      });
      return (batch: number[][] | null) => {
        if (!batch) return connected(false);
        if (input.state !== "connected") return;
        for (const bytes of batch) {
          const status = bytes[0]! & 0xf0;
          const channel = bytes[0]! & 15;
          const note = (channel << 7) | bytes[1]!;
          if (status === 0x90 && bytes[2]) notes.add(note);
          else if (status === 0x80 || status === 0x90) notes.delete(note);
          if (status === 0xb0 && bytes[1] === 64) {
            if (bytes[2]! >= 64) sustain.add(channel);
            else sustain.delete(channel);
          }
          dispatch(bytes);
        }
      };
    },
    args: [
      () => ipcRenderer.invoke("opendaw-midi-input").catch(() => false),
      () => ipcRenderer.send("opendaw-midi-connected"),
    ],
  });
  ipcRenderer.on("opendaw-midi-disconnected", () => receive(null));
  ipcRenderer.on("opendaw-midi-message", (_, batch: number[][]) => {
    try {
      receive(batch);
    } finally {
      ipcRenderer.send("opendaw-midi-consumed");
    }
  });
}

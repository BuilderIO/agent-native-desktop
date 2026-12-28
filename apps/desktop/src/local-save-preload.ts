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
    func: (request: () => Promise<boolean>) => {
      const input = Object.assign(new EventTarget(), {
        id: "core-midi",
        type: "input",
        name: "Core MIDI",
        manufacturer: "Apple",
        state: "connected",
        connection: "open",
      });
      const access = Object.assign(new EventTarget(), {
        inputs: new Map([[input.id, input]]),
        outputs: new Map(),
        sysexEnabled: false,
      });
      Object.defineProperty(navigator, "requestMIDIAccess", {
        value: async (options?: { sysex?: boolean }) => {
          if (options?.sysex || !(await request())) {
            throw new DOMException("MIDI input was not allowed", "NotAllowedError");
          }
          return access;
        },
      });
      return (bytes: number[]) => {
        input.dispatchEvent(new MIDIMessageEvent("midimessage", { data: new Uint8Array(bytes) }));
      };
    },
    args: [() => ipcRenderer.invoke("opendaw-midi-input").catch(() => false)],
  });
  ipcRenderer.on("opendaw-midi-message", (_, bytes: number[]) => receive(bytes));
}

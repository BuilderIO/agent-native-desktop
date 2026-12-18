import { contextBridge, ipcRenderer } from "electron";

export interface GhosttyHudProviderInfo {
  readonly provider: "claude" | "chatgpt";
  readonly displayName: string;
  readonly connected: boolean;
  readonly model: string | null;
}

export interface GhosttyHudStatePayload {
  readonly mode: "natural-language-terminal" | "fix-this-error";
  readonly theme: "dark" | "light";
  readonly providers: readonly GhosttyHudProviderInfo[];
  readonly activeProvider: "claude" | "chatgpt";
  readonly selectedError: string | null;
  readonly redactedCount: number;
  readonly cwd: string;
  readonly canPaste: boolean;
  readonly status: "idle" | "streaming" | "ready" | "error" | "copied";
  readonly prompt: string;
  readonly command: string;
  readonly explanation: string;
  readonly needsEditor: boolean;
  readonly errorMessage: string | null;
  readonly sessionId: number;
}

export interface GhosttyHudBridge {
  readonly getInitialState: () => Promise<GhosttyHudStatePayload>;
  readonly onState: (listener: (state: GhosttyHudStatePayload) => void) => () => void;
  readonly submit: (payload: {
    readonly prompt: string;
    readonly provider: "claude" | "chatgpt";
    readonly selectedError: string | null;
  }) => void;
  readonly cancelStream: () => void;
  readonly setProvider: (provider: "claude" | "chatgpt") => void;
  readonly insertCommand: (command: string) => void;
  readonly copyCommand: (command: string) => void;
  readonly openInAgentNative: (payload: {
    readonly prompt: string;
    readonly selectedError: string | null;
    readonly command: string;
  }) => void;
  readonly connectProvider: (provider: "claude" | "chatgpt") => void;
  readonly dismiss: () => void;
  readonly resize: (height: number) => void;
}

const bridge: GhosttyHudBridge = {
  getInitialState: () => ipcRenderer.invoke("ghostty-hud:get-state"),
  onState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: GhosttyHudStatePayload) => {
      listener(state);
    };
    ipcRenderer.on("ghostty-hud:state", handler);
    return () => {
      ipcRenderer.removeListener("ghostty-hud:state", handler);
    };
  },
  submit: (payload) => ipcRenderer.send("ghostty-hud:submit", payload),
  cancelStream: () => ipcRenderer.send("ghostty-hud:cancel"),
  setProvider: (provider) => ipcRenderer.send("ghostty-hud:set-provider", provider),
  insertCommand: (command) => ipcRenderer.send("ghostty-hud:insert", command),
  copyCommand: (command) => ipcRenderer.send("ghostty-hud:copy", command),
  openInAgentNative: (payload) => ipcRenderer.send("ghostty-hud:open-in-agent-native", payload),
  connectProvider: (provider) => ipcRenderer.send("ghostty-hud:connect-provider", provider),
  dismiss: () => ipcRenderer.send("ghostty-hud:dismiss"),
  resize: (height) => ipcRenderer.send("ghostty-hud:resize", height),
};

contextBridge.exposeInMainWorld("ghosttyHud", bridge);

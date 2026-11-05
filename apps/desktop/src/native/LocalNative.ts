// @effect-diagnostics nodeBuiltinImport:off - Desktop main owns the local capability process and private socket.
import * as Electron from "electron";
import * as NodePath from "node:path";
import { LocalNativeHost } from "@agent-native/native/local-host";
import type { AudioInputState } from "@agent-native/native/audio";

export async function bootLocalNative(options: { stateDir: string; resourcesPath: string }) {
  let tray: Electron.Tray | undefined;
  let latest: AudioInputState | undefined;
  let issue: string | null = null;
  let owner: string | null = null;
  let closed = false;
  const draw = () => {
    if (closed || (!latest && !issue)) return;
    if (!tray) {
      const image = Electron.nativeImage.createFromDataURL(
        "data:image/svg+xml;base64," +
          Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/></svg>',
          ).toString("base64"),
      );
      image.setTemplateImage(true);
      tray = new Electron.Tray(image);
    }
    tray.setToolTip(
      issue ??
        latest?.error ??
        (latest?.enabled ? "Built-in microphone locked" : "Microphone lock off"),
    );
    tray.setContextMenu(
      Electron.Menu.buildFromTemplate([
        {
          label: "Keep MacBook microphone",
          type: "checkbox",
          checked: latest?.enabled === true,
          enabled: owner !== null,
          click: () => {
            void host.toggle().catch(report);
          },
        },
        { label: `Input: ${latest?.input ?? "Unavailable"}`, enabled: false },
        ...(issue || latest?.error
          ? [{ label: issue ?? latest?.error ?? "Native audio unavailable", enabled: false }]
          : []),
        { type: "separator" },
        { label: owner ? `Local app: ${owner}` : "No local app", enabled: false },
        {
          label: "Launch Desktop at login",
          type: "checkbox",
          checked: Electron.app.getLoginItemSettings().openAtLogin,
          click: (item) => {
            Electron.app.setLoginItemSettings({ openAtLogin: item.checked });
            draw();
          },
        },
        {
          label: "Revoke local microphone access",
          click: () => {
            void host.revoke().catch(report);
          },
        },
      ]),
    );
  };
  const report = (error: unknown) => {
    issue = error instanceof Error ? error.message : String(error);
    draw();
  };
  const host = new LocalNativeHost({
    stateDir: options.stateDir,
    executable: NodePath.join(options.resourcesPath, "native/agent-native-audio-input-helper"),
    async approve(app) {
      const result = await Electron.dialog.showMessageBox({
        type: "question",
        title: "Local native access",
        message: `Allow ${app.name} to control the default microphone?`,
        detail: `Local workspace: ${app.folder}\n\nThis can keep your built-in microphone selected while Desktop runs in the background. It does not record audio or require microphone access.`,
        buttons: ["Allow", "Cancel"],
        defaultId: 1,
        cancelId: 1,
      });
      return result.response === 0;
    },
    onState(state, error, name) {
      latest = state;
      issue = error;
      owner = name;
      draw();
    },
  });
  await host.start();
  return {
    reconnect(folders: readonly string[]) {
      for (const folder of folders) void host.attach(folder).catch(report);
    },
    async attach(folder: string, ask = false) {
      try {
        await host.attach(folder, ask);
      } catch (error) {
        report(error);
        throw error;
      }
    },
    async close() {
      closed = true;
      tray?.destroy();
      await host.close();
    },
  };
}

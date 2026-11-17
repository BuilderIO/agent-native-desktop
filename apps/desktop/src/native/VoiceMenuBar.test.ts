import { expect, it, vi } from "vite-plus/test";
import { bootVoiceMenuBar } from "./VoiceMenuBar.ts";
it("keeps an independent icon, exposes real actions, and disables stale menu callbacks after disposal", async () => {
  let menu: { label?: string; click?: () => void; enabled?: boolean }[] = [];
  const tray = {
    setToolTip: vi.fn(),
    setTitle: vi.fn(),
    setContextMenu: vi.fn(),
    destroy: vi.fn(),
  };
  const actions = {
    history: vi.fn(),
    settings: vi.fn(),
    pause: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    quit: vi.fn(),
  };
  const bar = bootVoiceMenuBar({
    tray,
    buildMenu: (rows) => {
      menu = rows;
      return rows;
    },
    actions,
    onError: vi.fn(),
  });
  expect(menu.find((row) => row.label === "Resume dictation")).toBeDefined();
  menu.find((row) => row.label === "Resume dictation")?.click?.();
  await Promise.resolve();
  expect(actions.resume).toHaveBeenCalledOnce();
  bar.update({ phase: "recording", enabled: true, locked: true });
  expect(tray.setToolTip).toHaveBeenLastCalledWith("Voice: Recording hands-free");
  const history = menu.find((row) => row.label === "Dictation history");
  history?.click?.();
  expect(actions.history).toHaveBeenCalledOnce();
  menu.find((row) => row.label === "Voice settings")?.click?.();
  expect(actions.settings).toHaveBeenCalledOnce();
  menu.find((row) => row.label === "Pause dictation")?.click?.();
  await Promise.resolve();
  expect(actions.pause).toHaveBeenCalledOnce();
  menu.find((row) => row.label === "Quit Voice")?.click?.();
  expect(actions.quit).toHaveBeenCalledOnce();
  bar.dispose();
  bar.dispose();
  history?.click?.();
  expect(actions.history).toHaveBeenCalledOnce();
  expect(tray.destroy).toHaveBeenCalledOnce();
});

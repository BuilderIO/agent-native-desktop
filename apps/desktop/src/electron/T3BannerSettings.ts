import type { WebContents } from "electron";
import { readBanners, bannerState, openBanners } from "./T3BannerChannels.ts";

async function loadReader() {
  const { load } = await import("koffi");
  const read = load(`${process.resourcesPath}/native/notification-settings.dylib`).func(
    "int desktopBannerStatus(void)",
  );
  return () =>
    new Promise<boolean | null>((resolve) => {
      read.async((error: unknown, value: number) =>
        resolve(error || (value !== 0 && value !== 1) ? null : value === 1),
      );
    });
}

let reader: ReturnType<typeof loadReader> | undefined;
export async function readMacBanners() {
  try {
    reader ??= loadReader();
    const read = await reader;
    return await read();
  } catch {
    return null;
  }
}

export function bindBanners(
  contents: WebContents,
  trusted: (event: Electron.IpcMainEvent) => boolean,
  read: () => Promise<boolean | null>,
  open: () => Promise<unknown>,
) {
  let disabled = false;
  let reading = false;
  let latest: Electron.IpcMainEvent | undefined;
  contents.ipc.on(readBanners, async (event) => {
    if (!trusted(event)) return;
    latest = event;
    if (reading) return;
    reading = true;
    try {
      while (latest) {
        const request = latest;
        latest = undefined;
        const state = await read();
        if (!trusted(request)) continue;
        disabled = state === false;
        request.reply(bannerState, disabled);
      }
    } finally {
      reading = false;
    }
  });
  contents.ipc.on(openBanners, (event) => {
    if (disabled && trusted(event) && contents.isFocused()) void open().catch(() => undefined);
  });
}

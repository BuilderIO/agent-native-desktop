import * as Electron from "electron";

export async function openMeetingJoinUrl(url: string, log: (line: string) => void): Promise<void> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new Error("Meeting link is not allowed");
  }
  if (target.protocol !== "https:" || target.username || target.password)
    throw new Error("Meeting link is not allowed");
  try {
    await Electron.shell.openExternal(target.href);
  } catch {
    log("notice: meeting link launch failed");
    throw new Error("Meeting link could not be opened");
  }
  log("notice: meeting link opened");
}

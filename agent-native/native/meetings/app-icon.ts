import * as NodeChildProcess from "node:child_process";

// Read only AppKit metadata. No application scripting, activation, file copying or bundled artwork.
const iconScript = `ObjC.import('AppKit');
function run(args) {
  const key = args[0].toLowerCase();
  const exact = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(key);
  const apps = exact.count ? exact : $.NSWorkspace.sharedWorkspace.runningApplications;
  const candidates = [];
  for (let i = 0; i < apps.count; i++) {
    const app = apps.objectAtIndex(i);
    const name = ObjC.unwrap(app.localizedName) || '';
    const bundle = ObjC.unwrap(app.bundleIdentifier) || '';
    const words = (name + ' ' + bundle).toLowerCase().split(/[^a-z0-9]+/);
    if (!exact.count && (app.activationPolicy !== 0 || !words.includes(key))) continue;
    candidates.push(app);
  }
  if (candidates.length !== 1) return '';
  for (const app of candidates) {
    const icon = app.icon;
    if (!icon) continue;
    const resized = $.NSImage.alloc.initWithSize($.NSMakeSize(32, 32));
    resized.lockFocus;
    icon.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, 32, 32), $.NSZeroRect, $.NSCompositingOperationCopy, 1);
    resized.unlockFocus;
    const bitmap = $.NSBitmapImageRep.imageRepWithData(resized.TIFFRepresentation);
    if (!bitmap) continue;
    const data = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
    if (data) return ObjC.unwrap(data.base64EncodedStringWithOptions(0));
  }
  return '';
}`;

export type MeetingIconReader = (key: string) => Promise<string>;
const readIcon: MeetingIconReader = (key) =>
  new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", iconScript, key],
      { timeout: 800, maxBuffer: 512 * 1024, encoding: "utf8" },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    );
  });

/** A missing, stopped or unrecognised app always falls back to our own glyph. */
export async function readMeetingAppIcon(
  key: string,
  platform: string | undefined,
  read: MeetingIconReader = readIcon,
): Promise<string | undefined> {
  if (platform !== "darwin" || !/^[a-z][a-z0-9.-]{0,199}$/i.test(key)) return;
  try {
    const png = await read(key);
    if (png.length > 0 && png.length <= 512 * 1024 && /^[A-Za-z0-9+/=]+$/.test(png))
      return `data:image/png;base64,${png}`;
  } catch {
    // Icon lookup must never prevent the recording offer or reveal another window.
  }
  return undefined;
}

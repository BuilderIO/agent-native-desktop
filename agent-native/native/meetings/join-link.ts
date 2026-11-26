// The client's own join URL for a Zoom address, built the reference's way (main index.js 158542-158549):
// `zoommtg://zoom.us/join?confno=<id>&pwd=<pwd>`, other query fields passed through. Anything else is left
// to the system.
export function meetingAppJoinLink(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.protocol !== "https:" || url.username || url.password) return;
  // The client is only spoken to for the provider's own hosts, never for a look-alike domain.
  if (!/(^|\.)zoom\.us$/i.test(url.hostname)) return;
  const parts = url.pathname.split("/").filter(Boolean);
  const kind = parts[0]?.toLowerCase();
  if (!kind || (kind !== "j" && kind !== "w" && kind !== "s")) return;
  const meetingId = parts[1];
  if (!meetingId || !/^[0-9]{6,15}$/.test(meetingId)) return;
  const query = new URLSearchParams();
  query.set("confno", meetingId);
  for (const [key, value] of url.searchParams) {
    if (key === "pwd") query.set("pwd", value);
    else if (key !== "uname") query.append(key, value);
  }
  return `zoommtg://zoom.us/join?${query.toString()}`;
}

export async function openMeetingJoinLink(
  url: URL,
  launcher: {
    installed(): Promise<boolean>;
    authorize(): Promise<void>;
    canLaunch(): boolean;
    open(href: string): void | Promise<void>;
  },
): Promise<void> {
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("Meeting link unavailable");
  const authorize = async () => {
    await launcher.authorize();
    if (!launcher.canLaunch()) throw new Error("Meeting notice expired");
  };
  const client = meetingAppJoinLink(url.href);
  if (client && (await launcher.installed().catch(() => false))) {
    await authorize();
    try {
      await launcher.open(client);
      return;
    } catch {}
  }
  await authorize();
  await launcher.open(url.href);
}

// The reference caches this answer too; five minutes keeps a freshly installed client discoverable.
const INSTALLED_TTL_MS = 5 * 60_000;
let installed: { value: boolean; checkedAt: number } | undefined;

// Is the client installed at all? The reference asks before handing over its URL and otherwise opens the
// plain address (main index.js 158727-158753). LaunchServices answers this read-only, like `open -Ra`.
export async function meetingAppInstalled(
  probe: (command: string, args: string[]) => Promise<boolean> = defaultProbe,
): Promise<boolean> {
  if (installed && Date.now() - installed.checkedAt < INSTALLED_TTL_MS) return installed.value;
  const value = await probe("/usr/bin/open", ["-Ra", "Zoom"]).catch(() => false);
  installed = { value, checkedAt: Date.now() };
  return value;
}

async function defaultProbe(command: string, args: string[]): Promise<boolean> {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 5_000 }, (error) => resolve(!error));
  });
}

/** Test seam: forget the cached answer. */
export function resetMeetingAppInstalled(): void {
  installed = undefined;
}

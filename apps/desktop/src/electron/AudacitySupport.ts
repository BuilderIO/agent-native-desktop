import { musicManifest } from "./AudacityMixxxProfile.ts";

export const AUDACITY_NATIVE_MANIFEST = musicManifest({
  id: "audacity",
  name: "Audacity",
  version: "4.0.2",
  minDarwinMajor: 22,
  sourceUrl: "https://github.com/audacity/audacity",
  license: "GPL-3.0-only",
  url: "https://github.com/audacity/audacity/releases/download/Audacity-4.0.2/audacity-macOS-4.0.2-arm64.dmg",
  bytes: 50_030_766,
  sha256: "fd462da6204cbf9758b44c7ce1c29d5fe5cab4f31ba308d33c125f1b170401c3",
  bundleName: "Audacity 4.app",
  bundleId: "org.audacityteam.audacity4",
  executableName: "audacity",
  teamId: "6EPAF2X3PR",
  mod: {
    id: "new-project",
    name: "New project on launch",
    summary: "Open a blank project when Audacity starts. First launch and recovery take priority.",
  },
  launch: (profile, newProject) => ({
    args: [
      "--crash-dumps-dir",
      profile + "/tmp",
      ...(newProject ? ["--session-type", "start-with-new"] : []),
    ],
    // Skip both sides of Audacity 4's forwarding to a per-user singleton.
    env: { AU_ALLOW_MULTIPLE_PROCESSES: "1" },
  }),
});

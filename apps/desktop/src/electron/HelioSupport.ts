// @effect-diagnostics nodeBuiltinImport:off -- Electron main manages one optional Helio resource in the Store home.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { musicProfile, privateDirectory, readPreference } from "./MuseScoreHelioProfile.ts";
import type { NativeExternalManifest, NativeExternalStoredState } from "./NativeExternalApp.ts";

const version = "3.18";
const bytes = 6_707_343;
const customScale = {
  id: "custom-scale",
  name: "Custom scale",
  summary: "Add an editable scale to Helio’s scale picker. Start with a blues scale.",
};

function parseScale(content: string) {
  const value: unknown = JSON.parse(content);
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== 2 ||
    !("name" in value) ||
    typeof value.name !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9 #()+-]{0,39}$/.test(value.name) ||
    !("intervals" in value) ||
    !Array.isArray(value.intervals) ||
    value.intervals.length < 2 ||
    value.intervals.length > 12 ||
    !value.intervals.every(
      (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0,
    ) ||
    value.intervals.reduce((sum, n) => sum + n, 0) !== 12
  ) {
    throw new Error("Use a short scale name and positive integer intervals totaling 12 semitones.");
  }
  return { name: value.name, intervals: value.intervals };
}

const scale = musicProfile(
  "scale.json",
  { name: "Studio Blues", intervals: [3, 2, 1, 1, 3, 2] },
  parseScale,
);

function resource(input: ReturnType<typeof parseScale>) {
  const item = { name: input.name, period: 12, intervals: input.intervals.join(" ") };
  return JSON.stringify({ scales: { scale: [item] } }) + "\n";
}

async function inspectFile(path: string) {
  return NodeFSP.lstat(path).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
}

async function syncScale(profile: string, enabled: boolean, state: NativeExternalStoredState) {
  const previous = state.managedKeys?.scale?.value;
  if (!enabled && previous === undefined) return state;

  const documents = NodePath.join(profile, "Documents/Helio");
  const library = NodePath.join(profile, "Library/Helio");
  await Promise.all([privateDirectory(documents), privateDirectory(library)]);
  const path = NodePath.join(documents, "scales.json");
  const stat = await inspectFile(path);
  const owned =
    stat?.isFile() &&
    stat.nlink === 1 &&
    stat.size <= 4096 &&
    typeof previous === "string" &&
    previous.length <= 4096 &&
    readPreference(path) === resource(parseScale(previous));

  if (!enabled) {
    if (owned) await NodeFSP.unlink(path);
    return { ...state, managedKeys: undefined };
  }

  // Helio falls back to Library/Helio. Never shadow or overwrite an existing user collection.
  if ((stat && !owned) || (await inspectFile(NodePath.join(library, "scales.json")))) {
    throw new Error("Helio already has custom scales. Turn off Custom scale to keep using them.");
  }
  const input = scale.read(profile);
  const value = JSON.stringify(input);
  if (owned && previous === value) return state;
  const temp = NodePath.join(documents, `.scale-${NodeCrypto.randomUUID()}`);
  try {
    await NodeFSP.writeFile(temp, resource(input), { flag: "wx", mode: 0o600 });
    if (owned) await NodeFSP.rename(temp, path);
    else await NodeFSP.link(temp, path);
  } finally {
    await NodeFSP.rm(temp, { force: true });
  }
  return { ...state, managedKeys: { scale: { value, hadPrevious: false } } };
}

export const HELIO_NATIVE_MANIFEST: NativeExternalManifest = {
  id: "helio",
  name: "Helio",
  version,
  minCompatibleVersion: version,
  normalizeVersion: (raw) => (raw === version ? version : null),
  license: "GPL-3.0-only",
  sourceUrl: "https://github.com/helio-fm/helio-sequencer",
  urls: [`https://ci.helio.fm/helio-${version}.dmg`],
  bytes,
  maxDownloadBytes: bytes,
  sha256: "b84ffd9b5015e8eca193e76799c49eb86ee8f4bb8c0ea3ff63f50b9a6e96bb61",
  bundleName: "Helio.app",
  executableName: "Helio",
  bundleId: "fm.helio",
  teamId: "EQL633LLC8",
  systemAppNames: [],
  verifyGatekeeper: true,
  stripCopyMetadataPreserveQuarantine: true,
  mods: [customScale],
  ...scale.settings,
  editPrompt: (workspace) =>
    `Edit only scale.json in ${workspace}. Use a unique name of up to 40 characters starting with a letter or digit and an intervals array of 2 to 12 positive integers in semitones totaling 12. Example {"name":"Studio Blues","intervals":[3,2,1,1,3,2]}. Enable Custom scale and reopen Helio from the Store. Leave projects, other scale collections, audio, MIDI and plug-ins untouched.`,
  async syncProfile(profile, enabled, state) {
    await scale.prepare(profile);
    return syncScale(profile, enabled.has(customScale.id), state);
  },
  buildLaunch: (profile) => ({ args: [], env: scale.env(profile) }),
};

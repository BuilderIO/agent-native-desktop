// @effect-diagnostics nodeBuiltinImport:off -- Electron main installs and removes isolated Audacity Nyquist plug-ins.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { privateDirectory } from "./MuseScoreHelioProfile.ts";
import type { NativeExternalModSpec, NativeExternalStoredState } from "./NativeExternalApp.ts";

export const AUDACITY_DETECT_PLOSIVES_MOD_ID = "detect-plosives";
export const AUDACITY_TAME_SIBILANCE_MOD_ID = "tame-sibilance";

export const AUDACITY_DETECT_PLOSIVES_FILENAME = "agent-native-detect-plosives.ny";
export const AUDACITY_TAME_SIBILANCE_FILENAME = "agent-native-tame-sibilance.ny";

export const AUDACITY_MOD_SPECS: readonly NativeExternalModSpec[] = [
  {
    id: AUDACITY_DETECT_PLOSIVES_MOD_ID,
    name: "Detect plosives",
    summary: "Label the pops and thumps in a voice recording so you can fix each one.",
  },
  {
    id: AUDACITY_TAME_SIBILANCE_MOD_ID,
    name: "Tame sibilance",
    summary: "Soften harsh S and SH sounds in a voice recording.",
  },
];

// Nyquist runs inside Audacity's own process. Both plug-ins are plain data in the private profile.
export function buildDetectPlosivesNy(): string {
  return `;nyquist plug-in
;version 4
;type analyze
;name "Detect plosives"
;action "Detecting plosives..."
;author "Agent Native"
;release 1.0
;control thr "Thump level to label (dB)" real "" -30 -60 0
;control hop "Merge pops closer than (ms)" int "" 250 50 1000

; A plosive is a burst of air below about 70 Hz that is louder than the voice
; above 150 Hz. Requiring both keeps a deep, loud voice from being labeled.
(setf rate (snd-srate *track*))
(setf win (round (* rate 0.01)))
(defun band-level (s) (snd-sqrt (snd-avg (mult s s) win win op-average)))
(setf low (band-level (lowpass4 (highpass2 *track* 20) 70)))
(setf body (band-level (highpass4 *track* 150)))
(setf erate (snd-srate low))
(setf thr-lin (db-to-linear thr))
(setf gap (/ hop 1000.0))
(setf out nil)
(setf start nil)
(setf last-end -10.0)
(setf n 0)
(let ((lv (snd-fetch low)) (bv (snd-fetch body)))
  (while (and lv bv)
    (let ((tm (/ n erate)) (hit (and (> lv thr-lin) (> lv bv))))
      (cond ((and hit (not start)) (setf start tm))
            ((and (not hit) start)
             (if (and out (< (- start last-end) gap))
                 (setf out (cons (list (first (first out)) tm "Plosive") (rest out)))
                 (push (list start tm "Plosive") out))
             (setf last-end tm)
             (setf start nil))))
    (incf n)
    (setf lv (snd-fetch low))
    (setf bv (snd-fetch body))))
(if out (reverse out) "No plosives found.")
`;
}

export function buildTameSibilanceNy(): string {
  return `;nyquist plug-in
;version 4
;type process
;name "Tame sibilance"
;action "Taming sibilance..."
;author "Agent Native"
;release 1.0
;control fc "Sibilance starts at (Hz)" int "" 5500 3000 10000
;control thr "Threshold (dB)" real "" -30 -60 -6
;control amt "Reduction (0 to 100%)" int "" 100 0 100

(setf thr-lin (db-to-linear thr))
(setf k (/ amt 100.0))
; Split at the crossover with matched 4th-order Linkwitz-Riley filters so the
; two bands add back to the original when nothing is reduced.
(defun deess (s)
  (let* ((hi (highpass2 (highpass2 s fc) fc))
         (lo (lowpass2 (lowpass2 s fc) fc))
         (env (snd-sqrt (snd-avg (mult hi hi) 220 110 op-average)))
         (g (s-min (const 1.0 (/ (snd-length s ny:all) (snd-srate s))) (mult thr-lin (recip (sum 1e-6 env)))))
         (gk (sum (- 1.0 k) (mult k g))))
    (sum lo (mult hi gk))))
(multichan-expand #'deess *track*)
`;
}

const MANAGED_PLUGINS = [
  {
    id: AUDACITY_DETECT_PLOSIVES_MOD_ID,
    filename: AUDACITY_DETECT_PLOSIVES_FILENAME,
    build: buildDetectPlosivesNy,
  },
  {
    id: AUDACITY_TAME_SIBILANCE_MOD_ID,
    filename: AUDACITY_TAME_SIBILANCE_FILENAME,
    build: buildTameSibilanceNy,
  },
] as const;

export function audacityPluginsDir(profile: string): string {
  return NodePath.join(
    profile,
    "Library",
    "Application Support",
    "Audacity",
    "Audacity4",
    "Plug-Ins",
  );
}

async function inspectPath(filePath: string) {
  return NodeFSP.lstat(filePath).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
}

async function writeManagedFile(filePath: string, content: string): Promise<void> {
  const existing = await inspectPath(filePath);
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    throw new Error(`Audacity plug-in ${NodePath.basename(filePath)} must be a regular file.`);
  }
  const temp = NodePath.join(
    NodePath.dirname(filePath),
    `.${NodePath.basename(filePath)}.${NodeCrypto.randomUUID()}`,
  );
  try {
    await NodeFSP.writeFile(temp, content, { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temp, filePath);
  } finally {
    await NodeFSP.rm(temp, { force: true }).catch(() => {});
  }
}

async function removeManagedFile(filePath: string): Promise<void> {
  const stat = await inspectPath(filePath);
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Audacity plug-in ${NodePath.basename(filePath)} must be a regular file.`);
  }
  await NodeFSP.unlink(filePath);
}

export async function syncAudacityMods(
  profile: string,
  enabled: ReadonlySet<string>,
  state: NativeExternalStoredState,
): Promise<NativeExternalStoredState> {
  const dir = audacityPluginsDir(profile);
  // Audacity creates this folder itself, so stay out of a profile that never used mods.
  if (!MANAGED_PLUGINS.some((plugin) => enabled.has(plugin.id))) {
    for (const plugin of MANAGED_PLUGINS) {
      await removeManagedFile(NodePath.join(dir, plugin.filename));
    }
    return state;
  }
  let current = profile;
  for (const segment of ["Library", "Application Support", "Audacity", "Audacity4", "Plug-Ins"]) {
    current = NodePath.join(current, segment);
    await privateDirectory(current);
  }
  for (const plugin of MANAGED_PLUGINS) {
    const target = NodePath.join(dir, plugin.filename);
    if (enabled.has(plugin.id)) await writeManagedFile(target, plugin.build());
    else await removeManagedFile(target);
  }
  return state;
}

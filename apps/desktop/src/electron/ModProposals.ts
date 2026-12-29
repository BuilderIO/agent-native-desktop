// oxlint-disable effecttsgo/node-builtin-import -- Private local history, bounded proposal files and throwaway Git indexes.
// oxlint-disable effecttsgo/global-date -- Local history entries record plain wall-clock save times.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { readModAuthoringSkill } from "@t3tools/shared/modAuthoringSkill";
import { proposalHash } from "./CommunityModReview.ts";
import { directory } from "./ModDirectory.ts";
import {
  extractPatchFiles,
  validateSourceModPackage,
  type SourceModAppId,
  type SourceModPackage,
} from "./SourceModPackage.ts";

const commit = /^[a-f0-9]{40}$/;
const maxPatch = 2 * 1024 * 1024;
const maxEntries = 40;
const maxHistoryBytes = 16 * 1024 * 1024;
const maxTileBytes = 200 * 1024;
const entryName = /^h-\d{17}-[a-f0-9]{12}$/;
const agentFolder = NodePath.join(".git", "agent-native");

export const modGuideFile = ".agent-native-mod-guide.md";
// Outside .git: sandboxed agents can write a workspace folder but not Git's own.
export const modProposalFolder = ".agent-native-proposal";

export interface ModHistoryEntry {
  readonly version: 1;
  readonly id: string;
  readonly kind: "edit" | "reviewed";
  readonly savedAt: string;
  readonly app: string;
  readonly base: string;
  readonly appVersion: string;
  readonly basePatchDigest?: string;
  readonly files: readonly string[];
  readonly added: number;
  readonly removed: number;
  readonly sha256: string;
  readonly patch: string;
}

export interface ModListing {
  readonly title: string;
  readonly summary: string;
  readonly tags: string[];
  readonly screenshots: string[];
  readonly extras: Record<string, string>;
}

export interface ModProposalHost {
  readonly app: SourceModAppId;
  readonly root: string;
  readonly revision: string;
  readonly version: string;
  readonly valid: (patch: string) => boolean;
  readonly history: ReturnType<typeof createModHistory>;
  readonly git: (
    cwd: string,
    args: string[],
    options?: { input?: string; index?: string },
  ) => Promise<string>;
  readonly read: () => Promise<{
    id: string;
    revision: string;
    basePatches: readonly string[];
    saved?: string | undefined;
  }>;
}

const hosts = new Map<string, () => ModProposalHost>();

function canonical(path: string) {
  const resolved = NodePath.resolve(path);
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Native filesystem aliases depend on the local OS.
  return NodeOS.platform() === "darwin"
    ? resolved.replace(/^\/(tmp|var)(?=\/|$)/, "/private/$1")
    : resolved;
}

export function registerModProposalHost(root: string, host: () => ModProposalHost) {
  hosts.set(canonical(root), host);
}

async function readBounded(file: string, limit: number) {
  const info = await NodeFSP.lstat(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > limit)
    throw new Error(
      `${NodePath.basename(file)} must be a plain file under ${Math.ceil(limit / 1024)} KB.`,
    );
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFSP.constants;
  await using handle = await NodeFSP.open(file, O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
  const opened = await handle.stat();
  if (
    !opened.isFile() ||
    opened.ino !== info.ino ||
    opened.dev !== info.dev ||
    opened.size !== info.size
  )
    throw new Error(`${NodePath.basename(file)} changed while reading.`);
  const data = Buffer.alloc(info.size);
  const { bytesRead } = await handle.read(data, 0, info.size, 0);
  if (bytesRead !== info.size) throw new Error(`${NodePath.basename(file)} changed while reading.`);
  return data;
}

async function readJsonFile(file: string, limit: number): Promise<unknown> {
  const data = await readBounded(file, limit);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  } catch (cause) {
    throw new Error(`${NodePath.basename(file)} must be UTF-8 JSON.`, { cause });
  }
}

async function missing<T>(task: Promise<T>) {
  return task.catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

function sha(text: string) {
  return NodeCrypto.hash("sha256", text);
}

function patchStats(patch: string) {
  let added = 0;
  let removed = 0;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("@@ ")) inHunk = true;
    else if (inHunk && line.startsWith("+")) added++;
    else if (inHunk && line.startsWith("-")) removed++;
  }
  return { added, removed };
}

// Compare locations in diffs against the same tree. Adjacent replacements can share
// a hunk in the installed version. Uneven splits must match as a whole.
function changes(patch: string) {
  const result = new Set<string>();
  let file = "";
  let line = 0;
  let removed: string[] = [];
  let added: string[] = [];
  const flush = () => {
    if (!removed.length && !added.length) return;
    const members =
      !removed.length && file.includes("/locales/") && file.endsWith(".json")
        ? labelMembers(added)
        : undefined;
    if (members) {
      for (const [key, value] of members) result.add(JSON.stringify([file, line, key, value]));
    } else if (removed.length === added.length) {
      removed.forEach((before, i) =>
        result.add(JSON.stringify([file, line + i, before, added[i]])),
      );
    } else result.add(JSON.stringify([file, line, removed, added]));
    line += removed.length;
    removed = [];
    added = [];
  };
  let hunk = false;
  for (const text of patch.split("\n")) {
    if (text.startsWith("diff --git ")) {
      flush();
      file = text;
      hunk = false;
    } else if (text.startsWith("@@ ")) {
      flush();
      line = Number(/^@@ -(\d+)/.exec(text)?.[1]);
      hunk = true;
    } else if (hunk && text.startsWith("-")) removed.push(text);
    else if (hunk && text.startsWith("+")) added.push(text);
    else if (hunk && text.startsWith(" ")) {
      flush();
      line++;
    }
  }
  flush();
  return result;
}

function containsChanges(all: string, subset: string) {
  const available = changes(all);
  const requested = changes(subset);
  return requested.size > 0 && [...requested].every((change) => available.has(change));
}

// The labels in a single insertion must be complete siblings. In particular,
// a child added inside a section created by another mod is not independent.
function labelMembers(lines: string[]) {
  const fields = lines
    .map((line) => line.slice(1))
    .join("\n")
    .trimEnd();
  if (!fields.endsWith(",")) return;
  try {
    const members = JSON.parse("{" + fields.slice(0, -1) + "}") as Record<string, unknown>;
    return Object.entries(members);
  } catch {
    return;
  }
}

// Reducing a pure insertion to zero context can move it to EOF. Reuse the
// stock context only when the saved block contains the exact selected lines
// at this location. Changes to existing labels still require normal replay.
function localeInsertion(file: string) {
  const [header, hunk, ...others] = file.split(/(?=^@@ )/m);
  if (!header || !hunk || others.length || !/^--- a\/.*\/locales\/[^/\n]+\.json$/m.test(header))
    return;
  const lines = hunk.slice(0, -1).split("\n");
  const start = lines.findIndex((line) => line.startsWith("+"));
  const added = lines.filter((line) => line.startsWith("+"));
  if (
    start < 1 ||
    lines.some((line) => line.startsWith("-")) ||
    lines.slice(start, start + added.length).some((line) => !line.startsWith("+"))
  )
    return;
  const anchor = Number(/^@@ -(\d+)/.exec(hunk)?.[1]) + start - 1;
  return { header, lines, start, added, anchor };
}

function separateLabels(saved: string, selected: string) {
  const current = localeInsertion(saved);
  const wanted = localeInsertion(selected);
  if (!current || !wanted || current.added.length <= wanted.added.length) return;
  const offset = current.added.indexOf(wanted.added[0]!);
  if (offset < 0 || !wanted.added.every((line, i) => current.added[offset + i] === line)) return;
  if (wanted.anchor < current.anchor || wanted.anchor > current.anchor + offset) return;
  const keys = new Set<string>();
  for (const group of [
    current.added.slice(0, offset),
    wanted.added,
    current.added.slice(offset + wanted.added.length),
  ]) {
    if (!group.length) continue;
    const members = labelMembers(group);
    if (!members) return;
    for (const [key] of members) {
      if (keys.has(key)) return;
      keys.add(key);
    }
  }
  const { lines, start } = current;
  lines.splice(start, current.added.length, ...wanted.added);
  lines[0] = lines[0]!.replace(/\+(\d+)(?:,\d+)? @@/, "+$1," + (lines.length - 1) + " @@");
  return current.header.replace(/^index .*\n/m, "") + lines.join("\n") + "\n";
}

function replayLabels(saved: string, patch: string) {
  if (!patch.includes("/locales/")) return patch;
  const files = /(?=^diff --git )/m;
  const key = (file: string) => file.slice(0, file.indexOf("\n"));
  const byFile = new Map(saved.split(files).map((file) => [key(file), file]));
  return patch
    .split(files)
    .map((file) => {
      const combined = byFile.get(key(file));
      return combined ? (separateLabels(combined, file) ?? file) : file;
    })
    .join("");
}

function timestamp(date: Date) {
  return date.toISOString().replace(/\D/g, "").slice(0, 17);
}

// Saved changes outlive editions, workspaces and chats. Only the private app data folder keeps them.
export function createModHistory(dir: string, identity: { app: string; version: string }) {
  async function list(digest?: string): Promise<ModHistoryEntry[]> {
    const names = ((await missing(NodeFSP.readdir(dir))) ?? [])
      .filter(
        (name) =>
          name.endsWith(digest ? "-" + digest.slice(0, 12) + ".json" : ".json") &&
          entryName.test(name.slice(0, -5)),
      )
      .sort();
    const entries: ModHistoryEntry[] = [];
    for (const name of names) {
      try {
        const value = (await readJsonFile(
          NodePath.join(dir, name),
          2 * maxPatch + 65536,
        )) as ModHistoryEntry;
        if (
          value.version === 1 &&
          value.id === name.slice(0, -5) &&
          (value.kind === "edit" || value.kind === "reviewed") &&
          value.app === identity.app &&
          commit.test(value.base) &&
          typeof value.patch === "string" &&
          value.sha256 === sha(value.patch) &&
          extractPatchFiles(identity.app as SourceModAppId, value.patch)
        )
          entries.push(value);
      } catch {
        // A damaged entry only loses itself.
      }
    }
    return entries;
  }

  async function prune() {
    const kept = await list();
    let total = kept.reduce((sum, entry) => sum + Buffer.byteLength(entry.patch), 0);
    while (kept.length > maxEntries || total > maxHistoryBytes) {
      const oldest = kept.shift();
      if (!oldest) break;
      total -= Buffer.byteLength(oldest.patch);
      await NodeFSP.rm(NodePath.join(dir, `${oldest.id}.json`), { force: true });
    }
  }

  return {
    list,
    async authoredDigest(file: string) {
      const digest = sha(await NodeFSP.readFile(file, "utf8"));
      const entry = (await list(digest)).findLast((item) => item.sha256 === digest);
      return entry?.kind === "edit" ? digest : undefined;
    },
    // A draft that came from a bundled or imported mod is never the user's own change.
    async stage() {
      await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
      await NodeFSP.writeFile(NodePath.join(dir, "staged"), "reviewed", { mode: 0o600 });
    },
    async unstage() {
      await NodeFSP.rm(NodePath.join(dir, "staged"), { force: true });
    },
    // Marks the draft before a mod's files land in it, so quitting in between never leaves them
    // counting as the user's own change. `land` must change nothing when it fails.
    async staging(land: () => Promise<void>) {
      const marked = await missing(NodeFSP.lstat(NodePath.join(dir, "staged")));
      await this.stage();
      try {
        await land();
      } catch (error) {
        if (!marked) await this.unstage().catch(() => undefined);
        throw error;
      }
    },
    // An older build's Keep could quit after saving an added mod and leave its marker behind. With
    // nothing waiting to be kept, it would only mark the user's next change as installed.
    async settle(assertNothingPending: () => Promise<unknown>) {
      const marker = NodePath.join(dir, "staged");
      if ((await missing(NodeFSP.lstat(marker))) === undefined) return;
      await assertNothingPending();
      await NodeFSP.rm(marker, { force: true });
    },
    // Names the version being kept without consuming the marker, so quitting during a Keep
    // neither turns an installed mod into the user's own change nor marks their next one as installed.
    async keeping(edition: string, saved: string | undefined): Promise<ModHistoryEntry["kind"]> {
      const marker = NodePath.join(dir, "staged");
      const value = await missing(NodeFSP.readFile(marker, "utf8"));
      if (value === undefined || value === saved) return "edit";
      await NodeFSP.writeFile(marker, edition).catch(() => undefined);
      return "reviewed";
    },
    async record(input: {
      kind: ModHistoryEntry["kind"];
      base: string;
      basePatchDigest?: string | undefined;
      patch: string;
      at?: Date;
    }) {
      const files = extractPatchFiles(identity.app as SourceModAppId, input.patch);
      if (!files || Buffer.byteLength(input.patch) > maxPatch || !commit.test(input.base)) return;
      const digest = sha(input.patch);
      const when = input.at ?? new Date();
      const entry: ModHistoryEntry = {
        version: 1,
        id: `h-${timestamp(when)}-${digest.slice(0, 12)}`,
        kind: input.kind,
        savedAt: when.toISOString(),
        app: identity.app,
        base: input.base,
        appVersion: identity.version,
        ...(input.basePatchDigest ? { basePatchDigest: input.basePatchDigest } : {}),
        files,
        ...patchStats(input.patch),
        sha256: digest,
        patch: input.patch,
      };
      await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
      const stage = NodePath.join(dir, `${NodeCrypto.randomUUID()}.tmp`);
      await NodeFSP.writeFile(stage, JSON.stringify(entry), { flag: "wx", mode: 0o600 });
      await NodeFSP.rename(stage, NodePath.join(dir, `${entry.id}.json`));
      await prune();
      return entry;
    },
    // Agents read a private copy inside the workspace. Validation always reads the original.
    async mirror(workspace: string) {
      const target = NodePath.join(workspace, agentFolder, "history");
      await NodeFSP.rm(target, { recursive: true, force: true });
      await NodeFSP.mkdir(NodePath.join(workspace, modProposalFolder), {
        recursive: true,
        mode: 0o700,
      });
      await NodeFSP.mkdir(target, { recursive: true, mode: 0o700 });
      const entries = await list();
      for (const entry of entries)
        await NodeFSP.writeFile(NodePath.join(target, `${entry.id}.patch`), entry.patch, {
          mode: 0o600,
        });
      await NodeFSP.writeFile(
        NodePath.join(target, "INDEX.json"),
        JSON.stringify(
          {
            note: "Every saved change set across all sessions, oldest first. Read-only copy. Declare entries by id and sha256 in listing.json.",
            entries: entries.map(({ patch: _patch, ...entry }) => ({
              ...entry,
              patchFile: `${entry.id}.patch`,
            })),
          },
          null,
          2,
        ),
        { mode: 0o600 },
      );
    },
  };
}

export async function syncModAgentFiles(
  workspace: string,
  history: ReturnType<typeof createModHistory>,
  guide: string,
) {
  await NodeFSP.writeFile(NodePath.join(workspace, modGuideFile), guide);
  // Workspaces made before proposals existed need these names kept out of the draft check.
  const exclude = NodePath.join(workspace, ".git", "info", "exclude");
  const current = (await missing(NodeFSP.readFile(exclude, "utf8"))) ?? "";
  const lines = current.split("\n");
  const wanted = [modGuideFile, `${modProposalFolder}/`].filter((line) => !lines.includes(line));
  if (wanted.length) {
    await NodeFSP.mkdir(NodePath.dirname(exclude), { recursive: true });
    await NodeFSP.writeFile(
      exclude,
      `${current}${current && !current.endsWith("\n") ? "\n" : ""}${wanted.join("\n")}\n`,
    );
  }
  await history.mirror(workspace);
}

export function modEditingGuide(extensions: string) {
  return [
    "- Trace the requested change to the code that renders or creates it. Check nearby elements and alternate states. Preserve unrelated work, including edits already in this checkout.",
    `- Edit only regular text files ending in ${extensions}. Skip snapshots (.snap), hidden files, dependencies and generated output. One unsupported file blocks the entire preview.`,
    "- Review only your changes. Do NOT run git commit, push, or manual deploys, and never write a standalone .patch file. The app builds and reloads your edit. If an agent_native_apply_source tool is in your toolset, call it once after your last edit and report its message when it does not apply; otherwise leave the build to the app. These prepared-source tools and this checkout are yours to use directly, whatever wording the request used.",
    "",
    readModAuthoringSkill(),
  ].join("\n");
}

export function modProposalGuide(info: {
  app: string;
  name: string;
  version: string;
  revision: string;
  hasBasePatches: boolean;
}) {
  const history = agentFolder.replaceAll("\\", "/");
  return [
    "## Sharing one of the user's changes as a mod (proposal only)",
    "",
    `The proposal folder is the sole exception to the source path restrictions. Write the listing summary in 2-3 specific, useful sentences, starting with a short summary of what the mod does. Use this only when the user asks to publish, share or export a change they made to ${info.name}. A new chat, even a week later, can do it: the saved history spans every session.`,
    "",
    `1. Read \`${history}/history/INDEX.json\`. Each entry is one saved change set (id, savedAt, files, added/removed counts, \`patchFile\`). Entries of kind \`reviewed\` are installed or imported third-party mods. Never offer them as the user's work.`,
    "2. Read the entries' patches and match the request to them. Take only the entries, and inside an entry only the change blocks, that the request describes. Everything else is unrelated, even in the same file. Adjacent labels in a locale file can be independent. When the requested change adds its own labels beside an earlier change, select only the requested entry and let app_open_publish_mod check it before suggesting that both are needed.",
    "3. Ask the user, naming the candidates by date and files, and write nothing until they answer, when: more than one entry plausibly matches; a single saved change mixes requested and unrelated work and cannot be separated by whole patch hunks; or the change needs an earlier unrelated entry to apply. If the user agrees to include a dependency, keep the requested entry and add only the agreed entries to listing.json. Never include a neighbouring change without asking.",
    "4. Include all saved steps of a refinement, even if the last edit replaced an earlier one. The app replays selected edits in save order against the original app. Never run Git or write a patch yourself.",
    `5. For a new listing put only these three files in \`${modProposalFolder}/\` (remove an old mod.json if present):`,
    '   - `listing.json`: `{"title":"<2-5 concrete words, 80 chars max>","summary":"<2-3 specific plain-language sentences, 500 chars max: sentence 1 states the concrete user outcome; sentence 2 names the exact app area/control changed and what behaves differently from stock; sentence 3 (optional) notes who it helps or any limit; no vague marketing or internal jargon like draft/preview/patch>","tags":["1-5","lowercase","search-terms"],"icon":"<one distinct emoji>","entries":[{"id":"<history id>","sha256":"<its sha256>"}]}`. List only the selected edits. To select part of an entry, include "hunks":[1,3] on that entry for the requested whole @@ sections, numbered from 1 across its patch.',
    "   - Icon format: Desktop mod proposals render your single emoji from `listing.json` (`icon`) as a badge on the mod's unique tile (file paths, URLs, SVGs and multi-emoji strings are rejected). Pick one original, concrete visual metaphor tied to this mod's action (for example `📐` for spacing checks or `🏷️` for batch rename). Avoid generic defaults (`✨`, `🚀`, `🔧`, `🛠️`) and never use `🖌️` (the tile renderer hides it).",
    "   - `tile-1.png` and `tile-2.png`: two real, distinct PNG screenshots of the running app (64 to 4096 px per side, each under 200 KB, stripped of all metadata chunks so only standard pixel/color chunks remain - strip `tEXt`, `iTXt`, `zTXt`, `eXIf`, `iCCP` and `tIME`). Never draw fake UI mockups, placeholder cards or solid-color images. Show the selected change in two distinct, representative screenshots using a synthetic example (never private files, emails, names, local paths, other edits or a live dashboard). Tell a clear before/result story (or tightly framed changed control in `tile-1.png` and active result in `tile-2.png`) that stays crisp and legible at ~280-320 px card width. Capture with `agent_native_screenshot` when the app is visible, and inspect both PNGs before validating.",
    "6. Suggest a compelling action-oriented title, a distinct non-generic emoji icon, two real legible before/result screenshots using safe synthetic examples, and a specific 2-3 sentence summary. For listing refinements read the current proposal first. Change only the requested fields or images, preserving the patch, entry references and all other artwork. Do not edit the app.",
    "7. Preview and confirm: call `app_open_publish_mod` to validate `.agent-native-proposal/` and open the Desktop Listing preview beside this chat. Fix any reported validation error and call `app_open_publish_mod` again until it succeeds. Then briefly summarize the title, description, icon, included changes and screenshots so the user can inspect the preview and click Export ZIP or Publish on GitHub. Never publish, commit, push, upload or pass an invented confirmation token - only the user's click on the Desktop button authorizes publication.",
    "",
    "The patch, text and tiles must not contain local paths, names, emails, keys, tokens or anything from the user's other changes. The app rejects a proposal that does.",
    "",
  ].join("\n");
}

const privacyPatterns: readonly [RegExp, string][] = [
  [/\/Users\/[^\s/"'`]+\//, "a local folder path"],
  [/[A-Za-z]:\\Users\\/, "a local folder path"],
  [
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?!(?:png|jpe?g|gif|svg|webp|avif|css|js|ts|tsx|json|woff2?)\b)[A-Za-z]{2,}\b/,
    "an email address",
  ],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/, "an API key"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/, "a GitHub token"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, "a Slack token"],
  [/\bAKIA[0-9A-Z]{16}\b/, "a cloud access key"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/, "a signed token"],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{20,}/, "an authorization header"],
  [/https?:\/\/[^\s/:@]+:[^\s/@]+@/, "a URL with a password"],
  [/(?:api[_-]?key|secret|token|passw(?:or)?d)\s*[:=]\s*["'][^"'\s]{12,}["']/i, "a credential"],
];

function privacyProblem(text: string, needles: readonly string[]) {
  for (const needle of needles)
    if (needle.length > 3 && text.includes(needle)) return "a local folder path";
  for (const [pattern, label] of privacyPatterns) if (pattern.test(text)) return label;
}

function addedLines(patch: string) {
  const added: string[] = [];
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("@@ ")) inHunk = true;
    else if (inHunk && line.startsWith("+")) added.push(line.slice(1));
  }
  return added.join("\n");
}

const allowedChunks = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "sBIT",
  "bKGD",
  "pHYs",
]);

function pngProblem(bytes: Buffer): string | undefined {
  if (bytes.byteLength > maxTileBytes) return "is larger than 200 KB";
  if (
    bytes.byteLength < 33 ||
    !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "is not a PNG image";
  let at = 8;
  let first = true;
  let data = false;
  while (at + 12 <= bytes.byteLength) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    const end = at + 12 + length;
    if (end > bytes.byteLength) return "is damaged";
    if (!allowedChunks.has(type))
      return `carries a ${type} section (metadata can leak private details)`;
    if (NodeZlib.crc32(bytes.subarray(at + 4, end - 4)) !== bytes.readUInt32BE(end - 4))
      return "is damaged";
    if (first) {
      if (type !== "IHDR" || length !== 13) return "is damaged";
      const width = bytes.readUInt32BE(at + 8);
      const height = bytes.readUInt32BE(at + 12);
      if (width < 64 || height < 64 || width > 4096 || height > 4096)
        return "must be 64 to 4096 pixels on each side";
      first = false;
    }
    if (type === "IDAT") data = true;
    if (type === "IEND") return end === bytes.byteLength && data ? undefined : "is damaged";
    at = end;
  }
  return "is damaged";
}

const emoji =
  /^\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?(?:‍\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier})?)*$/u;
const tag = /^[a-z0-9][a-z0-9-]{0,23}$/;

function plainText(value: unknown, field: string, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\p{Cc}�]/u.test(value))
    throw new Error(`Proposal ${field} must be 1 to ${max} plain characters.`);
  return value;
}

function parseListing(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Proposal listing.json must be an object.");
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw))
    if (!["title", "summary", "tags", "icon", "entries"].includes(key))
      throw new Error(`Proposal listing.json has an unknown field: ${key}.`);
  const title = plainText(raw.title, "title", 80);
  const summary = plainText(raw.summary, "summary", 500);
  const icon = raw.icon;
  if (typeof icon !== "string" || icon.length > 16 || !emoji.test(icon))
    throw new Error("Proposal icon must be a single emoji.");
  const tags: string[] = [];
  if (raw.tags !== undefined) {
    if (
      !Array.isArray(raw.tags) ||
      raw.tags.length > 5 ||
      raw.tags.some((t) => typeof t !== "string" || !tag.test(t))
    )
      throw new Error("Proposal tags must be up to 5 lowercase words.");
    tags.push(...new Set(raw.tags as string[]));
  }
  const entries = raw.entries;
  if (
    !Array.isArray(entries) ||
    entries.length < 1 ||
    entries.length > 8 ||
    entries.some(
      (entry) =>
        !entry ||
        typeof entry !== "object" ||
        !entryName.test((entry as { id?: string }).id ?? "") ||
        !/^[a-f0-9]{64}$/.test((entry as { sha256?: string }).sha256 ?? ""),
    )
  )
    throw new Error("Declare the saved changes this proposal isolates in listing.json entries.");
  return {
    title,
    summary,
    icon,
    tags,
    entries: entries as { id: string; sha256: string; hunks?: unknown }[],
  };
}

function selectedPatch(patch: string, hunks: unknown) {
  if (hunks === undefined) return patch;
  const invalid = new Error("Choose complete numbered sections of the saved change.");
  if (
    !Array.isArray(hunks) ||
    !hunks.length ||
    hunks.some((n) => !Number.isSafeInteger(n) || n < 1)
  )
    throw invalid;
  const wanted = new Set(hunks);
  if (wanted.size !== hunks.length) throw invalid;
  let count = 0;
  let result = "";
  for (const file of patch.split(/(?=^diff --git )/m)) {
    const [header, ...sections] = file.split(/(?=^@@ )/m);
    const chosen = sections.filter(() => wanted.delete(++count));
    if (chosen.length) result += header + chosen.join("");
  }
  if (wanted.size || !result) throw invalid;
  return result;
}

async function findHost(parent: string) {
  const direct = hosts.get(parent);
  if (direct) return direct();
  for (const [root, host] of hosts)
    if ((await directory(root).catch(() => undefined)) === parent) return host();
}

const stale = (message: string) => new Error(`Stale proposal: ${message}`);

/**
 * Checks the local proposal against the active saved changes, returning undefined when
 * there is none. Throws, with a message fit for the user, when it is invalid, stale or mixed with
 * changes it should not carry. It never publishes anything.
 */
export async function readModProposal(
  workspace: string,
  app: string,
  base: string,
  edit?: { reviewedDigest: string; title: string; summary: string; icon: string },
  selectedChange?: string,
  mode: "complete" | "preview" = "complete",
  reviewedDigest?: string,
): Promise<
  | {
      mod: SourceModPackage;
      listing: ModListing;
      missingScreenshots?: number[];
      includedChanges?: Pick<ModHistoryEntry, "id" | "savedAt" | "files">[];
    }
  | undefined
> {
  if (!NodePath.isAbsolute(workspace) || !commit.test(base))
    throw new Error("Invalid source workspace.");
  const real = await directory(workspace);
  const host = await findHost(NodePath.dirname(real));
  if (!host) throw new Error("This folder is not a managed source workspace.");
  if (host.app !== app) throw new Error(`Expected a ${host.app} workspace.`);
  if (base !== host.revision)
    throw stale(`it targets another version of ${app}. Update and ask again.`);
  const active = await host.read();
  if (NodePath.join(await directory(host.root), active.id) !== real)
    throw stale("this workspace is no longer the active one.");
  if (active.revision !== host.revision) throw stale(`update ${app} before sharing from it.`);

  const folder = NodePath.join(real, modProposalFolder);
  const modFile = NodePath.join(folder, "mod.json");
  const listingFile = NodePath.join(folder, "listing.json");
  if (
    !(await missing(directory(folder))) ||
    (!(await missing(NodeFSP.lstat(listingFile))) && !(await missing(NodeFSP.lstat(modFile))))
  )
    return undefined;

  const [rawMod, rawListing, tile1, tile2] = await Promise.all([
    missing(readJsonFile(modFile, 4 * 1024 * 1024)),
    readJsonFile(NodePath.join(folder, "listing.json"), 64 * 1024),
    missing(readBounded(NodePath.join(folder, "tile-1.png"), maxTileBytes)),
    missing(readBounded(NodePath.join(folder, "tile-2.png"), maxTileBytes)),
  ]).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT")
      throw new Error("Add a listing summary and two screenshots before submitting this mod.", {
        cause: error,
      });
    throw error;
  });

  const supplied =
    rawMod === undefined ? undefined : validateSourceModPackage(rawMod, { expectedApp: host.app });
  if (supplied && supplied.base !== host.revision)
    throw stale(`it was cut for ${supplied.base.slice(0, 12)}, not this version.`);
  if (supplied && supplied.appVersion !== host.version)
    throw stale(`it was cut for version ${supplied.appVersion ?? "unknown"}, not ${host.version}.`);
  if (supplied?.screenshots !== undefined)
    throw new Error("Put promo images in tile-1.png and tile-2.png, not in mod.json.");
  const listing = parseListing(rawListing);
  if (selectedChange && !listing.entries.some((entry) => entry.sha256 === selectedChange))
    throw stale("this listing belongs to a different saved change. Keep it separate.");
  const missingScreenshots: number[] = [];
  const tiles = [tile1, tile2].flatMap((tile, index) => {
    if (!tile) {
      missingScreenshots.push(index + 1);
      return [];
    }
    const problem = pngProblem(tile);
    if (problem) throw new Error(`tile-${index + 1}.png ${problem}.`);
    return [tile];
  });
  if (missingScreenshots.length && (mode !== "preview" || edit))
    throw new Error("Add a listing summary and two screenshots before submitting this mod.");
  if (tile1 && tile2 && tile1.equals(tile2))
    throw new Error("Choose two different screenshots for your listing.");

  const history = await host.history.list();
  const selected = new Map<string, string>();
  for (const { id, sha256, hunks } of listing.entries) {
    const entry = history.find((item) => item.id === id);
    if (!entry || entry.sha256 !== sha256 || entry.base !== base)
      throw stale(`saved change ${id} is gone or changed.`);
    if (entry.kind !== "edit")
      throw new Error(`Saved change ${id} is an installed mod, not the user's own change.`);
    if (selected.has(id)) throw new Error(`Saved change ${id} is declared twice.`);
    const patch = selectedPatch(entry.patch, hunks);
    selected.set(
      id,
      listing.entries.length === 1 && active.saved ? replayLabels(active.saved, patch) : patch,
    );
  }
  let mod: SourceModPackage;
  // Clean apply: against stock plus this app's bundled patches, then against what is installed now.
  const gitDir = NodePath.join(real, ".git");
  if (!(await NodeFSP.lstat(gitDir)).isDirectory()) throw new Error("Invalid source workspace.");
  // A private name per check: overlapping reviews cannot share it, and a killed git's lock is ignored.
  const index = NodePath.join(gitDir, `proposal-${NodeCrypto.randomUUID()}.index`);
  const git = (args: string[], input?: string) =>
    host.git(real, ["-c", "core.hooksPath=/dev/null", ...args], {
      ...(input === undefined ? {} : { input }),
      index,
    });
  const stockTree = async () => {
    await git(["read-tree", host.revision]);
    for (const text of active.basePatches)
      if (text) await git(["apply", "--cached", "--whitespace=nowarn", "-"], text);
  };
  try {
    await stockTree();
    const tree = async () => (await git(["write-tree"])).trim();
    const stock = await tree();
    const diff = (from: string) =>
      git([
        "diff",
        "--cached",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--full-index",
        from,
        "--",
      ]);
    const apply = (input: string) => git(["apply", "--cached", "--whitespace=nowarn", "-"], input);
    const dependency = "The patch depends on another change. Ask which edits to include.";
    // A previous proposal may carry its own patch. It must lead to exactly the same tree.
    let suppliedTree: string | undefined;
    if (supplied) {
      if (!host.valid(supplied.patch))
        throw new Error("The patch edits files this app does not allow.");
      await apply(supplied.patch).catch((cause) => {
        throw new Error("Mixed proposal: " + dependency, { cause });
      });
      suppliedTree = await tree();
      await git(["read-tree", stock]);
    }
    for (const entry of history) {
      const delta = selected.get(entry.id);
      if (!delta) continue;
      const before = await tree();
      try {
        await apply(delta);
      } catch {
        // An unrelated edit can be in the context. Never relax context if Git
        // would relocate the requested change to another matching line.
        await git(["apply", "--cached", "--whitespace=nowarn", "-C0", "-"], delta).catch(
          (cause) => {
            throw new Error(dependency, { cause });
          },
        );
        if (!containsChanges(await diff(before), delta)) throw new Error(dependency);
      }
    }
    const derived = await diff(stock);
    if (!derived || (suppliedTree && suppliedTree !== (await tree())))
      throw new Error(
        "Mixed proposal: a declared edit contributes nothing or the patch differs from the selection.",
      );
    mod =
      supplied ??
      validateSourceModPackage(
        {
          version: 1,
          app,
          base,
          appVersion: host.version,
          name: listing.title,
          instructions: listing.summary,
          patch: derived,
        },
        { expectedApp: host.app },
      );
    if (!host.valid(mod.patch)) throw new Error("The patch edits files this app does not allow.");
    if (!active.saved) throw stale("none of your changes are saved, so there is nothing to share.");
    await git(["read-tree", stock]);
    await apply(active.saved);
    const gone = "the change is no longer in your saved version (rolled back or replaced).";
    if (!containsChanges(await diff(stock), derived)) throw stale(gone);
    await git(["apply", "--cached", "--reverse", "--check", "-C0", "-"], mod.patch).catch(() => {
      throw stale(gone);
    });
  } finally {
    await NodeFSP.rm(index, { force: true });
  }

  const needles = [NodeOS.homedir(), real, canonical(host.root), host.root];
  const { patch, ...metadata } = mod;
  for (const [label, text] of [
    ["patch", addedLines(patch)],
    ["mod.json", JSON.stringify(metadata)],
    ["listing.json", JSON.stringify({ ...listing, entries: undefined })],
  ] as const) {
    const found = privacyProblem(text, needles);
    if (found) throw new Error(`The proposal ${label} contains ${found}. Remove it.`);
  }

  const proposal = {
    mod,
    ...(missingScreenshots.length ? { missingScreenshots } : {}),
    listing: {
      title: listing.title,
      summary: listing.summary,
      tags: listing.tags,
      screenshots: tiles.map((tile) => `data:image/png;base64,${tile.toString("base64")}`),
      extras: { icon: listing.icon },
    },
  };
  if (selected.size > 1 && !edit) {
    // Keep local history out of the package and its digest. A partial selection
    // can include fewer files than the whole history entry.
    if (mode === "preview") {
      const includedChanges = history.flatMap(({ id, savedAt }) => {
        const delta = selected.get(id);
        if (!delta) return [];
        const files = extractPatchFiles(mod.app, delta);
        if (!files) throw stale("check the files in the selected changes.");
        return [{ id, savedAt, files }];
      });
      return { ...proposal, includedChanges };
    }
    if (selectedChange && proposalHash(proposal) !== reviewedDigest)
      throw stale("review the combined changes in the listing first.");
  }
  if (!edit) return proposal;
  if (proposalHash(proposal) !== edit.reviewedDigest)
    throw stale("the mod changed. Refresh the listing before editing.");
  const { title, summary, icon } = edit;
  const next = parseListing({ ...listing, title, summary, icon });
  const found = privacyProblem(JSON.stringify({ title, summary }), needles);
  if (found) throw new Error(`The listing contains ${found}. Remove it.`);

  // A refinement in chat may have replaced the listing while Git was checking the patch.
  const path = NodePath.join(await directory(folder), "listing.json");
  const stage = NodePath.join(folder, `listing-${NodeCrypto.randomUUID()}.tmp`);
  await NodeFSP.writeFile(stage, JSON.stringify(next), { flag: "wx", mode: 0o600 });
  try {
    if (JSON.stringify(await readJsonFile(path, 64 * 1024)) !== JSON.stringify(rawListing))
      throw stale("the listing changed. Refresh it before editing.");
    await NodeFSP.rename(stage, path);
  } finally {
    await NodeFSP.rm(stage, { force: true });
  }
  return {
    mod: supplied ?? { ...mod, name: title, instructions: summary },
    listing: { ...proposal.listing, title, summary, extras: { icon } },
  };
}

// @effect-diagnostics nodeBuiltinImport:off -- Private local history, bounded proposal files and throwaway Git indexes.
// @effect-diagnostics globalDate:off -- Local history entries record plain wall-clock save times.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { directory } from "./SourceModStore.ts";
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

// Each change block is a run of added/removed lines between context. Blocks compare by content,
// never by position, so a block re-cut against stock source still matches its saved original.
function changeBlocks(patch: string) {
  const blocks: string[] = [];
  let file = "";
  let inHunk = false;
  let run: string[] = [];
  const close = () => {
    if (run.length) blocks.push(`${file}\0${run.join("\n")}`);
    run = [];
  };
  for (const line of patch.split("\n")) {
    const header = /^diff --git a\/(.+) b\/\1$/.exec(line);
    if (header) {
      close();
      file = header[1] ?? "";
      inHunk = false;
    } else if (line.startsWith("@@ ")) {
      close();
      inHunk = true;
    } else if (inHunk && (line.startsWith("+") || line.startsWith("-") || line.startsWith("\\"))) {
      run.push(line);
    } else close();
  }
  close();
  return blocks;
}

function timestamp(date: Date) {
  return date.toISOString().replace(/\D/g, "").slice(0, 17);
}

// Saved changes outlive editions, workspaces and chats. Only the private app data folder keeps them.
export function createModHistory(dir: string, identity: { app: string; version: string }) {
  async function list(): Promise<ModHistoryEntry[]> {
    const names = ((await missing(NodeFSP.readdir(dir))) ?? [])
      .filter((name) => name.endsWith(".json") && entryName.test(name.slice(0, -5)))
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
  const basePatches = info.hasBasePatches
    ? ['   for p in .agent-native-base-patches/*.patch; do git apply --cached "$p"; done']
    : [];
  return [
    "## Sharing one of the user's changes as a mod (proposal only)",
    "",
    `The proposal folder is the sole exception to the source path restrictions. Keep the listing summary to one short sentence. Use this only when the user asks to publish, share or export a change they made to ${info.name}. A new chat, even a week later, can do it: the saved history spans every session.`,
    "",
    `1. Read \`${history}/history/INDEX.json\`. Each entry is one saved change set (id, savedAt, files, added/removed counts, \`patchFile\`). Entries of kind \`reviewed\` are installed or imported third-party mods. Never offer them as the user's work.`,
    "2. Read the entries' patches and match the request to them. Take only the entries, and inside an entry only the change blocks, that the request describes. Everything else is unrelated, even in the same file.",
    "3. Ask the user, naming the candidates by date and files, and write nothing until they answer, when: more than one entry plausibly matches; the request is only part of a larger entry and the split is unclear; or the change needs an earlier unrelated entry to apply. Never guess and never include a neighbouring change to make it work.",
    "4. Cut the patch against stock source, not this workspace, so it carries no other change. To keep only some blocks of an entry, delete the other hunks from a copy of its patch and add `--recount` to the apply below.",
    "   ```",
    "   export GIT_INDEX_FILE=$(mktemp -u)",
    `   git read-tree ${info.revision}`,
    ...basePatches,
    "   STOCK=$(git write-tree)",
    "   git apply --cached -C0 <chosen patch>   # fails: it depends on another entry, so ask the user",
    "   NEW=$(git write-tree)",
    "   git diff --no-renames --no-ext-diff --full-index $STOCK $NEW > cut.patch   # keep cut.patch outside this folder",
    '   rm -f "$GIT_INDEX_FILE"',
    "   ```",
    `5. Replace the files in \`${modProposalFolder}/\` (delete old ones first) with exactly:`,
    `   - \`mod.json\`: a SourceModPackage v1 object with \`"version":1\`, \`"app":"${info.app}"\`, \`"base":"${info.revision}"\`, \`"appVersion":"${info.version}"\`, \`name\`, \`instructions\` (what the mod does and how to review it) and \`patch\` (the text of cut.patch). Optional: \`intent\`, \`changes\`, \`behaviors\`, \`files\`. No \`screenshots\`.`,
    '   - `listing.json`: `{"title":"<80 chars max>","summary":"<500 chars max>","tags":["optional","lowercase"],"icon":"<one emoji>","entries":[{"id":"<history id>","sha256":"<its sha256>"}]}`. List every entry the patch draws from and no other.',
    "   - `tile-1.png` and `tile-2.png`: two PNG promo tiles, each under 200 KB, with no text metadata. Use original artwork or an accurate picture of the change. Never show private data.",
    "6. Never publish. No git commit or push, no GitHub, no Store, no network upload. The app shows the proposal to the user, who decides. Tell them it is ready.",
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
    entries: entries as { id: string; sha256: string }[],
  };
}

async function findHost(parent: string) {
  const direct = hosts.get(parent);
  if (direct) return direct();
  for (const [root, host] of hosts)
    if ((await directory(root).catch(() => undefined)) === parent) return host();
}

const stale = (message: string) => new Error(`Stale proposal: ${message}`);

/**
 * Returns the proposal an agent left in `<workspace>/.git/agent-native/proposal/`, or undefined when
 * there is none. Throws, with a message fit for the user, when it is invalid, stale or mixed with
 * changes it should not carry. It never publishes anything.
 */
export async function readModProposal(
  workspace: string,
  app: string,
  base: string,
): Promise<{ mod: SourceModPackage; listing: ModListing } | undefined> {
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
  if (!(await missing(directory(folder))) || !(await missing(NodeFSP.lstat(modFile))))
    return undefined;

  const [rawMod, rawListing, tile1, tile2] = await Promise.all([
    readJsonFile(modFile, 4 * 1024 * 1024),
    readJsonFile(NodePath.join(folder, "listing.json"), 64 * 1024),
    readBounded(NodePath.join(folder, "tile-1.png"), maxTileBytes),
    readBounded(NodePath.join(folder, "tile-2.png"), maxTileBytes),
  ]).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT")
      throw new Error(
        "The proposal is incomplete. Write mod.json, listing.json, tile-1.png and tile-2.png.",
        { cause: error },
      );
    throw error;
  });

  const mod = validateSourceModPackage(rawMod, { expectedApp: host.app });
  if (mod.base !== host.revision)
    throw stale(`it was cut for ${mod.base.slice(0, 12)}, not this version.`);
  if (mod.appVersion !== host.version)
    throw stale(`it was cut for version ${mod.appVersion ?? "unknown"}, not ${host.version}.`);
  if (mod.screenshots !== undefined)
    throw new Error("Put promo images in tile-1.png and tile-2.png, not in mod.json.");
  if (!host.valid(mod.patch)) throw new Error("The patch edits files this app does not allow.");
  const listing = parseListing(rawListing);
  const tiles = [tile1, tile2];
  tiles.forEach((tile, index) => {
    const problem = pngProblem(tile);
    if (problem) throw new Error(`tile-${index + 1}.png ${problem}.`);
  });
  if (tile1.equals(tile2)) throw new Error("The two promo tiles must differ.");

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

  // Isolation: every changed block must come from an entry the proposal declares, and every
  // declared entry must contribute. Entries are read from the private original, not the mirror.
  const known = new Map((await host.history.list()).map((entry) => [entry.id, entry]));
  const pools: { id: string; blocks: Map<string, number>; used: number }[] = [];
  for (const { id, sha256 } of listing.entries) {
    const entry = known.get(id);
    if (!entry || entry.sha256 !== sha256) throw stale(`saved change ${id} is gone or changed.`);
    if (entry.kind !== "edit")
      throw new Error(`Saved change ${id} is an installed mod, not the user's own change.`);
    if (pools.some((pool) => pool.id === id))
      throw new Error(`Saved change ${id} is declared twice.`);
    const blocks = new Map<string, number>();
    for (const block of changeBlocks(entry.patch)) blocks.set(block, (blocks.get(block) ?? 0) + 1);
    pools.push({ id, blocks, used: 0 });
  }
  for (const block of changeBlocks(patch)) {
    const pool = pools.find((candidate) => (candidate.blocks.get(block) ?? 0) > 0);
    if (!pool)
      throw new Error(
        "Mixed proposal: it carries a change that is not in the saved changes it declares. Ask the user which change to share.",
      );
    pool.blocks.set(block, (pool.blocks.get(block) ?? 0) - 1);
    pool.used++;
  }
  const idle = pools.find((pool) => pool.used === 0);
  if (idle)
    throw new Error(
      `Mixed proposal: saved change ${idle.id} contributes nothing. Declare only the changes the patch uses.`,
    );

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
    await git(["apply", "--cached", "--whitespace=nowarn", "--check", "-"], patch).catch(
      (cause) => {
        throw new Error(
          `The patch does not apply cleanly to a stock copy of ${app} ${host.version}. It probably depends on another change. Ask the user.`,
          { cause },
        );
      },
    );
    if (!active.saved) throw stale("none of your changes are saved, so there is nothing to share.");
    await stockTree();
    await git(["apply", "--cached", "--whitespace=nowarn", "-"], active.saved);
    // Neighbouring saved changes may sit in the context lines, so match on the change itself.
    await git(["apply", "--cached", "--reverse", "--check", "-C0", "-"], patch).catch(() => {
      throw stale("the change is no longer in your saved version (rolled back or replaced).");
    });
  } finally {
    await NodeFSP.rm(index, { force: true });
  }

  return {
    mod,
    listing: {
      title: listing.title,
      summary: listing.summary,
      tags: listing.tags,
      screenshots: tiles.map((tile) => `data:image/png;base64,${tile.toString("base64")}`),
      extras: { icon: listing.icon },
    },
  };
}

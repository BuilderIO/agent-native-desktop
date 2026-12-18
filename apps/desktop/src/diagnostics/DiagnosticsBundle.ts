// @effect-diagnostics nodeBuiltinImport:off - Pure byte work: zip framing needs zlib's raw deflate and CRC-32.
import * as NodeZlib from "node:zlib";

/** Per log group (current file plus rotated backups), newest bytes win. */
export const DIAGNOSTICS_LOG_GROUP_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Only these names ever enter a bundle, so heap snapshots, databases, auth files and anything
 * else dropped into the log directory stay out by construction. A trailing `.N` is a rotated
 * backup; `server-child-<instance>.log` belongs to a secondary backend (WSL and others).
 */
const LOG_FILE =
  /^(desktop\.trace\.ndjson|server\.trace\.ndjson|event-loop-stalls\.ndjson|server-child(?:-[\w.-]+?)?\.log)(?:\.(\d+))?$/;
const LOG_GROUP_ORDER = [
  "desktop.trace.ndjson",
  "server.trace.ndjson",
  "event-loop-stalls.ndjson",
  "server-child.log",
];

export interface LogGroupFiles {
  readonly group: string;
  /** Newest first: the live file, then `.1`, `.2`, and so on. */
  readonly files: readonly string[];
}

export function selectLogGroups(fileNames: readonly string[]): readonly LogGroupFiles[] {
  const groups = new Map<string, Array<{ file: string; age: number }>>();
  for (const file of fileNames) {
    const match = LOG_FILE.exec(file);
    if (match === null) continue;
    const group = match[1] ?? file;
    groups.set(group, [...(groups.get(group) ?? []), { file, age: Number(match[2] ?? 0) }]);
  }
  const rank = (group: string) => {
    const index = LOG_GROUP_ORDER.indexOf(group);
    return index === -1 ? LOG_GROUP_ORDER.length : index;
  };
  return [...groups]
    .toSorted(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([group, files]) => ({
      group,
      files: files.toSorted((a, b) => a.age - b.age).map(({ file }) => file),
    }));
}

/** Joins chunks (newest first) oldest-to-newest, keeping the last `maxBytes` from a whole line. */
export function joinNewestTail(newestFirst: readonly Uint8Array[], maxBytes: number): Uint8Array {
  const kept: Uint8Array[] = [];
  let remaining = maxBytes;
  for (const chunk of newestFirst) {
    if (remaining <= 0) break;
    kept.push(chunk.byteLength <= remaining ? chunk : chunk.subarray(chunk.byteLength - remaining));
    remaining -= chunk.byteLength;
  }
  const joined = Buffer.concat(kept.toReversed());
  if (newestFirst.reduce((total, chunk) => total + chunk.byteLength, 0) <= maxBytes) return joined;
  // A cut file starts mid-line; drop the partial first line.
  const firstNewline = joined.indexOf(0x0a);
  return firstNewline === -1 ? joined : joined.subarray(firstNewline + 1);
}

const REDACTED = "[redacted]";

// Anchored at the start of a key run so a long non-secret run is scanned once, not once per
// character; the lookahead rejects runs without a secret word before any value is considered.
const SECRET_KEY =
  "(?<![\\w.-])(?=[\\w.-]*?(?:token|secret|password|passwd|passphrase|api[_-]?key|apikey|private[_-]?key|credential|authorization|cookie))[\\w.-]+";

// Flags and token counts ("inputTokens: 1200", "hasApiKey: true") are not credentials.
const isHarmlessValue = (head: string, value: string) =>
  /^(?:true|false|null|undefined)$/i.test(value) ||
  (/^\d+$/.test(value) && /tokens\s*[:=]\s*$/i.test(head));

/** Order matters: structured forms run before bare token shapes. */
const SCRUB_RULES: ReadonlyArray<readonly [RegExp, string | ((...match: string[]) => string)]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, REDACTED],
  // Header lines and quoted header values: Authorization, Proxy-Authorization, Cookie, Set-Cookie.
  [
    /\b((?:proxy-)?authorization|set-cookie|cookie)(\\?["']?\s*[:=]\s*\\?["']?)[^\r\n"']*/gi,
    (_m, key, sep) => `${key}${sep}${REDACTED}`,
  ],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, (_m, scheme) => `${scheme} ${REDACTED}`],
  // JSON, query strings, env-style assignments and CLI flags whose key names a secret.
  [
    new RegExp(`(["']?${SECRET_KEY}["']?\\s*[:=]\\s*)(\\\\?["'])[^"'\\r\\n]*(\\\\?["'])`, "gi"),
    (_m, head, open, close) => `${head}${open}${REDACTED}${close}`,
  ],
  [
    new RegExp(`(${SECRET_KEY}\\s*[:=]\\s*)(?!\\[redacted\\])([^\\s"',;&]+)`, "gi"),
    (match, head, value) => (isHarmlessValue(head, value) ? match : `${head}${REDACTED}`),
  ],
  [
    /(?<!-)(--[\w-]*(?:token|secret|password|api-?key|credential)[\w-]*[ =])(?!\[redacted\])\S+/gi,
    (_m, head) => `${head}${REDACTED}`,
  ],
  [/(\bhttps?:\/\/)[^\s/?#@:]*:[^\s/?#@]*@/g, "$1[redacted]@"],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, REDACTED],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, REDACTED],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, REDACTED],
  [/\bAIza[\w-]{30,}/g, REDACTED],
  [/(?<![\w.+-])[\w.+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, "[email]"],
];

/** Redacts credentials and personal identifiers from log text before it leaves the machine. */
export function scrubText(text: string, homeDirectory?: string): string {
  let scrubbed = text;
  if (homeDirectory !== undefined && homeDirectory.length > 1) {
    scrubbed = scrubbed.split(homeDirectory).join("~");
  }
  for (const [pattern, replacement] of SCRUB_RULES) {
    scrubbed = scrubbed.replace(pattern, replacement as string);
  }
  return scrubbed;
}

export interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
}

// Entries carry no modification time (1980-01-01 00:00): exportedAt lives in app-info.json.
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1;

/** Minimal deflate-only zip: names are UTF-8 and every bundle stays far below the 4 GiB zip64 limit. */
export function buildZip(entries: readonly ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const raw = Buffer.from(entry.data);
    const compressed = NodeZlib.deflateRawSync(raw);
    const crc = NodeZlib.crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.byteLength, 18);
    local.writeUInt32LE(raw.byteLength, 22);
    local.writeUInt16LE(name.byteLength, 26);
    locals.push(local, name, compressed);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(8, 10);
    header.writeUInt16LE(DOS_TIME, 12);
    header.writeUInt16LE(DOS_DATE, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(compressed.byteLength, 20);
    header.writeUInt32LE(raw.byteLength, 24);
    header.writeUInt16LE(name.byteLength, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, name);

    offset += local.byteLength + name.byteLength + compressed.byteLength;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBytes.byteLength, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, end]);
}

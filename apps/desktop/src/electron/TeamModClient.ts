// oxlint-disable effecttsgo/node-builtin-import -- the preview directory service stores listings in the launcher's own profile data.
/**
 * Team Mod Store client. Team mods are never "reviewed": they carry no review status and never
 * reach the one-click reviewed installer, and installing stays a manual import. The directory
 * service is a Preview stand-in that lets two profiles share listings through a folder.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { mergeModPrivacy, scanModText, scanPatchPrivacy } from "@t3tools/shared/modPrivacy";
import {
  extractPatchFiles,
  sourceModKey,
  validateSourceModPackage,
  type SourceModAppId,
  type SourceModPackage,
} from "./SourceModPackage.ts";

/** The service's caps. Mirrored here so a submission is refused before it leaves the machine. */
export const teamListingCaps = {
  title: 80,
  summary: 280,
  tags: 8,
  tag: 32,
  screenshots: 3,
  screenshotBytes: 200_000,
  extraKey: 40,
  extraValue: 280,
  extras: 16,
} as const;

const dataUrlPattern = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

export interface TeamListing {
  readonly title: string;
  readonly summary: string;
  readonly tags?: readonly string[];
  /** `data:image/png|jpeg|webp;base64,...` URLs, at most three, each at most 200 KB decoded. */
  readonly screenshots?: readonly string[];
  readonly extras?: Readonly<Record<string, string>>;
}

export interface TeamAuthor {
  readonly email: string;
  readonly name: string;
}

export interface TeamEntry {
  readonly key: string;
  readonly id: string;
  readonly app: SourceModAppId;
  readonly base: string;
  readonly appVersion?: string;
  readonly revision: number;
  readonly supersedesKey?: string;
  readonly visibleAt: string;
  readonly updatedAt: string;
  readonly author: TeamAuthor;
  readonly isAuthor: boolean;
  readonly listing: TeamListing;
  readonly packageSummary: {
    readonly name: string;
    readonly intent?: string;
    readonly files: readonly string[];
  };
}

export interface TeamSubmitResult {
  readonly key: string;
  readonly id: string;
  readonly revision: number;
  readonly supersedesKey?: string;
  readonly visibleAt: string;
  readonly warnings: readonly string[];
}

export type TeamErrorCode =
  | "unauthorized"
  | "not-employee"
  | "invalid"
  | "too-large"
  | "duplicate-key"
  | "not-author"
  | "not-found"
  | "unavailable";

// oxlint-disable-next-line effecttsgo/extends-native-error -- thrown across the launcher bridge as a plain Error with a failure code.
export class TeamModError extends Error {
  readonly code: TeamErrorCode;
  readonly reasons: readonly string[];
  constructor(code: TeamErrorCode, reasons: readonly string[] = []) {
    super(`${code}${reasons.length ? `: ${reasons.join("; ")}` : ""}`);
    this.name = "TeamModError";
    this.code = code;
    this.reasons = reasons;
  }
}

export interface TeamModService {
  submit(input: {
    readonly package: SourceModPackage;
    readonly listing: TeamListing;
  }): Promise<TeamSubmitResult>;
  list(query: { readonly app: SourceModAppId; readonly base: string }): Promise<TeamEntry[]>;
  get(key: string): Promise<{ readonly entry: TeamEntry; readonly package: SourceModPackage }>;
  withdraw(key: string): Promise<void>;
}

const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

/** Plain-text, capped listing. A blank title or summary falls back to the mod's own words. */
export function toServiceListing(value: unknown, pkg: SourceModPackage): TeamListing {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const title = text(raw.title, teamListingCaps.title) || text(pkg.name, teamListingCaps.title);
  const summary =
    text(raw.summary, teamListingCaps.summary) ||
    text(pkg.intent ?? pkg.instructions, teamListingCaps.summary);
  const tags = (Array.isArray(raw.tags) ? raw.tags : [])
    .map((tag) => text(tag, teamListingCaps.tag))
    .filter(Boolean)
    .slice(0, teamListingCaps.tags);
  const screenshots = (Array.isArray(raw.screenshots) ? raw.screenshots : [])
    .filter((item): item is string => {
      if (typeof item !== "string") return false;
      const match = dataUrlPattern.exec(item);
      return !!match && (match[1]!.length * 3) / 4 <= teamListingCaps.screenshotBytes;
    })
    .slice(0, teamListingCaps.screenshots);
  const extras: Record<string, string> = {};
  const source = raw.extras && typeof raw.extras === "object" ? raw.extras : {};
  for (const [key, item] of Object.entries(source)) {
    if (Object.keys(extras).length >= teamListingCaps.extras) break;
    const safeKey = text(key, teamListingCaps.extraKey);
    const safeValue = text(item, teamListingCaps.extraValue);
    if (safeKey && safeValue && safeKey !== "__proto__") extras[safeKey] = safeValue;
  }
  return {
    title,
    summary,
    ...(tags.length ? { tags } : {}),
    ...(screenshots.length ? { screenshots } : {}),
    ...(Object.keys(extras).length ? { extras } : {}),
  };
}

/**
 * The same checks the service runs before a listing becomes visible: a valid package, no
 * blocking secret in the patch or the words around it, and a listing inside its caps.
 * Anything invalid is refused with reasons and nothing leaves the machine.
 */
export function checkTeamSubmission(input: {
  readonly package: unknown;
  readonly listing: unknown;
}): { readonly package: SourceModPackage; readonly listing: TeamListing; readonly key: string } {
  let pkg: SourceModPackage;
  try {
    pkg = validateSourceModPackage(input.package);
  } catch (error) {
    throw new TeamModError("invalid", [error instanceof Error ? error.message : "Invalid mod"]);
  }
  const listing = toServiceListing(input.listing, pkg);
  if (!listing.title || !listing.summary) {
    throw new TeamModError("invalid", ["A listing needs a title and a summary"]);
  }
  const packageText = [
    pkg.name,
    pkg.instructions,
    pkg.intent,
    pkg.goal,
    pkg.context,
    pkg.author,
    pkg.rollback?.notes,
    ...(pkg.examples ?? []),
    ...(pkg.preservedBehaviors ?? []),
    ...(pkg.surfaces ?? []),
    ...(pkg.changes ?? []),
    ...(pkg.acceptanceChecks ?? []),
    ...(pkg.behaviors ?? []),
    ...(pkg.validation?.checks ?? []),
  ]
    .filter((entry): entry is string => Boolean(entry))
    .join("\n");
  const privacy = mergeModPrivacy(
    scanPatchPrivacy(pkg.patch),
    scanModText(packageText, "package"),
    scanModText(
      `${listing.title}\n${listing.summary}\n${(listing.tags ?? []).join(" ")}\n${Object.values(listing.extras ?? {}).join("\n")}`,
      "listing",
    ),
  );
  if (privacy.blocking.length) {
    throw new TeamModError(
      "invalid",
      privacy.blocking.map(
        (finding) =>
          `${finding.kind} in ${finding.file || "mod"}${finding.line ? `:${finding.line}` : ""}`,
      ),
    );
  }
  return { package: pkg, listing, key: sourceModKey(pkg) };
}

export interface TeamHttpResponse {
  readonly status: number;
  readonly json: unknown;
}

/** One request against the team-mods base URL. The transport owns the Labs session. */
export type TeamTransport = (request: {
  readonly method: "GET" | "POST" | "DELETE";
  readonly path: string;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}) => Promise<TeamHttpResponse>;

/** Labs Dispatch guards state-changing routes with this header, so POST and DELETE must send it. */
export const teamRequestHeaders = (
  method: "GET" | "POST" | "DELETE",
): Readonly<Record<string, string>> =>
  method === "GET"
    ? {}
    : {
        "X-Agent-Native-CSRF": "1",
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      };

const errorCodeByStatus: Readonly<Record<number, TeamErrorCode>> = {
  400: "invalid",
  401: "unauthorized",
  403: "not-employee",
  404: "not-found",
  409: "duplicate-key",
  413: "too-large",
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

function failure(response: TeamHttpResponse): TeamModError {
  const body = record(response.json);
  const named = typeof body.error === "string" ? body.error : "";
  const code: TeamErrorCode =
    named === "not-author"
      ? "not-author"
      : named === "not-employee"
        ? "not-employee"
        : (errorCodeByStatus[response.status] ?? "unavailable");
  const reasons = Array.isArray(body.reasons) ? body.reasons.map((item) => String(item)) : [];
  const findings = Array.isArray(body.privacyFindings)
    ? body.privacyFindings.map((item) => {
        const finding = record(item);
        return `${String(finding.kind)} in ${String(finding.file ?? "mod")}${finding.line ? `:${String(finding.line)}` : ""}`;
      })
    : [];
  const all = [...reasons, ...findings];
  return new TeamModError(
    code,
    all.length ? all : typeof body.message === "string" ? [body.message] : [],
  );
}

const keyPattern = /^[a-f0-9]{64}$/;

const checkedKey = (key: string) => {
  if (!keyPattern.test(key)) throw new TeamModError("not-found");
  return key;
};

const parseEntry = (value: unknown): TeamEntry => value as TeamEntry;

/** HTTP client for the employee service. Identity comes from the signed-in Labs session. */
export function createHttpTeamService(transport: TeamTransport): TeamModService {
  const send = async (request: Parameters<TeamTransport>[0]) => {
    let response: TeamHttpResponse;
    try {
      response = await transport({ ...request, headers: teamRequestHeaders(request.method) });
    } catch (error) {
      throw new TeamModError("unavailable", [error instanceof Error ? error.message : "Offline"]);
    }
    if (response.status < 200 || response.status >= 300) throw failure(response);
    return record(response.json);
  };
  return {
    async submit(input) {
      const checked = checkTeamSubmission(input);
      const body = await send({
        method: "POST",
        path: "/submit",
        body: { package: checked.package, listing: checked.listing, expectedKey: checked.key },
      });
      return {
        key: String(body.key),
        id: String(body.id),
        revision: Number(body.revision),
        ...(typeof body.supersedesKey === "string" ? { supersedesKey: body.supersedesKey } : {}),
        visibleAt: String(body.visibleAt),
        warnings: Array.isArray(body.warnings) ? body.warnings.map((item) => String(item)) : [],
      };
    },
    async list(query) {
      const params = new URLSearchParams({ app: query.app, base: query.base, scope: "team" });
      const body = await send({ method: "GET", path: `/list?${params.toString()}` });
      return (Array.isArray(body.items) ? body.items : []).map(parseEntry);
    },
    async get(key) {
      const body = await send({ method: "GET", path: `/get/${checkedKey(key)}` });
      let pkg: SourceModPackage;
      try {
        pkg = validateSourceModPackage(body.package);
      } catch (error) {
        throw new TeamModError("invalid", [error instanceof Error ? error.message : "Invalid mod"]);
      }
      // Never trust the service's key: an edited stored patch must not install under a listed key.
      if (sourceModKey(pkg) !== key) throw new TeamModError("invalid", ["key mismatch"]);
      const entry = parseEntry({
        ...body,
        packageSummary: {
          name: pkg.name,
          ...(pkg.intent ? { intent: pkg.intent } : {}),
          files: extractPatchFiles(pkg.app, pkg.patch) ?? [],
        },
      });
      return { entry, package: pkg };
    },
    async withdraw(key) {
      await send({ method: "DELETE", path: `/withdraw/${checkedKey(key)}` });
    },
  };
}

interface StoredEntry {
  readonly key: string;
  readonly id: string;
  readonly revision: number;
  readonly supersedesKey?: string;
  readonly author: TeamAuthor;
  readonly visibleAt: string;
  readonly listing: TeamListing;
  readonly package: SourceModPackage;
  readonly withdrawnAt?: string;
}

const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "mod";

const directoryQueues = new Map<string, Promise<unknown>>();

function serializeDirectory<T>(root: string, work: () => Promise<T>): Promise<T> {
  const key = NodePath.resolve(root);
  const previous = directoryQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  directoryQueues.set(key, tail);
  void tail.finally(() => {
    if (directoryQueues.get(key) === tail) directoryQueues.delete(key);
  });
  return next;
}

/**
 * Preview service: listings live as JSON files in a shared folder, and `identity` is the
 * profile's stand-in for a verified employee. Not an auth boundary. It exists so two profiles
 * can prove submit, discover, install and remove end to end without the live employee service.
 */
export function createDirectoryTeamService(options: {
  readonly root: string;
  readonly identity: TeamAuthor;
  readonly now?: () => Date;
}): TeamModService {
  // oxlint-disable-next-line effecttsgo/global-date -- the Preview directory stand-in stamps listings with wall-clock time.
  const now = options.now ?? (() => new Date());
  const fileFor = (key: string) => NodePath.join(options.root, `${checkedKey(key)}.json`);
  const read = async (key: string): Promise<StoredEntry> => {
    try {
      return JSON.parse(await NodeFS.promises.readFile(fileFor(key), "utf8")) as StoredEntry;
    } catch (error) {
      if (error instanceof TeamModError) throw error;
      throw new TeamModError("not-found");
    }
  };
  const readActive = async (): Promise<StoredEntry[]> => {
    const names = await NodeFS.promises.readdir(options.root).catch(() => [] as string[]);
    const all: StoredEntry[] = [];
    for (const name of names) {
      if (!name.endsWith(".json") || !keyPattern.test(name.slice(0, -5))) continue;
      try {
        const stored = await read(name.slice(0, -5));
        if (!stored.withdrawnAt) all.push(stored);
      } catch {
        // A half-written or hand-edited file is skipped, never shown.
      }
    }
    return all;
  };
  const toEntry = (stored: StoredEntry): TeamEntry => ({
    key: stored.key,
    id: stored.id,
    app: stored.package.app,
    base: stored.package.base,
    ...(stored.package.appVersion ? { appVersion: stored.package.appVersion } : {}),
    revision: stored.revision,
    ...(stored.supersedesKey ? { supersedesKey: stored.supersedesKey } : {}),
    visibleAt: stored.visibleAt,
    updatedAt: stored.visibleAt,
    author: stored.author,
    isAuthor: stored.author.email === options.identity.email,
    listing: stored.listing,
    packageSummary: {
      name: stored.package.name,
      ...(stored.package.intent ? { intent: stored.package.intent } : {}),
      files: extractPatchFiles(stored.package.app, stored.package.patch) ?? [],
    },
  });
  return {
    submit(input) {
      return serializeDirectory(options.root, async () => {
        const checked = checkTeamSubmission(input);
        const id = checked.package.id ?? slug(checked.package.name);
        const active = await readActive();
        const same = active.filter(
          (item) =>
            item.package.app === checked.package.app &&
            item.package.base === checked.package.base &&
            item.id === id,
        );
        if (same.some((item) => item.author.email !== options.identity.email)) {
          throw new TeamModError("not-author");
        }
        const latest = same.toSorted((a, b) => b.revision - a.revision)[0];
        const visibleAt = now().toISOString();
        const stored: StoredEntry = {
          key: checked.key,
          id,
          revision: (latest?.revision ?? 0) + 1,
          ...(latest ? { supersedesKey: latest.key } : {}),
          author: options.identity,
          visibleAt,
          listing: checked.listing,
          // The shared package never carries a local path or the sender's own marks.
          package: { ...checked.package, author: options.identity.name },
        };
        await NodeFS.promises.mkdir(options.root, { recursive: true });
        try {
          await NodeFS.promises.writeFile(fileFor(checked.key), JSON.stringify(stored), {
            flag: "wx",
          });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            throw new TeamModError("duplicate-key");
          }
          throw error;
        }
        return {
          key: stored.key,
          id,
          revision: stored.revision,
          ...(stored.supersedesKey ? { supersedesKey: stored.supersedesKey } : {}),
          visibleAt,
          warnings: [],
        };
      });
    },
    async list(query) {
      const active = (await readActive()).filter(
        (item) => item.package.app === query.app && item.package.base === query.base,
      );
      // Only the newest revision of each mod is current.
      const superseded = new Set(active.map((item) => item.supersedesKey).filter(Boolean));
      return active
        .filter((item) => !superseded.has(item.key))
        .toSorted((a, b) => b.visibleAt.localeCompare(a.visibleAt))
        .map(toEntry);
    },
    async get(key) {
      const stored = await read(key);
      if (stored.withdrawnAt) throw new TeamModError("not-found");
      // Re-derive the key so an edited stored patch can never install under a trusted key.
      if (sourceModKey(stored.package) !== key) throw new TeamModError("invalid", ["key mismatch"]);
      if ((await readActive()).some((item) => item.supersedesKey === key)) {
        throw new TeamModError("not-found");
      }
      return { entry: toEntry(stored), package: stored.package };
    },
    withdraw(key) {
      return serializeDirectory(options.root, async () => {
        const stored = await read(key);
        if (stored.withdrawnAt) throw new TeamModError("not-found");
        if (stored.author.email !== options.identity.email) throw new TeamModError("not-author");
        // Withdrawing a mod withdraws every earlier revision too, so an update the author replaced
        // can never resurface once the newest one is gone.
        const withdrawnAt = now().toISOString();
        const lineage = (await readActive()).filter(
          (item) =>
            item.package.app === stored.package.app &&
            item.package.base === stored.package.base &&
            item.id === stored.id &&
            item.author.email === stored.author.email,
        );
        // A stale Withdraw button must not remove the newer revision in this lineage.
        if (lineage.some((item) => item.supersedesKey === key)) throw new TeamModError("not-found");
        for (const item of lineage) {
          await NodeFS.promises.writeFile(
            fileFor(item.key),
            JSON.stringify({ ...item, withdrawnAt }),
          );
        }
      });
    },
  };
}

// Preview only: a shared directory stands in for the Labs service so two local profiles can prove
// the flow without touching any live team data. Off unless both variables are set.
export function createPreviewTeamService(
  env: Readonly<Record<string, string | undefined>>,
): TeamModService | undefined {
  const root = env.AGENT_NATIVE_TEAM_MODS_DIR;
  const [email, name] = (env.AGENT_NATIVE_TEAM_MODS_AS ?? "").split("|");
  if (!root || !email) return undefined;
  return createDirectoryTeamService({ root, identity: { email, name: name || email } });
}

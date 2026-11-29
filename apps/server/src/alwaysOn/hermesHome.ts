// @effect-diagnostics nodeBuiltinImport:off - sha256 of a file's text is the revision a client sends back on edit.
/**
 * Reads and edits the Agent's memory and skills where Hermes keeps them. Hermes owns these files;
 * there is no copy in the app, so what the person sees is what the next Hermes session loads.
 */
import * as NodeCrypto from "node:crypto";

import {
  AlwaysOnError,
  type AlwaysOnErrorCode,
  type AlwaysOnMemoryDocument,
  type AlwaysOnMemoryEditInput,
  type AlwaysOnMemoryReadResult,
  type AlwaysOnMemoryTarget,
  type AlwaysOnSkillDeleteInput,
  type AlwaysOnSkillDeleteResult,
  type AlwaysOnSkillDocument,
  type AlwaysOnSkillEditInput,
  type AlwaysOnSkillId,
  type AlwaysOnSkillListResult,
  type AlwaysOnSkillReadInput,
  type AlwaysOnSkillSource,
  type AlwaysOnSkillSummary,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const MEMORY_FILES: Record<AlwaysOnMemoryTarget, string> = {
  memory: "MEMORY.md",
  user: "USER.md",
};
const MEMORY_LIMIT_DEFAULTS: Record<AlwaysOnMemoryTarget, number> = { memory: 2_200, user: 1_375 };
const MEMORY_LIMIT_KEYS: Record<AlwaysOnMemoryTarget, string> = {
  memory: "memory_char_limit",
  user: "user_char_limit",
};
const SKILL_FILE = "SKILL.md";
const SKILL_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SKILL_SEARCH_DEPTH = 3;

const failure = (message: string, code: AlwaysOnErrorCode, cause?: unknown) =>
  new AlwaysOnError({ message, code, ...(cause === undefined ? {} : { cause }) });

const revisionOf = (text: string) =>
  NodeCrypto.createHash("sha256").update(text).digest("hex").slice(0, 16);

const isNotFound = (error: { readonly reason?: { readonly _tag?: string } }) =>
  error.reason?._tag === "NotFound";

/** The `name:` and `description:` lines of a SKILL.md front matter block. */
function parseFrontMatter(text: string): { name: string | null; description: string | null } {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return { name: null, description: null };
  const end = lines.indexOf("---", 1);
  const read = (key: string) => {
    const line = lines
      .slice(1, end < 0 ? undefined : end)
      .find((entry) => entry.startsWith(`${key}:`));
    const value = line
      ?.slice(key.length + 1)
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2");
    return value === undefined || value === "" ? null : value;
  };
  return { name: read("name"), description: read("description") };
}

/** Whole names listed one per line before a colon: `.bundled_manifest` lines, or hub lock keys. */
const manifestNames = (text: string) =>
  new Set(
    text
      .split("\n")
      .map((line) => line.split(":")[0]?.trim() ?? "")
      .filter((name) => name !== ""),
  );

export const makeHermesHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const userHome = yield* HostProcess.HomeDirectory;

  const hermesHome = environment.HERMES_HOME?.trim() || path.join(userHome, ".hermes");
  const skillsDirectory = path.join(hermesHome, "skills");
  const memoriesDirectory = path.join(hermesHome, "memories");

  const unreadable = (what: string, cause: unknown) =>
    failure(`Hermes ${what} could not be read.`, "unavailable", cause);

  /** A missing file is empty: Hermes has not written it yet. Any other failure is not empty. */
  const readOptional = (file: string, what: string) =>
    fs.readFileString(file).pipe(
      Effect.map((text): string | null => text),
      Effect.catch((error) =>
        isNotFound(error) ? Effect.succeed(null) : Effect.fail(unreadable(what, error)),
      ),
    );

  const writeAtomic = Effect.fn("hermesHome.writeAtomic")(function* (
    file: string,
    text: string,
    what: string,
  ) {
    return yield* Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      const staged = `${file}.${process.pid}.${DateTime.toEpochMillis(yield* DateTime.now)}.tmp`;
      yield* fs.writeFileString(staged, text);
      yield* fs
        .rename(staged, file)
        .pipe(Effect.tapError(() => fs.remove(staged).pipe(Effect.ignore)));
    }).pipe(
      Effect.mapError((cause) =>
        failure(`Hermes ${what} could not be saved.`, "unavailable", cause),
      ),
    );
  });

  const memoryLimit = Effect.fn("hermesHome.memoryLimit")(function* (target: AlwaysOnMemoryTarget) {
    const config = yield* fs
      .readFileString(path.join(hermesHome, "config.yaml"))
      .pipe(Effect.orElseSucceed(() => ""));
    const match = new RegExp(`^\\s*${MEMORY_LIMIT_KEYS[target]}:\\s*(\\d+)\\s*$`, "m").exec(config);
    const configured = match === null ? NaN : Number(match[1]);
    return Number.isSafeInteger(configured) && configured > 0
      ? configured
      : MEMORY_LIMIT_DEFAULTS[target];
  });

  const memoryDocument = Effect.fn("hermesHome.memoryDocument")(function* (
    target: AlwaysOnMemoryTarget,
  ) {
    const text =
      (yield* readOptional(
        path.join(memoriesDirectory, MEMORY_FILES[target]),
        MEMORY_FILES[target],
      )) ?? "";
    return {
      target,
      text,
      revision: revisionOf(text),
      charLimit: yield* memoryLimit(target),
    } satisfies AlwaysOnMemoryDocument;
  });

  const homeExists = fs
    .exists(hermesHome)
    .pipe(Effect.mapError((cause) => unreadable("home", cause)));

  const memoryRead: Effect.Effect<AlwaysOnMemoryReadResult, AlwaysOnError> = Effect.gen(
    function* () {
      if (!(yield* homeExists)) return { state: "unavailable", reason: "notHermes" } as const;
      const documents = yield* Effect.all([memoryDocument("memory"), memoryDocument("user")]);
      return { state: "available", documents } as const;
    },
  ).pipe(
    Effect.catchTags({
      AlwaysOnError: (error) =>
        Effect.succeed({
          state: "unavailable",
          reason: "unreadable",
          detail: error.message,
        } as const satisfies AlwaysOnMemoryReadResult),
    }),
  );

  const memoryEdit = Effect.fn("hermesHome.memoryEdit")(function* (input: AlwaysOnMemoryEditInput) {
    const current = yield* memoryDocument(input.target);
    if (current.revision !== input.revision) {
      return yield* failure(
        `${MEMORY_FILES[input.target]} changed since you opened it. Reopen it and edit again.`,
        "conflict",
      );
    }
    if (input.text.length > current.charLimit) {
      return yield* failure(
        `${MEMORY_FILES[input.target]} holds at most ${current.charLimit} characters.`,
        "refused",
      );
    }
    yield* writeAtomic(
      path.join(memoriesDirectory, MEMORY_FILES[input.target]),
      input.text,
      MEMORY_FILES[input.target],
    );
    return { ...current, text: input.text, revision: revisionOf(input.text) };
  });

  const skillDirectory = (id: AlwaysOnSkillId) => {
    const segments = id.split("/");
    if (
      segments.length > SKILL_SEARCH_DEPTH ||
      !segments.every((segment) => SKILL_SEGMENT.test(segment))
    ) {
      return null;
    }
    return path.join(skillsDirectory, ...segments);
  };

  const skillSources = Effect.gen(function* () {
    const bundled = yield* readOptional(
      path.join(skillsDirectory, ".bundled_manifest"),
      "skill manifest",
    );
    const hub = yield* readOptional(path.join(skillsDirectory, ".hub", "lock.json"), "skill lock");
    const hubNames = new Set<string>();
    if (hub !== null) {
      // The lock file keys installed hub skills by name; a malformed lock hides provenance, not skills.
      for (const match of hub.matchAll(/"([A-Za-z0-9][A-Za-z0-9._-]*)"\s*:\s*\{/g)) {
        if (match[1] !== undefined) hubNames.add(match[1]);
      }
    }
    return { bundled: manifestNames(bundled ?? ""), hub: hubNames };
  });

  /** Skill directories hold a SKILL.md; others are categories, searched a few levels down. */
  const findSkillIds = Effect.fn("hermesHome.findSkillIds")(function* (
    directory: string,
    prefix: ReadonlyArray<string>,
  ): Effect.fn.Return<ReadonlyArray<string>, AlwaysOnError> {
    return yield* Effect.gen(function* () {
      const entries = yield* fs
        .readDirectory(directory)
        .pipe(Effect.mapError((cause) => unreadable("skills", cause)));
      const found: string[] = [];
      for (const entry of entries.toSorted()) {
        if (entry.startsWith(".") || !SKILL_SEGMENT.test(entry)) continue;
        const entryPath = path.join(directory, entry);
        const info = yield* fs.stat(entryPath).pipe(Effect.orElseSucceed(() => null));
        if (info?.type !== "Directory") continue;
        const segments = [...prefix, entry];
        if (
          yield* fs.exists(path.join(entryPath, SKILL_FILE)).pipe(Effect.orElseSucceed(() => false))
        ) {
          found.push(segments.join("/"));
        } else if (segments.length < SKILL_SEARCH_DEPTH) {
          found.push(...(yield* findSkillIds(entryPath, segments)));
        }
      }
      return found;
    });
  });

  const skillList: Effect.Effect<AlwaysOnSkillListResult, AlwaysOnError> = Effect.gen(function* () {
    if (
      !(yield* fs
        .exists(skillsDirectory)
        .pipe(Effect.mapError((cause) => unreadable("skills", cause))))
    ) {
      return (yield* homeExists)
        ? ({ state: "available", skills: [] } as const)
        : ({ state: "unavailable", reason: "notHermes" } as const);
    }
    const sources = yield* skillSources;
    const ids = yield* findSkillIds(skillsDirectory, []);
    const skills = yield* Effect.forEach(
      ids,
      (id) =>
        Effect.gen(function* () {
          const text = yield* fs
            .readFileString(path.join(skillsDirectory, ...id.split("/"), SKILL_FILE))
            .pipe(Effect.mapError((cause) => unreadable(`skill ${id}`, cause)));
          const meta = parseFrontMatter(text);
          const basename = id.split("/").at(-1) ?? id;
          const name = meta.name ?? basename;
          const source: AlwaysOnSkillSource = sources.bundled.has(basename)
            ? "bundled"
            : sources.hub.has(basename)
              ? "imported"
              : "learned";
          return {
            id: id as AlwaysOnSkillId,
            name,
            description: meta.description,
            source,
          } satisfies AlwaysOnSkillSummary;
        }),
      { concurrency: 8 },
    );
    return { state: "available", skills } as const;
  }).pipe(
    Effect.catchTags({
      AlwaysOnError: (error) =>
        Effect.succeed({
          state: "unavailable",
          reason: "unreadable",
          detail: error.message,
        } as const satisfies AlwaysOnSkillListResult),
    }),
  );

  /** Resolves a skill id to its SKILL.md and whether Hermes ships it. */
  const locateSkill = Effect.fn("hermesHome.locateSkill")(function* (id: AlwaysOnSkillId) {
    const directory = skillDirectory(id);
    if (directory === null) return yield* failure(`"${id}" is not a skill.`, "notFound");
    const file = path.join(directory, SKILL_FILE);
    const text = yield* fs
      .readFileString(file)
      .pipe(
        Effect.catch((error) =>
          isNotFound(error)
            ? Effect.fail(failure(`Skill "${id}" no longer exists.`, "notFound"))
            : Effect.fail(unreadable(`skill ${id}`, error)),
        ),
      );
    const basename = id.split("/").at(-1) ?? id;
    const sources = yield* skillSources;
    return { directory, file, text, bundled: sources.bundled.has(basename) };
  });

  const skillRead = Effect.fn("hermesHome.skillRead")(function* (input: AlwaysOnSkillReadInput) {
    const skill = yield* locateSkill(input.id);
    return {
      id: input.id,
      text: skill.text,
      revision: revisionOf(skill.text),
    } satisfies AlwaysOnSkillDocument;
  });

  const skillEdit = Effect.fn("hermesHome.skillEdit")(function* (input: AlwaysOnSkillEditInput) {
    const skill = yield* locateSkill(input.id);
    if (skill.bundled) {
      return yield* failure("Bundled skills ship with Hermes and can't be edited.", "refused");
    }
    if (revisionOf(skill.text) !== input.revision) {
      return yield* failure(
        `Skill "${input.id}" changed since you opened it. Reopen it and edit again.`,
        "conflict",
      );
    }
    if (input.text.trim() === "") {
      return yield* failure("A skill can't be empty. Delete it instead.", "refused");
    }
    yield* writeAtomic(skill.file, input.text, `skill ${input.id}`);
    return {
      id: input.id,
      text: input.text,
      revision: revisionOf(input.text),
    } satisfies AlwaysOnSkillDocument;
  });

  /** Moves the skill to `.archive/`, where Hermes puts skills it retires, so a mistake is recoverable. */
  const skillDelete = Effect.fn("hermesHome.skillDelete")(function* (
    input: AlwaysOnSkillDeleteInput,
  ) {
    const skill = yield* locateSkill(input.id);
    if (skill.bundled) {
      return yield* failure("Bundled skills ship with Hermes and can't be deleted.", "refused");
    }
    const archive = path.join(skillsDirectory, ".archive");
    const basename = input.id.split("/").at(-1) ?? input.id;
    yield* Effect.gen(function* () {
      yield* fs.makeDirectory(archive, { recursive: true });
      const taken = yield* fs.exists(path.join(archive, basename));
      const stamp = DateTime.formatIso(yield* DateTime.now)
        .replace(/\D/g, "")
        .slice(0, 14);
      yield* fs.rename(
        skill.directory,
        path.join(archive, taken ? `${basename}-${stamp}` : basename),
      );
    }).pipe(
      Effect.mapError((cause) =>
        failure(`Skill "${input.id}" could not be deleted.`, "unavailable", cause),
      ),
    );
    return { id: input.id } satisfies AlwaysOnSkillDeleteResult;
  });

  return {
    hermesHome,
    homeExists,
    memoryRead,
    memoryEdit,
    skillList,
    skillRead,
    skillEdit,
    skillDelete,
  };
});

export type HermesHome = Effect.Success<typeof makeHermesHome>;

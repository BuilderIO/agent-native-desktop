// oxlint-disable effecttsgo/node-builtin-import -- entry ids are a hash of the page address.

import * as NodeCrypto from "node:crypto";

import {
  BROWSER_MEMORY_LIST_LIMIT,
  BrowserMemoryEntryId,
  BrowserMemoryError,
  type BrowserMemoryChangeResult,
  type BrowserMemoryEntry,
  type BrowserMemoryListInput,
  type BrowserMemoryListResult,
  type BrowserMemoryRecordInput,
  type BrowserMemoryRecordResult,
} from "@t3tools/contracts/browserMemory";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { browserMemoryEntryOf } from "@t3tools/shared/browserMemory";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import * as ServerSettings from "../serverSettings.ts";

/** Oldest pages go first, so the table cannot grow without bound. */
const BROWSER_MEMORY_MAX_ENTRIES = 5_000;

interface MemoryRow {
  readonly entry_id: string;
  readonly url: string;
  readonly site: string;
  readonly title: string;
  readonly first_visited_at: string;
  readonly last_visited_at: string;
  readonly visit_count: number;
}

const toEntry = (row: MemoryRow): BrowserMemoryEntry => ({
  id: BrowserMemoryEntryId.make(row.entry_id),
  url: row.url,
  site: row.site,
  title: row.title,
  firstVisitedAt: row.first_visited_at as BrowserMemoryEntry["firstVisitedAt"],
  lastVisitedAt: row.last_visited_at as BrowserMemoryEntry["lastVisitedAt"],
  visitCount: row.visit_count,
});

const entryIdOf = (url: string) =>
  BrowserMemoryEntryId.make(
    `bm_${NodeCrypto.createHash("sha256").update(url).digest("hex").slice(0, 24)}`,
  );

const escapeLike = (term: string) => term.replace(/[\\%_]/gu, (char) => `\\${char}`);

const isBrowserMemoryError = Schema.is(BrowserMemoryError);

const fail = (reason: string, cause?: unknown) =>
  new BrowserMemoryError({ reason: cause === undefined ? reason : `${reason} ${String(cause)}` });

export class BrowserMemory extends Context.Service<
  BrowserMemory,
  {
    /** Keeps a visit when memory is on and the page is a public website. Never throws a visit away silently: `stored` says whether it was kept. */
    readonly record: (
      input: BrowserMemoryRecordInput,
    ) => Effect.Effect<BrowserMemoryRecordResult, BrowserMemoryError>;
    /** The kept pages, newest visit first, narrowed to those matching every word of `query`. */
    readonly list: (
      input: BrowserMemoryListInput,
    ) => Effect.Effect<BrowserMemoryListResult, BrowserMemoryError>;
    readonly remove: (
      id: BrowserMemoryEntryId,
    ) => Effect.Effect<BrowserMemoryChangeResult, BrowserMemoryError>;
    readonly clear: Effect.Effect<BrowserMemoryChangeResult, BrowserMemoryError>;
  }
>()("t3/preview/BrowserMemory") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;

  const enabled = settings.getSettings.pipe(
    Effect.map((current) => current.aiBrowserMemoryEnabled),
    Effect.mapError((cause) => fail("Browsing memory's setting could not be read.", cause.message)),
  );

  const record: BrowserMemory["Service"]["record"] = Effect.fn("BrowserMemory.record")(
    function* (input) {
      if (!(yield* enabled)) return { stored: false };
      const entry = browserMemoryEntryOf(input.url, input.title);
      if (entry === null) return { stored: false };
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO browser_memory (
              entry_id, url, site, title, first_visited_at, last_visited_at, visit_count
            ) VALUES (
              ${entryIdOf(entry.url)}, ${entry.url}, ${entry.site}, ${entry.title}, ${now}, ${now}, 1
            )
            ON CONFLICT (url) DO UPDATE SET
              -- A page titles itself after it commits, so an empty title keeps the one already kept.
              title = CASE WHEN excluded.title = '' THEN browser_memory.title ELSE excluded.title END,
              last_visited_at = excluded.last_visited_at,
              visit_count = browser_memory.visit_count + 1
          `;
          yield* sql`
            DELETE FROM browser_memory WHERE entry_id IN (
              SELECT entry_id FROM browser_memory
              ORDER BY last_visited_at DESC, entry_id ASC
              LIMIT -1 OFFSET ${BROWSER_MEMORY_MAX_ENTRIES}
            )
          `;
        }),
      );
      return { stored: true };
    },
    Effect.mapError((cause) =>
      isBrowserMemoryError(cause) ? cause : fail("A visit could not be kept.", cause),
    ),
  );

  const list: BrowserMemory["Service"]["list"] = Effect.fn("BrowserMemory.list")(
    function* (input) {
      const on = yield* enabled;
      const terms = (input.query ?? "")
        .toLowerCase()
        .split(/\s+/u)
        .filter((term) => term !== "")
        .slice(0, 8);
      const limit = input.limit ?? BROWSER_MEMORY_LIST_LIMIT;
      const matches = terms.map((term) => {
        const pattern = `%${escapeLike(term)}%`;
        return sql`(lower(title) LIKE ${pattern} ESCAPE '\\' OR lower(url) LIKE ${pattern} ESCAPE '\\')`;
      });
      const where = matches.length === 0 ? sql`1 = 1` : sql.and(matches);
      const rows = yield* sql<MemoryRow>`
        SELECT entry_id, url, site, title, first_visited_at, last_visited_at, visit_count
        FROM browser_memory
        WHERE ${where}
        ORDER BY last_visited_at DESC, entry_id ASC
        LIMIT ${limit}
      `.pipe(NodeSqliteClient.readOnly);
      const [count] = yield* sql<{ readonly total: number }>`
        SELECT count(*) AS total FROM browser_memory
      `.pipe(NodeSqliteClient.readOnly);
      return { enabled: on, entries: rows.map(toEntry), total: count?.total ?? 0 };
    },
    Effect.mapError((cause) =>
      isBrowserMemoryError(cause) ? cause : fail("Browsing memory could not be read.", cause),
    ),
  );

  const remove: BrowserMemory["Service"]["remove"] = Effect.fn("BrowserMemory.remove")(
    function* (id) {
      const rows = yield* sql<{ readonly entry_id: string }>`
        DELETE FROM browser_memory WHERE entry_id = ${id} RETURNING entry_id
      `;
      return { removed: rows.length };
    },
    Effect.mapError((cause) => fail("The page could not be forgotten.", cause)),
  );

  const clear: BrowserMemory["Service"]["clear"] = Effect.gen(function* () {
    const rows = yield* sql<{ readonly entry_id: string }>`
      DELETE FROM browser_memory RETURNING entry_id
    `;
    return { removed: rows.length };
  }).pipe(
    Effect.withSpan("BrowserMemory.clear"),
    Effect.mapError((cause) => fail("Browsing memory could not be cleared.", cause)),
  );

  return BrowserMemory.of({ record, list, remove, clear });
});

export const layer = Layer.effect(BrowserMemory, make);

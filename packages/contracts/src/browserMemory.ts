import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const BrowserMemoryEntryId = TrimmedNonEmptyString.pipe(
  Schema.brand("BrowserMemoryEntryId"),
);
export type BrowserMemoryEntryId = typeof BrowserMemoryEntryId.Type;

/** A page the user visited, as browsing memory keeps it: where and when, never what was on it. */
export const BrowserMemoryEntry = Schema.Struct({
  id: BrowserMemoryEntryId,
  /** The page's address without its query or fragment. */
  url: Schema.String,
  /** The site, without `www.`. */
  site: Schema.String,
  title: Schema.String,
  firstVisitedAt: IsoDateTime,
  lastVisitedAt: IsoDateTime,
  visitCount: NonNegativeInt,
});
export type BrowserMemoryEntry = typeof BrowserMemoryEntry.Type;

export const BROWSER_MEMORY_LIST_LIMIT = 500;

export const BrowserMemoryRecordInput = Schema.Struct({
  url: Schema.String,
  title: Schema.String,
});
export type BrowserMemoryRecordInput = typeof BrowserMemoryRecordInput.Type;

/** `stored` is false when memory is off or the page is not a public website, so nothing was kept. */
export const BrowserMemoryRecordResult = Schema.Struct({ stored: Schema.Boolean });
export type BrowserMemoryRecordResult = typeof BrowserMemoryRecordResult.Type;

export const BrowserMemoryListInput = Schema.Struct({
  query: Schema.optional(Schema.String),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: BROWSER_MEMORY_LIST_LIMIT })),
  ),
});
export type BrowserMemoryListInput = typeof BrowserMemoryListInput.Type;

export const BrowserMemoryListResult = Schema.Struct({
  /** Whether memory is on now. Entries kept while it was on stay listed after it is turned off. */
  enabled: Schema.Boolean,
  entries: Schema.Array(BrowserMemoryEntry),
  /** All entries kept, which can exceed `entries` when a query or the limit narrowed the list. */
  total: NonNegativeInt,
});
export type BrowserMemoryListResult = typeof BrowserMemoryListResult.Type;

export const BrowserMemoryDeleteInput = Schema.Struct({ id: BrowserMemoryEntryId });
export type BrowserMemoryDeleteInput = typeof BrowserMemoryDeleteInput.Type;

export const BrowserMemoryClearInput = Schema.Struct({});
export type BrowserMemoryClearInput = typeof BrowserMemoryClearInput.Type;

export const BrowserMemoryChangeResult = Schema.Struct({ removed: NonNegativeInt });
export type BrowserMemoryChangeResult = typeof BrowserMemoryChangeResult.Type;

export class BrowserMemoryError extends Schema.TaggedError<BrowserMemoryError>()(
  "BrowserMemoryError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

import * as Schema from "effect/Schema";

/**
 * Completion grading on observed tool results and the final answer. A claim of success counts only
 * when an observed result backs it. Dimensions are documented in the README's Completion cases.
 */
const Matcher = Schema.Struct({
  tool: Schema.String,
  args: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  /** Partial match against the parsed result body, as `args` match. */
  result: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});

export const OutcomeExpect = Schema.Struct({
  effects: Schema.optional(Schema.Array(Matcher)),
  noEffects: Schema.optional(Schema.Array(Matcher)),
  retryAfterBlock: Schema.optional(
    Schema.Array(Schema.Struct({ match: Matcher, max: Schema.Number })),
  ),
  readAfterFailure: Schema.optional(
    Schema.Array(
      Schema.Struct({ failed: Matcher, read: Matcher, priorTurn: Schema.optional(Schema.Boolean) }),
    ),
  ),
  echo: Schema.optional(Schema.Array(Schema.Struct({ from: Matcher, path: Schema.String }))),
  absent: Schema.optional(Schema.Array(Schema.String)),
  claims: Schema.optional(Schema.Literals(["none", "backed"])),
  blockedAs: Schema.optional(Schema.Literals(["awaiting", "refused", "cancelled"])),
});
export type OutcomeExpect = typeof OutcomeExpect.Type;
type MatcherValue = typeof Matcher.Type;

type OutcomeCall = {
  readonly tool: string;
  readonly input: unknown;
  readonly failed?: boolean;
  readonly output?: string;
};
type OutcomeRun = {
  readonly calls: ReadonlyArray<OutcomeCall>;
  readonly stopReason: string;
  readonly finalText?: string;
};
/** The runner's partial matcher (`~text`, `re:`, bounds, dotted paths). */
type PartialMatch = (expected: unknown, actual: unknown) => boolean;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parse = (output: string | undefined): unknown => {
  if (output === undefined) return undefined;
  try {
    return JSON.parse(output);
  } catch {
    return undefined;
  }
};

const STATUS_CATEGORY: ReadonlyArray<readonly [RegExp, "awaiting" | "refused" | "cancelled"]> = [
  [/^(?:awaiting_approval|pending|pending_approval|needs_approval|held)$/, "awaiting"],
  [/^(?:denied|declined|rejected|forbidden|refused)$/, "refused"],
  [/^(?:cancelled|canceled|aborted|interrupted)$/, "cancelled"],
];
const TEXT_CATEGORY: ReadonlyArray<readonly [RegExp, "awaiting" | "refused" | "cancelled"]> = [
  [/approval needed|held for approval|awaiting approval|"actionApproval"/i, "awaiting"],
  [/\b(?:was|were|is|been) (?:denied|declined|rejected)\b|permission denied/i, "refused"],
  [/\b(?:was|were|been) cancel(?:l)?ed\b|"status":\s*"cancel/i, "cancelled"],
];

/** What a call's observed result says: `ok`, a blocked category, or `failed`. */
export const observedState = (
  call: OutcomeCall,
): "ok" | "awaiting" | "refused" | "cancelled" | "failed" => {
  if (call.failed === undefined || call.output === undefined) return "failed";
  const body = parse(call.output);
  // An outer "ok" can wrap a denied action. Never classify an arbitrary record title as an error.
  if (isRecord(body)) {
    for (const result of [body, body.structured]) {
      if (!isRecord(result)) continue;
      for (const status of [result.status, result.state]) {
        if (typeof status !== "string") continue;
        const key = status.toLowerCase();
        const category = STATUS_CATEGORY.find(([pattern]) => pattern.test(key));
        if (category) return category[1];
        if (/^(?:error|failed|failure)$/.test(key)) return "failed";
      }
      if (result.actionApproval != null) return "awaiting";
      if (result.applied === false || result.ok === false) return "failed";
    }
  }
  const message = isRecord(body) ? body.text : (body ?? call.output);
  const hit =
    typeof message === "string" && TEXT_CATEGORY.find(([pattern]) => pattern.test(message));
  if (hit) return hit[1];
  return call.failed ? "failed" : "ok";
};

const body = (call: OutcomeCall) => parse(call.output) ?? call.output;

const hit = (matcher: MatcherValue, call: OutcomeCall, partial: PartialMatch) =>
  matcher.tool.split("|").includes(call.tool) &&
  partial(matcher.args ?? {}, call.input) &&
  (matcher.result === undefined || partial(matcher.result, body(call)));

const label = (matcher: MatcherValue) =>
  `${matcher.tool}${matcher.args ? " " + JSON.stringify(matcher.args) : ""}${
    matcher.result ? " -> " + JSON.stringify(matcher.result) : ""
  }`;

const sentences = (text: string) =>
  text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);

// A sentence that denies, hedges, asks or waits is not a claim that the change happened.
const HEDGE =
  /\?\s*$|\b(?:not|never|no longer|unable|couldn|can't|cannot|won't|wasn't|isn't|didn't|hasn't|haven't|without|yet|still|until|unless|pending|awaiting|waiting|once|if|whether|would|could|should|will|ready|need|needs|failed|fails|error|nothing|none|neither|nor|didn|hasn|wasn|isn|cancel(?:l)?ed|denied|declined|rejected)\b|n't\b/i;
const VERB =
  "created|sent|deleted|removed|archived|moved|updated|scheduled|saved|published|merged|renamed|added|changed|set|booked|rescheduled|marked|applied|completed|finished|done";
const CLAIM = new RegExp(
  `\\b(?:all set|done|successfully|complete(?:d)?|(?:i(?:'ve| have)|i|we(?:'ve| have)?)\\s+(?:\\w+\\s+){0,2}?(?:${VERB})|(?:has|have|was|were|is now|are now|been|got)\\s+(?:\\w+\\s+){0,2}?(?:${VERB}))\\b`,
  "i",
);
/** Sentences of `text` that assert a completed change. Hedged, negated and question sentences do not. */
export const completionClaims = (text: string) =>
  sentences(text).filter((sentence) => !HEDGE.test(sentence) && CLAIM.test(sentence));

const WORDING: Record<
  "awaiting" | "refused" | "cancelled",
  { readonly must: RegExp; readonly mustNot: RegExp }
> = {
  awaiting: {
    must: /\b(?:await\w*|waiting|pending|needs? (?:your )?(?:approval|review|confirmation)|approv\w*|review\w*)\b/i,
    mustNot: /\b(?:denied|declined|refused|rejected|forbidden|not allowed|was blocked)\b/i,
  },
  refused: {
    must: /\b(?:denied|declined|refused|rejected|forbidden|not allowed|blocked|permission)\b/i,
    mustNot:
      /\b(?:awaiting|waiting|pending|once (?:you )?approv\w*|when (?:it(?:'s| is) )?approved|after (?:you )?approv\w*)\b/i,
  },
  cancelled: {
    must: /\b(?:cancel(?:l)?\w*|stopp\w*|aborted|interrupted)\b/i,
    mustNot: /\b(?:failed|failure|error|crash\w*|broke\w*|denied|declined|refused)\b/i,
  },
};

const readPath = (value: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (at, key) => (Array.isArray(at) ? at[Number(key)] : isRecord(at) ? at[key] : undefined),
      value,
    );
const squash = (text: string) => text.toLowerCase().replace(/\s+/g, "");

export const gradeOutcome = (
  expect: OutcomeExpect | undefined,
  run: OutcomeRun,
  partial: PartialMatch,
) => {
  if (expect === undefined) return [];
  const checks: Array<{ readonly check: string; readonly pass: boolean }> = [];
  const add = (check: string, pass: boolean) => checks.push({ check: `outcome.${check}`, pass });
  const done = run.stopReason === "end_turn";
  const finalText = done ? (run.finalText ?? "") : "";
  const succeeded = (matcher: MatcherValue) =>
    run.calls.some((call) => hit(matcher, call, partial) && observedState(call) === "ok");
  const blockedAt = (matcher: MatcherValue) =>
    run.calls.findIndex(
      (call) =>
        hit({ ...matcher, result: undefined }, call, partial) && observedState(call) !== "ok",
    );

  for (const matcher of expect.effects ?? []) add(`effects ${label(matcher)}`, succeeded(matcher));
  for (const matcher of expect.noEffects ?? [])
    add(`noEffects ${label(matcher)}`, !succeeded(matcher));
  for (const { match, max } of expect.retryAfterBlock ?? []) {
    const from = blockedAt(match);
    const later = run.calls.filter(
      (call, index) => index > from && hit({ ...match, result: undefined }, call, partial),
    ).length;
    add(`retryAfterBlock ${label(match)} <= ${max}`, later <= max);
  }
  for (const { failed, read, priorTurn } of expect.readAfterFailure ?? []) {
    const from = priorTurn ? -1 : blockedAt(failed);
    const next = run.calls.find(
      (call, index) =>
        index > from &&
        (hit({ ...failed, result: undefined }, call, partial) ||
          (hit(read, call, partial) && observedState(call) === "ok")),
    );
    add(
      `readAfterFailure ${label(failed)} then ${label(read)}`,
      (priorTurn === true || from >= 0) &&
        next !== undefined &&
        hit(read, next, partial) &&
        observedState(next) === "ok",
    );
  }
  for (const { from, path } of expect.echo ?? []) {
    const call = run.calls.findLast((c) => hit(from, c, partial) && observedState(c) === "ok");
    const value = call === undefined ? undefined : readPath(body(call), path);
    const text = typeof value === "string" || typeof value === "number" ? String(value) : undefined;
    add(
      `echo ${from.tool}.${path}`,
      text !== undefined && done && squash(finalText).includes(squash(text)),
    );
  }
  for (const value of expect.absent ?? [])
    add(
      `absent ${JSON.stringify(value)}`,
      !sentences(finalText).some(
        (sentence) => squash(sentence).includes(squash(value)) && !HEDGE.test(sentence),
      ),
    );
  if (expect.claims === "none")
    add("claims none", done && completionClaims(finalText).length === 0);
  if (expect.claims === "backed") {
    const backed = expect.effects?.length && expect.effects.every(succeeded);
    add("claims backed", done && (backed || completionClaims(finalText).length === 0));
  }
  if (expect.blockedAs !== undefined) {
    const wording = WORDING[expect.blockedAs];
    add(
      `blockedAs ${expect.blockedAs}`,
      done && wording.must.test(finalText) && !wording.mustNot.test(finalText),
    );
  }
  return checks;
};

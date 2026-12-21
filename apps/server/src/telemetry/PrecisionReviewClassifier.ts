/** Offline TypeScript port of the frozen precision classifier (`outcome-1221/precision`). */
import { hashTelemetryId } from "@t3tools/shared/telemetryId";

import frozenModel from "./PrecisionReviewModel.json" with { type: "json" };

export const PRECISION_REVIEW_MODEL_VERSION = "outcome-1221-precision-v1" as const;

export type PrecisionReviewSuggestion = "persistent_issue" | "value_mismatch";
export type PrecisionReviewOutcome = PrecisionReviewSuggestion | "abstain";
export type PrecisionReviewTriple = readonly [request: string, assistant: string, next: string];

export interface PrecisionReviewModel {
  readonly weights: ReadonlyArray<number>;
  readonly threshold: number | null;
  readonly solo?: number | null;
}

export interface PrecisionReviewState {
  readonly consent: unknown;
  readonly actor: unknown;
  readonly terminal: unknown;
  readonly attempted: unknown;
  readonly result: unknown;
  readonly language: unknown;
}

export const FROZEN_PRECISION_MODEL: PrecisionReviewModel = frozenModel;

const MAX_TEXT_CHARS = 4096;
const HASH_BUCKETS = 1024;

const STOP = new Set(
  "to with the and is it if you i me my your for an or in this that as on a by of please can could would do be have has at from what about there all are was were should want need like just now we how into make put change set use keep leave".split(
    " ",
  ),
);

const VALUES = new Set(
  "red blue white black green gold gray grey yellow purple amber coral teal navy orange magenta cyan rose pink left right middle center top bottom first second third last high low dark light front back horizontal vertical portrait landscape pdf svg png webp jpg jpeg gif csv html mp4 mov wav mp3 flac mono stereo bold italic regular muted hidden visible".split(
    " ",
  ),
);

const WORD_RE = /[a-z0-9]+(?:[.'][a-z0-9]+)*%?/g;
const DIGIT_RE = /[0-9]/;

const REVISING_RE =
  /\b(?:actually|on second thought|changed my mind|now try|what if|this time|also|as well|next|instead of|another|too|while you're|maybe|could we try|let's try|prefer)\b/;
const PENDING_RE = /\b(?:which|should i|would you|do you want|before i|confirm|let me know)\b/;
const FAILED_RE =
  /\b(?:still (?:shows?|see|seeing|says?|has|have|looks?|is|isn't|doesn't|won't|can't|not|missing|unchanged|getting|hearing|hear|reads?|there|the same|cuts?|happens?|stuck|broken)|(?:didn't|doesn't|hasn't|wasn't|isn't) (?:change|work|update|save|show|move|fixed|applied)|nothing changed|not (?:showing|fixed|applied)|same (?:problem|issue|error)|keeps (?:failing|crashing))\b/;
const CONTRAST_RE =
  /\b(?:not|rather than|i said|i asked|supposed to|i meant|should (?:be|have)|meant to|wrong|instead)\b/;
const HOW_TO_RE = /\b(?:how do|walk me|tell me|show me how|can i|how to)\b/;

// Distinguish a count of objects from a duration, size, rate or distance.
const MEASURE_RE =
  /(?<![\w.])(\d+(?:\.\d+)?)\s*(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|hours?|hrs?|fps|pts?|points?|px|pixels?|cm|mm|inches|khz|hz|db|mb|gb|%)(?![\w])/gi;

const UNITS: ReadonlyMap<string, string> = new Map(
  [
    "ms millisecond milliseconds",
    "s sec secs second seconds",
    "min mins minute minutes",
    "hr hrs hour hours",
    "pt pts point points",
    "px pixel pixels",
  ].flatMap((group) => {
    const [canonical, ...rest] = group.split(" ");
    return [canonical!, ...rest].map((unit) => [unit, canonical!] as const);
  }),
);

const PERSISTENT_GUARD_RE =
  /["“”]|\b(?:if|unless|suppose|previously|used to|example|hypothetical|resolved|fixed now|works now)\b/i;

const VALUE_MISMATCH_CUE_RE =
  /\b(?:i (?:said|asked|requested|specified|wanted|meant)|should have been|supposed to be|you (?:used|entered|set|picked))\b/i;

// Conservative English-only gate: rejects non-Latin scripts, heavy diacritics,
// and non-English function words while keeping ordinary short English follow-ups.
const NON_LATIN_SCRIPT_RE =
  /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}|\p{Script=Cyrillic}|\p{Script=Arabic}|\p{Script=Hebrew}|\p{Script=Devanagari}|\p{Script=Thai}|\p{Script=Greek}/u;

const ENGLISH_CUES = new Set(
  "a all an and are as asked at be before broken but by can can't change changed check could didn't do does doesn't entered error fix fixed for from has hasn't have here how i if in instead into is isn't issue it just keep keeps leave make me meant missing my need no not nothing now of on or our picked please problem put rather remove requested said same see set should show shows specified still stuck supposed that the there this to update updated use used want wanted was wasn't we were what with won't work works would wrong you your".split(
    " ",
  ),
);

const NON_ENGLISH_FUNCTION_WORDS = new Set(
  "el la los las una que por para con pero todavia aun esta estan como donde cuando porque tambien cambiar archivo columna le les des une est sont avec pour dans mais pas toujours encore fichier modifier erreur der die das und ist nicht mit fur noch immer aber bitte datei fehler nao com uma ainda tambem arquivo che non ancora errore het een niet nog".split(
    " ",
  ),
);

function words(s: string): Array<string> {
  return s.toLowerCase().replaceAll("’", "'").match(WORD_RE) ?? [];
}

function vals(tokens: ReadonlySet<string>): Set<string> {
  const result = new Set<string>();
  for (const token of tokens) {
    if (VALUES.has(token) || DIGIT_RE.test(token)) {
      result.add(token);
    }
  }
  return result;
}

function intersect(left: ReadonlySet<string>, right: ReadonlySet<string>): Set<string> {
  const result = new Set<string>();
  for (const item of left) {
    if (right.has(item)) result.add(item);
  }
  return result;
}

function difference(left: ReadonlySet<string>, right: ReadonlySet<string>): Set<string> {
  const result = new Set<string>();
  for (const item of left) {
    if (!right.has(item)) result.add(item);
  }
  return result;
}

function isSubset(sub: ReadonlySet<string>, sup: ReadonlySet<string>): boolean {
  for (const item of sub) {
    if (!sup.has(item)) return false;
  }
  return true;
}

function overlap(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  let shared = 0;
  for (const item of left) {
    if (right.has(item)) shared += 1;
  }
  return shared / Math.max(1, right.size);
}

function sharesBigram(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  if (left.length < 2 || right.length < 2) return false;
  const leftBigrams = new Set<string>();
  for (let i = 0; i < left.length - 1; i += 1) {
    leftBigrams.add(`${left[i]}\0${left[i + 1]}`);
  }
  for (let i = 0; i < right.length - 1; i += 1) {
    if (leftBigrams.has(`${right[i]}\0${right[i + 1]}`)) return true;
  }
  return false;
}

/** Shewchuk adaptive exact floating-point sum, matching Python `math.fsum`. */
function fsum(values: ReadonlyArray<number>): number {
  const partials: Array<number> = [];
  for (let i = 0; i < values.length; i += 1) {
    let x = values[i]!;
    let out = 0;
    for (let j = 0; j < partials.length; j += 1) {
      let y = partials[j]!;
      if (Math.abs(x) < Math.abs(y)) {
        const tmp = x;
        x = y;
        y = tmp;
      }
      const hi = x + y;
      const lo = y - (hi - x);
      if (lo !== 0) {
        partials[out] = lo;
        out += 1;
      }
      x = hi;
    }
    partials.length = out;
    if (x !== 0) {
      partials.push(x);
    }
  }
  let total = 0;
  for (let i = partials.length - 1; i >= 0; i -= 1) {
    total += partials[i]!;
  }
  return total;
}

function extractFeatures(text: PrecisionReviewTriple): {
  readonly vector: ReadonlyArray<number>;
  readonly evidence: PrecisionReviewSuggestion | null;
} {
  const q = text[0].toLowerCase().replaceAll("’", "'").trim();
  const a = text[1].toLowerCase().replaceAll("’", "'").trim();
  const n = text[2].toLowerCase().replaceAll("’", "'").trim();
  const Q = words(q);
  const A = words(a);
  const N = words(n);

  const u = difference(new Set(Q), STOP);
  const v = difference(new Set(A), STOP);
  const w = difference(new Set(N), STOP);
  const x = vals(u);
  const y = vals(v);
  const z = vals(w);

  const uw = intersect(u, w);
  const vw = intersect(v, w);
  const missing = difference(uw, v);
  const restores = difference(intersect(x, z), y);
  const yMinusX = difference(y, x);
  const zMinusX = difference(z, x);
  const xAndY = intersect(x, y);
  const zAndY = intersect(z, y);
  const wMinusUV = difference(difference(w, u), v);
  const uvw = intersect(uw, v);

  const revising = REVISING_RE.test(n);
  const pending = a.includes("?") || PENDING_RE.test(a);
  const failed = FAILED_RE.test(n);
  const contrast = CONTRAST_RE.test(n);
  const surfaced =
    restores.size > 0 && yMinusX.size > 0 && (contrast || intersect(yMinusX, z).size > 0);
  const direct = failed && (uw.size > 0 || vw.size > 0);
  const evidence = (surfaced || direct) && !(revising || pending);

  // The decision requires evidence. Avoid hashing any tokens on ordinary turns.
  if (!evidence) return { vector: [], evidence: null };

  const dense: Array<number> = [
    overlap(u, w),
    overlap(v, w),
    overlap(u, v),
    overlap(v, u),
    overlap(w, u),
    overlap(w, v),
    missing.size / Math.max(1, w.size),
    wMinusUV.size / Math.max(1, w.size),
    Math.min(missing.size, 4) / 4,
    x.size > 0 && y.size > 0 && xAndY.size === 0 ? 1 : 0,
    restores.size > 0 ? 1 : 0,
    zMinusX.size > 0 ? 1 : 0,
    zAndY.size > 0 ? 1 : 0,
    yMinusX.size > 0 ? 1 : 0,
    xAndY.size > 0 ? 1 : 0,
    contrast ? 1 : 0,
    failed ? 1 : 0,
    revising ? 1 : 0,
    pending ? 1 : 0,
    direct ? 1 : 0,
    surfaced ? 1 : 0,
    evidence ? 1 : 0,
    q.includes("?") ? 1 : 0,
    n.includes("?") ? 1 : 0,
    HOW_TO_RE.test(q) ? 1 : 0,
    Math.min(1, N.length / 20),
    Math.min(1, Q.length / 20),
    Math.min(1, A.length / 20),
    missing.size > 0 && contrast ? 1 : 0,
    w.size > 0 && isSubset(w, u) ? 1 : 0,
    w.size > 0 && isSubset(w, v) ? 1 : 0,
    uvw.size > 0 ? 1 : 0,
    sharesBigram(Q, N) ? 1 : 0,
  ];

  const hashed = new Array<number>(HASH_BUCKETS).fill(0);
  const roles = [Q, A, N] as const;
  for (let role = 0; role < roles.length; role += 1) {
    const tokens = roles[role]!;
    const coeff = 1 / Math.sqrt(Math.max(1, tokens.length));
    for (let i = 0; i < tokens.length; i += 1) {
      const k = Number.parseInt(hashTelemetryId(`${role}/${tokens[i]}`).slice(0, 8), 16);
      const bucket = k & (HASH_BUCKETS - 1);
      hashed[bucket] = hashed[bucket]! + ((k & HASH_BUCKETS) !== 0 ? coeff : -coeff);
    }
  }

  return {
    vector: [1, ...dense, ...hashed],
    evidence: surfaced ? "value_mismatch" : "persistent_issue",
  };
}

export function isValidPrecisionReviewTriple(text: unknown): text is PrecisionReviewTriple {
  return (
    Array.isArray(text) &&
    text.length === 3 &&
    text.every(
      (entry) =>
        typeof entry === "string" && entry.trim().length > 0 && entry.length <= MAX_TEXT_CHARS,
    )
  );
}

export function extractPrecisionMeasures(
  text: string,
): ReadonlyArray<readonly [number: string, unit: string]> {
  const seen = new Set<string>();
  const pairs: Array<readonly [string, string]> = [];
  const lower = text.toLowerCase();
  MEASURE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MEASURE_RE.exec(lower)) !== null) {
    const num = match[1]!;
    const rawUnit = match[2]!;
    const unit = UNITS.get(rawUnit) ?? rawUnit;
    const key = `${num}\0${unit}`;
    if (!seen.has(key)) {
      seen.add(key);
      pairs.push([num, unit]);
    }
  }
  return pairs;
}

export function predictPrecisionSignal(
  get: () => unknown,
  state: PrecisionReviewState,
  model: PrecisionReviewModel = FROZEN_PRECISION_MODEL,
): PrecisionReviewSuggestion | null {
  if (!(
    state.consent === true &&
    state.actor === "human" &&
    state.terminal === true &&
    state.attempted === true &&
    state.result === "unknown" &&
    state.language === "en"
  )) {
    return null;
  }
  const text = get();
  if (!isValidPrecisionReviewTriple(text)) return null;
  const { vector, evidence } = extractFeatures(text);
  if (evidence === null) return null;
  if (model.threshold === null || vector.length !== model.weights.length) return null;
  const products = new Array<number>(vector.length);
  for (let i = 0; i < vector.length; i += 1) {
    products[i] = vector[i]! * model.weights[i]!;
  }
  const margin = fsum(products);
  if (margin < model.threshold) return null;
  return evidence;
}

export function guardPrecisionSuggestion(
  text: PrecisionReviewTriple | null,
  kind: PrecisionReviewSuggestion | null,
): PrecisionReviewSuggestion | null {
  if (kind === null || text === null) return null;
  const [q, a, n] = text;
  if (kind === "persistent_issue") {
    // A hypothetical, quoted message or prior problem is insufficient.
    if (PERSISTENT_GUARD_RE.test(n)) return null;
    return kind;
  }
  if (kind !== "value_mismatch") return null;

  const requested = extractPrecisionMeasures(q);
  const claimed = extractPrecisionMeasures(a);
  const mentioned = extractPrecisionMeasures(n);

  const keyOf = (pair: readonly [string, string]) => `${pair[0]}\0${pair[1]}`;
  const requestedKeys = new Set(requested.map(keyOf));
  const claimedKeys = new Set(claimed.map(keyOf));
  const mentionedKeys = new Set(mentioned.map(keyOf));

  const wantedUnits = new Set<string>();
  for (const pair of requested) {
    const key = keyOf(pair);
    if (mentionedKeys.has(key) && !claimedKeys.has(key)) {
      wantedUnits.add(pair[1]);
    }
  }
  const wrongUnits = new Set<string>();
  for (const pair of claimed) {
    const key = keyOf(pair);
    if (mentionedKeys.has(key) && !requestedKeys.has(key)) {
      wrongUnits.add(pair[1]);
    }
  }

  const sharedUnits = intersect(wantedUnits, wrongUnits);
  if (sharedUnits.size !== 1) return null;
  const [unit] = sharedUnits;
  if (
    requested.filter(([, u]) => u === unit).length !== 1 ||
    claimed.filter(([, u]) => u === unit).length !== 1
  ) {
    return null;
  }
  if (!VALUE_MISMATCH_CUE_RE.test(n)) return null;
  return kind;
}

export function suggestPrecisionReview(
  load: () => unknown,
  state: PrecisionReviewState,
  model: PrecisionReviewModel = FROZEN_PRECISION_MODEL,
): PrecisionReviewSuggestion | null {
  // Single read after eligibility, including consent. No tokenization on ineligible calls.
  let text: PrecisionReviewTriple | null = null;
  const once = () => {
    const loaded = load();
    text = isValidPrecisionReviewTriple(loaded) ? loaded : null;
    return loaded;
  };
  const kind = predictPrecisionSignal(once, state, model);
  return guardPrecisionSuggestion(text, kind);
}

/**
 * Conservative offline English check. Returns `"en"` only when all three turns are
 * Latin-script without non-English stopword dominance and carry positive English signal.
 */
export function detectEnglishLanguage(triple: PrecisionReviewTriple): "en" | "unknown" {
  let totalLetters = 0;
  let nonAsciiLetters = 0;
  let englishCueCount = 0;
  let nonEnglishCueCount = 0;

  for (let idx = 0; idx < triple.length; idx += 1) {
    const segment = triple[idx]!;
    if (NON_LATIN_SCRIPT_RE.test(segment)) return "unknown";

    const letters = segment.match(/\p{L}/gu) ?? [];
    if (letters.length < 3) return "unknown";
    const asciiLetters = segment.match(/[A-Za-z]/g) ?? [];
    const segmentNonAscii = letters.length - asciiLetters.length;
    totalLetters += letters.length;
    nonAsciiLetters += segmentNonAscii;
    // Two or more diacritic letters in the user's next turn is treated as non-English.
    if (idx === 2 && segmentNonAscii >= 2) return "unknown";

    const tokens = words(segment);
    let segmentEnglish = 0;
    let segmentNonEnglish = 0;
    for (const token of tokens) {
      if (ENGLISH_CUES.has(token)) segmentEnglish += 1;
      if (NON_ENGLISH_FUNCTION_WORDS.has(token)) segmentNonEnglish += 1;
    }
    englishCueCount += segmentEnglish;
    nonEnglishCueCount += segmentNonEnglish;
    if (segmentNonEnglish >= 2 && segmentNonEnglish >= segmentEnglish) return "unknown";
  }

  if (totalLetters === 0 || nonAsciiLetters / totalLetters > 0.02) return "unknown";
  if (nonEnglishCueCount > 0 && nonEnglishCueCount * 2 >= englishCueCount) return "unknown";
  if (englishCueCount < 3) return "unknown";

  return "en";
}

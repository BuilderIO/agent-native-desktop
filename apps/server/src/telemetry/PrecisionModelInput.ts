/** Builds the local follow-up model's input exactly as the Python training code does. */
import type { PrecisionReviewTriple } from "./PrecisionReviewClassifier.ts";
import type { UnigramTokenizer } from "./UnigramTokenizer.ts";

export interface PrecisionModelTextLimits {
  readonly maxTokens: number;
  /** Tokens the follow-up and the request always keep when the parts do not all fit. */
  readonly followUpTokens: number;
  readonly requestTokens: number;
  readonly followUpChars: number;
  readonly requestChars: number;
  readonly replyChars: number;
}

// Python's whitespace set, which differs from JavaScript's `\s` (U+001C-U+001F, U+0085, U+FEFF).
const PYTHON_WHITESPACE =
  /[\t-\r\x1c- \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;

// Python slices by code point. Twice the units always holds that many code points.
const firstCodePoints = (text: string, count: number) =>
  Array.from(text.slice(0, count * 2))
    .slice(0, count)
    .join("");

const lastCodePoints = (text: string, count: number) =>
  Array.from(text.slice(-count * 2))
    .slice(-count)
    .join("");

const collapse = (text: string) => text.replace(PYTHON_WHITESPACE, " ").replace(/^ | $/g, "");

/** The follow-up keeps its start and its end, two thirds to one third. */
function keepEnds(ids: Array<number>, count: number): Array<number> {
  if (ids.length <= count) return ids;
  const tail = Math.floor(count / 3);
  return [...ids.slice(0, count - tail), ...ids.slice(-tail)];
}

/**
 * Token ids for one exchange. Each part has its own share, and room one part leaves goes to the
 * others, so a long follow-up cannot push the reply out. The reply keeps its end.
 */
export function encodePrecisionModelInput(
  [request, reply, followUp]: PrecisionReviewTriple,
  limits: PrecisionModelTextLimits,
  { encode, open, close }: UnigramTokenizer,
): Array<number> {
  let f = encode(`Follow-up: ${collapse(firstCodePoints(followUp, limits.followUpChars))}`);
  let q = encode(`Request: ${collapse(firstCodePoints(request, limits.requestChars))}`);
  const label = encode("Reply:");
  let a = encode(collapse(lastCodePoints(reply, limits.replyChars)));
  const room = limits.maxTokens - 2 - label.length;
  if (f.length + q.length + a.length > room) {
    q = q.slice(0, Math.max(limits.requestTokens, room - f.length - a.length));
    f = keepEnds(f, Math.max(limits.followUpTokens, room - q.length - a.length));
    a = a.slice(-Math.max(1, room - f.length - q.length));
  }
  return [open, ...f, ...q, ...label, ...a, close];
}

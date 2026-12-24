/**
 * SentencePiece unigram tokenizer, matching Hugging Face `tokenizers` id for id for the
 * DeBERTa-v3 `tokenizer.json`: strip, precompiled character map, single spaces, one leading
 * space mark per word, then the best-scoring split of each word.
 */
export interface UnigramTokenizerFile {
  readonly added_tokens: ReadonlyArray<{
    readonly id: number;
    readonly content: string;
    readonly normalized: boolean;
  }>;
  readonly normalizer: {
    readonly normalizers: ReadonlyArray<{
      readonly type: string;
      readonly precompiled_charsmap?: string;
    }>;
  };
  readonly model: {
    readonly type: string;
    readonly unk_id: number;
    readonly vocab: ReadonlyArray<readonly [piece: string, score: number]>;
  };
}

const SPACE_MARK = "\u2581";
// SentencePiece's kUnkPenalty.
const UNKNOWN_PENALTY = 10;
// The reference looks a whole grapheme up only below this many bytes.
const MAX_GRAPHEME_BYTES = 6;

/** Rewrites characters through SentencePiece's double-array trie. */
function makeCharacterMap(encoded: string) {
  const bytes = Buffer.from(encoded, "base64");
  const trieBytes = bytes.readUInt32LE(0);
  const trie = new Uint32Array(trieBytes / 4);
  for (let index = 0; index < trie.length; index++) trie[index] = bytes.readUInt32LE(4 + index * 4);
  // Copied, so the whole decoded file is not kept.
  const replacements = Buffer.from(bytes.subarray(4 + trieBytes));

  const offset = (unit: number) => (unit >>> 10) << ((unit & 0x200) >>> 6);

  /** The replacement for the shortest key that starts `chunk`, or `null`. */
  const lookUp = (chunk: string): string | null => {
    let position = offset(trie[0]!);
    for (const byte of Buffer.from(chunk, "utf8")) {
      if (byte === 0) return null;
      position ^= byte;
      const unit = trie[position];
      if (unit === undefined || (unit & 0x800000ff) >>> 0 !== byte) return null;
      position ^= offset(unit);
      if (((unit >>> 8) & 1) === 1) {
        const start = trie[position]! & 0x7fffffff;
        return replacements.toString("utf8", start, replacements.indexOf(0, start));
      }
    }
    return null;
  };

  const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
  const seen = new Map<string, string>();
  const rewrite = (grapheme: string) => {
    if (Buffer.byteLength(grapheme) < MAX_GRAPHEME_BYTES) {
      const whole = lookUp(grapheme);
      if (whole !== null) return whole;
    }
    let result = "";
    for (const char of grapheme) result += lookUp(char) ?? char;
    return result;
  };
  return (text: string) => {
    seen.clear();
    let result = "";
    for (const { segment } of segmenter.segment(text)) {
      let mapped = seen.get(segment);
      if (mapped === undefined) seen.set(segment, (mapped = rewrite(segment)));
      result += mapped;
    }
    return result;
  };
}

/** Splits `text` on literal tokens. Tokens land at the odd positions. */
function splitOn(tokens: ReadonlyArray<string>) {
  if (tokens.length === 0) return (text: string) => [text];
  const escaped = tokens.map((token) => token.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"));
  const pattern = new RegExp(`(${escaped.join("|")})`);
  return (text: string) => text.split(pattern);
}

export function makeUnigramTokenizer(file: UnigramTokenizerFile) {
  const charsmap = file.normalizer.normalizers.find(
    ({ type }) => type === "Precompiled",
  )?.precompiled_charsmap;
  if (file.model.type !== "Unigram" || charsmap === undefined) {
    throw new Error("The tokenizer is not the expected kind.");
  }
  const mapCharacters = makeCharacterMap(charsmap);
  const pieces = new Map<string, number>();
  const scores = new Float64Array(file.model.vocab.length);
  let longest = 1;
  let lowest = Infinity;
  file.model.vocab.forEach(([piece, score], id) => {
    pieces.set(piece, id);
    scores[id] = score;
    longest = Math.max(longest, piece.length);
    lowest = Math.min(lowest, score);
  });
  const unknown = file.model.unk_id;
  const unknownScore = lowest - UNKNOWN_PENALTY;

  const special = new Map(file.added_tokens.map(({ content, id }) => [content, id]));
  // Some special tokens are read before the text is normalized, the rest after.
  const [splitRaw, splitNormalized] = [false, true].map((normalized) =>
    splitOn(
      file.added_tokens
        .filter((token) => token.normalized === normalized)
        .map(({ content }) => content),
    ),
  ) as [(text: string) => Array<string>, (text: string) => Array<string>];

  /** The best-scoring split of one word. Neighbouring unknown characters share one id. */
  const encodeWord = (word: string, into: Array<number>) => {
    const best = new Float64Array(word.length + 1).fill(-Infinity);
    const from = new Int32Array(word.length + 1).fill(-1);
    const ids = new Int32Array(word.length + 1);
    best[0] = 0;
    for (let start = 0; start < word.length;) {
      const width = word.codePointAt(start)! > 0xffff ? 2 : 1;
      const base = best[start]!;
      let single = false;
      const consider = (end: number, id: number, score: number) => {
        if (from[end] === -1 || score > best[end]!) {
          best[end] = score;
          from[end] = start;
          ids[end] = id;
        }
      };
      const limit = Math.min(word.length, start + longest);
      for (let end = start + 1; end <= limit; end++) {
        const id = pieces.get(word.slice(start, end));
        if (id === undefined) continue;
        consider(end, id, base + scores[id]!);
        if (end === start + width) single = true;
      }
      if (!single) consider(start + width, unknown, base + unknownScore);
      start += width;
    }
    const reversed: Array<number> = [];
    for (let end = word.length; end > 0; end = from[end]!) {
      const id = ids[end]!;
      if (id !== unknown || reversed.at(-1) !== unknown) reversed.push(id);
    }
    into.push(...reversed.reverse());
  };

  /** Token ids without [CLS] or [SEP], untruncated. */
  const encode = (text: string): Array<number> => {
    const result: Array<number> = [];
    splitRaw(text).forEach((raw, rawIndex) => {
      if (rawIndex % 2 === 1) return void result.push(special.get(raw)!);
      const normalized = mapCharacters(
        raw.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ""),
      ).replace(/ {2,}/g, " ");
      splitNormalized(normalized).forEach((part, index) => {
        if (index % 2 === 1) return void result.push(special.get(part)!);
        if (part === "") return;
        const marked = part.replaceAll(" ", SPACE_MARK);
        const words = (marked.startsWith(SPACE_MARK) ? marked : SPACE_MARK + marked).match(
          /\u2581[^\u2581]*/g,
        )!;
        for (const word of words) encodeWord(word, result);
      });
    });
    return result;
  };

  const id = (token: string) => {
    const found = special.get(token);
    if (found === undefined) throw new Error("The tokenizer has no " + token);
    return found;
  };
  return { encode, open: id("[CLS]"), close: id("[SEP]") };
}

export type UnigramTokenizer = ReturnType<typeof makeUnigramTokenizer>;

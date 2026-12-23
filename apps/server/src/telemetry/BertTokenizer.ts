/**
 * Uncased BERT WordPiece, matching Hugging Face `tokenizers` character for character with
 * `truncation=True`. Reads the published `tokenizer.json` for its vocabulary.
 */
import { NONSPACING_MARKS, PUNCTUATION, REMOVED, UNDECOMPOSED } from "./bertUnicodeTables.ts";

export interface BertTokenizerFile {
  readonly added_tokens: ReadonlyArray<{ readonly id: number; readonly content: string }>;
  readonly model: { readonly vocab: Readonly<Record<string, number>> };
}

// Words longer than this become [UNK], as in the reference.
const MAX_WORD_CHARS = 100;

function inTable(table: string): (point: number) => boolean {
  const ranges = table.split(" ").map((range) => {
    const [first, last = first] = range.split("-");
    return [Number.parseInt(first!, 16), Number.parseInt(last!, 16)] as const;
  });
  return (point) => {
    let low = 0;
    let high = ranges.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const [first, last] = ranges[middle]!;
      if (point < first) high = middle - 1;
      else if (point > last) low = middle + 1;
      else return true;
    }
    return false;
  };
}

const isRemoved = inTable(REMOVED);
const isNonspacingMark = inTable(NONSPACING_MARKS);
const isUndecomposed = inTable(UNDECOMPOSED);
const isPunctuation = inTable(PUNCTUATION);
const isChinese = inTable(
  "3400-4dbf 4e00-9fff f900-faff 20000-2a6df 2a700-2b81f 2b920-2ceaf 2f800-2fa1f",
);
const WHITESPACE = /\p{White_Space}/u;

/** Splits normalized words and punctuation, in the order the reference applies its steps. */
function words(text: string): Array<string> {
  let spaced = "";
  for (const char of text) {
    const point = char.codePointAt(0)!;
    if (point === 0 || point === 0xfffd || isRemoved(point)) continue;
    if (WHITESPACE.test(char)) spaced += " ";
    else if (isChinese(point)) spaced += ` ${char} `;
    else spaced += char;
  }
  const result: Array<string> = [];
  let word = "";
  const flush = () => {
    if (word !== "") result.push(word);
    word = "";
  };
  for (const char of spaced) {
    const parts = isUndecomposed(char.codePointAt(0)!) ? char : char.normalize("NFD");
    for (const part of parts) {
      if (isNonspacingMark(part.codePointAt(0)!)) continue;
      // One code point at a time: lowercasing a whole string turns a final Σ into ς.
      for (const lower of part.toLowerCase()) {
        if (WHITESPACE.test(lower)) flush();
        else if (isPunctuation(lower.codePointAt(0)!)) {
          flush();
          result.push(lower);
        } else word += lower;
      }
    }
  }
  flush();
  return result;
}

export function makeBertTokenizer(file: BertTokenizerFile) {
  const vocabulary = new Map(Object.entries(file.model.vocab));
  const id = (token: string) => {
    const found = vocabulary.get(token);
    if (found === undefined) throw new Error("The tokenizer vocabulary is incomplete.");
    return found;
  };
  const unknown = id("[UNK]");
  const open = id("[CLS]");
  const close = id("[SEP]");
  // Special tokens typed into a message are read as themselves, before normalization.
  const special = new Map(file.added_tokens.map((token) => [token.content, token.id]));
  const specialPattern = new RegExp(
    `(${[...special.keys()].map((token) => token.replace(/[[\]]/g, "\\$&")).join("|")})`,
  );

  const wordPieces = (word: string, into: Array<number>) => {
    const chars = Array.from(word);
    if (chars.length > MAX_WORD_CHARS) return void into.push(unknown);
    const pieces: Array<number> = [];
    for (let start = 0; start < chars.length;) {
      let end = chars.length;
      let found: number | undefined;
      for (; end > start && found === undefined; end--) {
        found = vocabulary.get((start === 0 ? "" : "##") + chars.slice(start, end).join(""));
        if (found !== undefined) break;
      }
      if (found === undefined) return void into.push(unknown);
      pieces.push(found);
      start = end;
    }
    into.push(...pieces);
  };

  /** Token ids with [CLS] and [SEP]; the closing token survives truncation. */
  return (text: string, maxTokens: number): Array<number> => {
    const ids = [open];
    // Capture groups put special tokens at the odd positions.
    text.split(specialPattern).forEach((segment, index) => {
      if (index % 2 === 1) ids.push(special.get(segment)!);
      else for (const word of words(segment)) wordPieces(word, ids);
    });
    ids.length = Math.min(ids.length, maxTokens - 1);
    ids.push(close);
    return ids;
  };
}

import { describe, expect, it } from "vite-plus/test";
import {
  applyChange,
  expandSnippet,
  FORMAT,
  MAX_HANDY_JSON_BYTES,
  previewChange,
  readHandyExport,
  SNIPPETS,
  spokenBreaks,
  triggerKey,
} from "../../../../../agent-native/upstream/packages/mods/desktop/handyTranscript.ts";

const example = {
  model: "small",
  audio_secs: 8,
  load_ms: 23,
  transcribe_ms: [412],
  text: "One. New paragraph. Two. Insert review sign off.",
};
const snippets = [{ phrase: "Insert review sign off", value: "Thank you,\nMaya" }];

describe("Handy file transcription tools", () => {
  it("accepts the single-file JSON export and normalizes textarea offsets", () => {
    expect(readHandyExport(JSON.stringify(example))).toBe(example.text);
    expect(readHandyExport(JSON.stringify({ ...example, text: "A\r\nB" }))).toBe("A\nB");
  });
  it.each([
    "{",
    "null",
    "[]",
    '{"text":"unbound"}',
    JSON.stringify([example]),
    JSON.stringify({ ...example, transcribe_ms: [] }),
    JSON.stringify({ ...example, text: " " }),
    JSON.stringify({ ...example, text: "one\0two" }),
    JSON.stringify({ ...example, audio_secs: -1 }),
  ])("refuses malformed or unrelated input %s", (raw) => expect(readHandyExport(raw)).toBeNull());
  it("bounds input before parsing", () => {
    expect(readHandyExport(" ".repeat(MAX_HANDY_JSON_BYTES) + JSON.stringify(example))).toBeNull();
  });
  it("formats only command sentences", () => {
    expect(spokenBreaks("One. NEW LINE. Two! New paragraph. Three.")).toBe("One.\nTwo!\n\nThree.");
    expect(spokenBreaks("We discussed a new paragraph.")).toBe("We discussed a new paragraph.");
    expect(spokenBreaks("New line. Next.")).toBe("\nNext.");
  });
  it("does not promote a partial sentence selection to a command", () => {
    const prose = "We discussed a new paragraph.";
    expect(previewChange(prose, prose.indexOf("new"), prose.length, FORMAT, [])).toBeNull();
    const joined = "One. New line.Next.";
    expect(previewChange(joined, 5, 14, FORMAT, [])).toBeNull();
    const clipped = "One. New line. Two.";
    expect(previewChange(clipped, 6, clipped.length, FORMAT, [])).toBeNull();
    expect(previewChange(clipped, 0, 13, FORMAT, [])).toBeNull();
    const only = previewChange(clipped, 5, 14, FORMAT, [])!;
    expect(only.after).toBe("\n");
    expect(applyChange(clipped, only)).toBe("One. \n Two.");
  });
  it("handles consecutive spoken commands and keeps outside text intact", () => {
    const phrase = "One. New line. New paragraph. Two.";
    expect(spokenBreaks(phrase)).toBe("One.\n\n\nTwo.");
    const full = "Intro. " + phrase + " Outro.";
    const change = previewChange(full, 7, 7 + phrase.length, FORMAT, [])!;
    expect(applyChange(full, change)).toBe("Intro. One.\n\n\nTwo. Outro.");
    expect(spokenBreaks("One. New line. New line. Two.")).toBe("One.\n\nTwo.");
  });
  it("keeps changes within the explicit selection and rejects a stale selection", () => {
    const original = "🎧 " + example.text;
    const change = previewChange(original, 3, original.indexOf(" Insert"), FORMAT, [])!;
    expect(change.after).toBe("One.\n\nTwo.");
    expect(applyChange(original, change)).toBe("🎧 One.\n\nTwo. Insert review sign off.");
    expect(applyChange("Other" + original, change)).toBeNull();
    expect(previewChange(original, 0, 0, FORMAT, [])).toBeNull();
    expect(previewChange(original, -1, 4, FORMAT, [])).toBeNull();
  });
  it("matches one complete phrase with punctuation and spacing normalized", () => {
    const start = example.text.indexOf("Insert");
    const change = previewChange(example.text, start, example.text.length, SNIPPETS, snippets)!;
    expect(applyChange(example.text, change)).toBe("One. New paragraph. Two. Thank you,\nMaya");
    expect(expandSnippet(" INSERT Review  SIGN OFF! ", snippets)).toBe(" Thank you,\nMaya ");
    expect(triggerKey("  INSERT review sign off.")).toBe("insert review sign off");
    expect(expandSnippet("Please insert review sign off.", snippets)).toBeNull();
    expect(expandSnippet("Insert review sign off", snippets.concat(snippets))).toBeNull();
    expect(expandSnippet("Insert review sign off", [])).toBeNull();
  });
  it("treats snippet output as literal text without a second expansion", () => {
    expect(
      expandSnippet("one", [
        { phrase: "one", value: "two" },
        { phrase: "two", value: "three" },
      ]),
    ).toBe("two");
  });
});

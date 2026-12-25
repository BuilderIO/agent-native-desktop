// oxlint-disable effecttsgo/node-builtin-import -- Reads the bundled vocabulary.
import * as NodeFS from "node:fs";

import { expect, it } from "@effect/vitest";

import { encodePrecisionModelInput } from "./PrecisionModelInput.ts";
import { makeUnigramTokenizer } from "./UnigramTokenizer.ts";
// Ids from Hugging Face `tokenizers` 0.22.2 and the training code, over made-up text.
import cases from "./UnigramTokenizer.fixture.json" with { type: "json" };

const tokenizer = makeUnigramTokenizer(
  JSON.parse(
    NodeFS.readFileSync(new URL("../../precision-model/tokenizer.json", import.meta.url), "utf8"),
  ),
);

it("matches the Python tokenizer id for id", () => {
  expect(cases.texts.map(({ text }) => tokenizer.encode(text))).toEqual(
    cases.texts.map(({ ids }) => ids),
  );
});

it("builds and shortens whole inputs as the training code does", () => {
  const limits = {
    maxTokens: 320,
    followUpTokens: 160,
    requestTokens: 56,
    followUpChars: 1200,
    requestChars: 500,
    replyChars: 600,
  };
  expect(
    cases.inputs.map(({ request, reply, followup }) =>
      encodePrecisionModelInput([request, reply, followup], limits, tokenizer),
    ),
  ).toEqual(cases.inputs.map(({ ids }) => ids));
});

import { describe, expect, it } from "vite-plus/test";
import { ASSISTANT_CITATION_CONTEXT_LENGTH } from "@t3tools/contracts/assistantCitations";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  formatAssistantCitationHref,
  parseAssistantCitationHref,
} from "@t3tools/shared/assistantCitations";

import {
  type AssistantTextSelector,
  createAssistantTextSelector,
  findAssistantCitationText,
} from "./assistantTextSelection";

function selector(
  text: string,
  overrides: Partial<Omit<AssistantTextSelector, "text">> = {},
): AssistantTextSelector {
  return {
    text,
    start: 0,
    end: text.replace(/\s+/g, " ").length,
    prefix: "",
    suffix: "",
    ...overrides,
  };
}

function roundTripSelector(selector: AssistantTextSelector) {
  return parseAssistantCitationHref(
    formatAssistantCitationHref({
      version: 1,
      environmentId: EnvironmentId.make("environment"),
      threadId: ThreadId.make("thread"),
      messageId: MessageId.make("assistant"),
      ...selector,
    }),
  );
}

describe("createAssistantTextSelector", () => {
  it("keeps exact selected whitespace while normalizing its UTF-16 positions", () => {
    const text = "Before \n  quote\t \n after";
    expect(
      createAssistantTextSelector(text, "Before \n".length, "Before \n  quote\t".length),
    ).toEqual({
      text: "  quote\t",
      start: 6,
      end: 13,
      prefix: "Before",
      suffix: "after",
    });
  });

  it("preserves multiline quotes and their matching location through a citation URL", () => {
    const quote = "selected\r\n  code 🚀";
    const prefix = "x".repeat(ASSISTANT_CITATION_CONTEXT_LENGTH - 1);
    const suffix = "y".repeat(ASSISTANT_CITATION_CONTEXT_LENGTH - 1);
    const text = `${quote} elsewhere\n😀${prefix}${quote}${suffix}🚀`;
    const rawStart = text.lastIndexOf(quote);
    const captured = createAssistantTextSelector(text, rawStart, rawStart + quote.length);
    const start = "selected code 🚀 elsewhere 😀".length + prefix.length;
    const end = start + "selected code 🚀".length;
    expect(captured).toEqual({ text: quote, start, end, prefix, suffix });

    const parsed = roundTripSelector(captured!);
    expect(parsed).toMatchObject(captured!);
    expect(findAssistantCitationText(text, parsed!)).toEqual({ start, end });
    expect(findAssistantCitationText(`Inserted paragraph.\n${text}`, parsed!)).toEqual({
      start: "Inserted paragraph. ".length + start,
      end: "Inserted paragraph. ".length + end,
    });
  });
});

describe("findAssistantCitationText", () => {
  it("finds a unique quote when insertion before it shifts its offsets", () => {
    expect(
      findAssistantCitationText(
        "An inserted paragraph. Before the selected text after.",
        selector("selected text", { start: 11, end: 24, prefix: "Before the ", suffix: " after." }),
      ),
    ).toEqual({ start: 34, end: 47 });
  });

  it("uses both context sides when each side alone matches several repeated quotes", () => {
    const text = "left quote one; other quote two; left quote two";
    expect(
      findAssistantCitationText(
        text,
        selector("quote", { start: 5, end: 10, prefix: "left ", suffix: " two" }),
      ),
    ).toEqual({ start: 38, end: 43 });
  });

  it("does not guess between quotes without context, even at the saved position", () => {
    expect(findAssistantCitationText("quote / quote", selector("quote"))).toBeNull();
  });

  it("matches multiline code after indentation, tabs, and line endings change", () => {
    const quote = "if (ready) {\r\n    run();\r\n}";
    expect(
      findAssistantCitationText(
        "Example:\nif (ready) {\n\trun();\n}\nDone.",
        selector(quote, { prefix: "Example:\n", suffix: "\nDone." }),
      ),
    ).toEqual({ start: 9, end: 30 });
  });
});

import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { type ComposerContextClipboardFragment, EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  encodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { describe, expect, it } from "vite-plus/test";

import { importPastedComposerText, readPastedComposerClipboard } from "./composerInlineTokenPaste";

const thread = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};
const clipboard = (data: Record<string, string>) =>
  readPastedComposerClipboard({ getData: (type) => data[type] ?? "" });
const chip = (title: string) =>
  `[${title}](t3-context://v1/thread/${threadContextRecord(thread, title).contextId})`;

/** Imports every record it is offered, as the composer does for a thread its agent can read. */
const importAll =
  (imported: Array<ComposerContextClipboardFragment>) =>
  (fragment: ComposerContextClipboardFragment) => {
    imported.push(fragment);
    return new Map(fragment.records.map((record) => [record.contextId, record.contextId]));
  };

describe("importPastedComposerText", () => {
  it("pastes a copied thread link back as the chip it was copied from", () => {
    const target = threadChipCopyTarget(thread, "Fix the login flow");
    const imported: Array<ComposerContextClipboardFragment> = [];
    const text = importPastedComposerText(
      clipboard({
        "text/plain": `See ${target.value}`,
        [COMPOSER_CONTEXT_CLIPBOARD_MIME]: encodeComposerContextFragment(target.fragment!)!,
      }),
      importAll(imported),
    );
    expect(text).toBe(`See ${chip("Fix the login flow")}`);
    expect(imported.map((fragment) => fragment.records)).toEqual([target.fragment!.records]);
  });

  it("drops the chip of a record the import deliberately skipped", () => {
    const target = threadChipCopyTarget(thread, "Fix the login flow");
    const snapshot = {
      version: 1 as const,
      contextId: "pane-snapshot",
      kind: "app-view",
      label: "Mail",
      payload: { app: "Mail", url: "https://app.test/mail-2/home" },
    };
    const fragment = { ...target.fragment!, records: [...target.fragment!.records, snapshot] };
    const text = importPastedComposerText(
      clipboard({
        "text/plain": `See ${target.value} [Mail](t3-context://v1/app-view/pane-snapshot)`,
        [COMPOSER_CONTEXT_CLIPBOARD_MIME]: encodeComposerContextFragment(
          fragment as ComposerContextClipboardFragment,
        )!,
      }),
      (pasted) =>
        new Map(
          pasted.records.map((record) => [
            record.contextId,
            record.kind === "app-view" ? "" : record.contextId,
          ]),
        ),
    );
    expect(text).toBe(`See ${chip("Fix the login flow")} `);
  });

  it("makes a chip of a v2 link pasted without T3's clipboard format", () => {
    const text = importPastedComposerText(
      clipboard({ "text/plain": "[Login](t3-thread://v2/env-1/thread-1)" }),
      importAll([]),
    );
    expect(text).toBe(chip("Login"));
    const withBrackets = clipboard({
      "text/plain": String.raw`[Fix \[login\]](${DEFAULT_HOSTED_APP_URL}/threads/env-1/thread-1)`,
    });
    expect(importPastedComposerText(withBrackets, importAll([]))).toBe(chip("Fix login"));
  });

  it("keeps the link when the composer cannot take the thread", () => {
    const pasted = `${DEFAULT_HOSTED_APP_URL}/threads/env-1/thread-1`;
    expect(importPastedComposerText(clipboard({ "text/plain": pasted }), () => new Map())).toBe(
      pasted,
    );
  });

  it("drops a leading BOM so a fenced link example stays literal and the link after it a chip", () => {
    const fenced = "~~~\n<t3-thread://v2/env-1/thread-1>\n~~~";
    const text = importPastedComposerText(
      clipboard({ "text/plain": `\uFEFF${fenced}\n<t3-thread://v2/env-1/thread-1>` }),
      importAll([]),
    );
    expect(text).toBe(`${fenced}\n${chip("Thread")}`);
  });

  it("imports CRLF and CR clipboard text with LF line breaks", () => {
    expect(
      importPastedComposerText(clipboard({ "text/plain": "x\r\n\r\ny\rz" }), () => new Map()),
    ).toBe("x\n\ny\nz");
  });
});

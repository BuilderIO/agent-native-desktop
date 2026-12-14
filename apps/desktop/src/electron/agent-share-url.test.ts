import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import * as Option from "effect/Option";

import { parseSafeExternalUrl } from "./ElectronShell.ts";

NodeTest.test("allows only exact Agent-Native share links", () => {
  const allowed = [
    "claude://claude.ai/new?q=hello%20world",
    "claude://code/new?q=hello%20world",
    "codex://threads/new?q=hello%20world",
  ];
  for (const url of allowed) {
    const parsed = parseSafeExternalUrl(url);
    NodeAssert.equal(Option.isSome(parsed), true);
    if (Option.isSome(parsed)) NodeAssert.equal(parsed.value, url);
  }

  const rejected = [
    "claude://claude.ai/new?q=",
    "claude://claude.ai/new",
    "claude://claude.ai/new?q=a&q=b",
    "claude://claude.ai/new?q=a&x=b",
    "claude://claude.ai/new?q=a#frag",
    "claude://user:pw@claude.ai/new?q=a",
    "claude://user@claude.ai/new?q=a",
    "claude://claude.ai:1234/new?q=a",
    "claude://claude.ai/new/extra?q=a",
    "claude://claude.ai/old?q=a",
    "claude://code/new/?q=a",
    "claude://evil.example/new?q=a",
    "codex://threads/old?q=a",
    "codex://other/new?q=a",
    "codex-evil://threads/new?q=a",
    "cursor://threads/new?q=a",
  ];
  for (const url of rejected) {
    NodeAssert.equal(Option.isNone(parseSafeExternalUrl(url)), true, url);
  }
});

import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { handleAgentShareNavigation } from "./ElectronShell.ts";

NodeTest.test("dispatches only exact Agent-Native share links", () => {
  const allowed = [
    "claude://claude.ai/new?q=hello%20world",
    "claude://code/new?q=hello%20world",
    "codex://threads/new?q=hello%20world",
  ];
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
  const opened: string[] = [];
  let prevented = 0;
  const preventDefault = () => prevented++;
  const openExternal = (url: string) => opened.push(url);

  for (const url of allowed) {
    NodeAssert.equal(handleAgentShareNavigation(url, preventDefault, openExternal), true);
  }
  for (const url of rejected) {
    NodeAssert.equal(handleAgentShareNavigation(url, preventDefault, openExternal), false, url);
  }

  NodeAssert.deepEqual(opened, allowed);
  NodeAssert.equal(prevented, allowed.length);
});

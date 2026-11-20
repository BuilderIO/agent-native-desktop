import { assert, describe, it } from "@effect/vitest";

import { buildRuntimeInstructions } from "./runtimeInstructions.ts";

describe("buildRuntimeInstructions", () => {
  it("presents a general assistant that codes when asked, not a coding-only agent", () => {
    const instructions = buildRuntimeInstructions({ harness: "Codex" });

    assert.include(instructions, "general-purpose assistant that can also write and change code");
    assert.include(instructions, "do not offer to build an app or write code unless asked");
    assert.include(instructions, "scratch space");
    assert.include(instructions, "paused/unavailable");
    assert.include(instructions, "answer from the pane");
    assert.include(instructions, "write could not be made");
    assert.include(instructions, "Never call the whole app paused");
    assert.include(instructions, "Keep current view; mounted panes refresh without show.");
    assert.include(instructions, "week stays week, list stays list");
    assert.include(instructions, "Open /thread/<id> or /issue/<id> only when asked.");
    assert.include(instructions, "Drafts open in compose over current screen.");
    assert.include(instructions, "never flip panes or open threads to read");
    assert.include(instructions, "list-mail-for-chat/read-mail-thread");
    assert.include(instructions, "suggest:{label,prompt}");
    assert.notInclude(instructions, "Drafts in compose, events on their day, tasks in detail.");
    assert.notInclude(instructions, "Never use list-events/other APIs for reads");
    // Codex truncates each context entry past 4,000 bytes.
    for (const harness of ["Codex", "Claude Code"]) {
      assert.isBelow(new TextEncoder().encode(buildRuntimeInstructions({ harness })).length, 4_000);
    }
  });

  it("leaves PR linking to a session that already carries it, and keeps runtime identity", () => {
    const instructions = buildRuntimeInstructions({
      harness: "Antigravity",
      model: "gemini-3.8-flash",
      pullRequestLinking: false,
    });

    assert.include(instructions, "through the Antigravity harness, as gemini-3.8-flash.");
    assert.notInclude(instructions, "<pull_request_linking>");
  });

  it("links PRs the agent creates, takes over, or pushes to, and no others", () => {
    const instructions = buildRuntimeInstructions({ harness: "Codex" });

    assert.include(instructions, "Link each PR you create, take over, or push to");
    assert.include(instructions, "every stack layer");
    assert.include(instructions, "Skip PRs you only read or review");
    assert.include(instructions, "If linking fails, say so.");
    assert.notInclude(instructions, "git log -1");
    assert.notInclude(instructions, "work on");
    // Listing linked PRs as an end-of-work check found nothing to add in audited threads.
    assert.notInclude(instructions, "list_thread_pull_requests");
  });

  it("waits on a PR only with the watch, never with a poll loop", () => {
    const instructions = buildRuntimeInstructions({ harness: "Codex" });

    assert.notInclude(instructions, "Creation, pending checks, or a merge ask alone is not enough");
    assert.include(instructions, "Links and watches persist across pushes.");
    // The wake message itself carries the do-not-re-watch rule.
    assert.notInclude(instructions, "On a wake");
    assert.include(
      instructions,
      "Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch",
    );
    assert.notInclude(instructions, "merge it now");
    assert.include(instructions, "Otherwise act now or hand back.");
    assert.include(instructions, "then watch and end your turn");
    assert.include(instructions, "never watch, even if the brief says babysit");
    assert.include(
      instructions,
      "After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>.",
    );
    assert.include(
      instructions,
      "For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup.",
    );
    assert.include(instructions, "call unwatch_pull_request");
  });
});

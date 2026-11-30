import { assert, it } from "@effect/vitest";
import { ALWAYS_ON_SILENT_REPLY, ALWAYS_ON_WAKE_MARKER } from "@t3tools/shared/alwaysOnPolicy";

import { ALWAYS_ON_RUNTIME_MODE, defaultAgentBot, wakePrompt } from "./defaults.ts";

const bot = defaultAgentBot("2026-11-30T00:00:00.000Z");

it("opens every wake prompt with the marker clients use to hide it", () => {
  const prompt = wakePrompt({
    botInstructions: bot.instructions,
    wakeTitle: "Weekday brief",
    wakePrompt: "Look at today.",
  });
  assert.isTrue(prompt.startsWith(`${ALWAYS_ON_WAKE_MARKER} Weekday brief.`));
  assert.include(prompt, `reply with exactly ${ALWAYS_ON_SILENT_REPLY}`);
  assert.include(prompt, "never let them create an approval");
  assert.include(prompt, "a draft is not permission to send");
});

it("names the agent Agent and runs only the scheduled wakes on a timer", () => {
  assert.strictEqual(bot.name, "Assistant");
  const scheduled = bot.wakes.filter((wake) => wake.manual !== true).map((wake) => wake.id);
  assert.deepStrictEqual(scheduled, [
    "weekday-brief",
    "inbox-watch-midday",
    "inbox-watch-afternoon",
    "slack-channel-watch",
  ]);
  assert.isTrue(bot.wakes.every((wake) => wake.manual === true || wake.weekdays !== undefined));
});

it("runs the always-on Agent with full access", () => {
  assert.strictEqual(ALWAYS_ON_RUNTIME_MODE, "full-access");
});

it("tells every scheduled wake what to answer when there is nothing to say", () => {
  for (const wake of bot.wakes.filter((entry) => entry.manual !== true)) {
    assert.include(wake.prompt, ALWAYS_ON_SILENT_REPLY);
  }
});

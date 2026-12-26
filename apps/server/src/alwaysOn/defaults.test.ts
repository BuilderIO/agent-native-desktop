import { selectNativeAssistantModel } from "@t3tools/shared/alwaysOnPolicy";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import { ALWAYS_ON_SILENT_REPLY, ALWAYS_ON_WAKE_MARKER } from "@t3tools/shared/alwaysOnPolicy";

import {
  ALWAYS_ON_RUNTIME_MODE,
  defaultAgentBot,
  upgradeDefaultWake,
  wakePrompt,
} from "./defaults.ts";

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
    "weekly-workflow-discovery",
  ]);
  assert.isTrue(bot.wakes.every((wake) => wake.manual === true || wake.weekdays !== undefined));
});

it("runs the always-on Agent in Auto", () => {
  assert.strictEqual(ALWAYS_ON_RUNTIME_MODE, "auto");
  assert.include(
    bot.instructions,
    "Keep Assistant memory in three sections: State (current facts, replace or remove stale facts), Preferences (durable preferences learned from direct edits and feedback), and Reminders (future commitments and follow-ups).",
  );
  assert.include(bot.instructions, "Update outdated notes and forget details");
  assert.include(bot.instructions, "state the specific cause from its connection status or error");
  assert.include(bot.instructions, "do not repeat its summary after the card");
});

it("uses a configured native provider and skips the retired Hermes provider", () => {
  const providers = [
    {
      instanceId: "hermes",
      enabled: true,
      status: "ready",
      models: [{ slug: "hermes-default", isDefault: true }],
    },
    {
      instanceId: "codex",
      enabled: true,
      status: "ready",
      models: [{ slug: "gpt-6", isDefault: true }],
    },
  ];
  assert.deepStrictEqual(selectNativeAssistantModel(null, providers), {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-6",
  });
  assert.deepStrictEqual(
    selectNativeAssistantModel(
      { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet" },
      providers,
    ),
    { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet" },
  );
  assert.strictEqual(
    selectNativeAssistantModel(
      { instanceId: ProviderInstanceId.make("hermes"), model: "hermes-default" },
      providers,
    )?.instanceId,
    ProviderInstanceId.make("codex"),
  );
});

it("tells every scheduled wake what to answer when there is nothing to say", () => {
  for (const wake of bot.wakes.filter((entry) => entry.manual !== true)) {
    assert.include(wake.prompt, ALWAYS_ON_SILENT_REPLY);
  }
});

it("upgrades the stock brief without replacing a custom prompt or scheduled task", () => {
  const brief = bot.wakes.find((wake) => wake.id === "weekday-brief")!;
  const existing = {
    ...brief,
    enabled: false,
    scheduledTaskId: ScheduledTaskId.make("weekday-brief-task"),
    prompt:
      "Look at today's calendar and the mail that needs a reply. If something changed since your last brief, share one card (calendar_glance or mail_digest, at most five items) that opens the matching app view. If nothing changed, reply " +
      ALWAYS_ON_SILENT_REPLY +
      ".",
  };
  assert.deepStrictEqual(upgradeDefaultWake(bot, existing), { ...existing, prompt: brief.prompt });
  assert.include(brief.prompt, "task_rollup");
  const custom = { ...existing, prompt: "Give me just the calendar." };
  assert.strictEqual(upgradeDefaultWake(bot, custom), custom);
});

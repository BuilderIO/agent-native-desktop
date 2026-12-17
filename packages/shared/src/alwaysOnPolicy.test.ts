import { assert, it } from "@effect/vitest";

import {
  ALWAYS_ON_AGENT_DISPLAY_NAME,
  ALWAYS_ON_DEDUPE_WINDOW_MS,
  buildAlwaysOnMentionPrompt,
  readAlwaysOnMentionPrompt,
  decideAlwaysOnDelivery,
  gateAlwaysOnAlert,
  inlineCardPreviewUrl,
  isSlackThreadPath,
  previewsAppInline,
  isContentPagePath,
  isInQuietHours,
  isSafeAlwaysOnAppPath,
  nextQuietHoursEndMs,
  parseTimeOfDayMinutes,
  type AlwaysOnDeliveryInput,
  alwaysOnBotDisplayName,
  alwaysOnCardPattern,
  alwaysOnConnectionDestination,
  alwaysOnRepeatableAction,
  canGraduateAlwaysOnPattern,
  alwaysOnFriendlyName,
} from "./alwaysOnPolicy.ts";

const QUIET = { enabled: true, start: "22:00", end: "07:30" } as const;
const SETTINGS = {
  quietHours: QUIET,
  frequency: "more",
  breakThrough: false,
} as const;
const HOUR = 3_600_000;

it("names an unrenamed default assistant and promotes it when additional assistants exist", () => {
  assert.strictEqual(ALWAYS_ON_AGENT_DISPLAY_NAME, "Assistant");
  assert.strictEqual(alwaysOnBotDisplayName({ isDefault: true, name: "Agent" }), "Assistant");
  assert.strictEqual(alwaysOnBotDisplayName({ isDefault: true, name: "Juno" }), "Assistant");
  assert.strictEqual(
    alwaysOnBotDisplayName({ isDefault: true, name: "Assistant" }, 2),
    "Main assistant",
  );
  assert.strictEqual(
    alwaysOnBotDisplayName({ isDefault: true, name: "My assistant" }),
    "My assistant",
  );
  assert.strictEqual(alwaysOnBotDisplayName({ isDefault: false, name: "Agent" }), "Agent");
});

it("chooses a friendly name that is not already used", () => {
  assert.strictEqual(alwaysOnFriendlyName(["Assistant", "Nova"], 0), "Milo");
  assert.strictEqual(alwaysOnFriendlyName(["Nova", "Milo"], 0), "Sage");
});

const at = (iso: string) => Date.parse(iso);

const decide = (overrides: Partial<AlwaysOnDeliveryInput>) =>
  decideAlwaysOnDelivery({
    nowMs: at("2026-11-30T15:00:00Z"),
    timeZone: "UTC",
    settings: SETTINGS,
    urgency: "normal",
    dedupeKey: null,
    recent: [],
    ...overrides,
  });

it("parses times of day and rejects anything else", () => {
  assert.strictEqual(parseTimeOfDayMinutes("07:30"), 450);
  assert.strictEqual(parseTimeOfDayMinutes("7:05"), 425);
  assert.throws(() => parseTimeOfDayMinutes("24:00"));
  assert.throws(() => parseTimeOfDayMinutes("noon"));
});

it("treats a window that wraps midnight as quiet on both sides of it", () => {
  const quiet = (iso: string) => isInQuietHours(at(iso), QUIET, "UTC");
  assert.isTrue(quiet("2026-11-30T22:00:00Z"));
  assert.isTrue(quiet("2026-11-30T23:59:00Z"));
  assert.isTrue(quiet("2026-12-01T03:00:00Z"));
  assert.isTrue(quiet("2026-12-01T07:29:59Z"));
  assert.isFalse(quiet("2026-12-01T07:30:00Z"));
  assert.isFalse(quiet("2026-11-30T21:59:59Z"));
});

it("handles a same-day window, a disabled window and an empty window", () => {
  const day = { enabled: true, start: "13:00", end: "14:00" } as const;
  assert.isTrue(isInQuietHours(at("2026-11-30T13:30:00Z"), day, "UTC"));
  assert.isFalse(isInQuietHours(at("2026-11-30T14:00:00Z"), day, "UTC"));
  assert.isFalse(isInQuietHours(at("2026-11-30T23:00:00Z"), { ...QUIET, enabled: false }, "UTC"));
  const empty = { enabled: true, start: "09:00", end: "09:00" } as const;
  assert.isFalse(isInQuietHours(at("2026-11-30T09:00:00Z"), empty, "UTC"));
});

it("reads the wall clock in the given zone", () => {
  // 15:00Z is 07:00 in Los Angeles (UTC-8): still quiet there, mid-afternoon in UTC.
  assert.isTrue(isInQuietHours(at("2026-11-30T15:00:00Z"), QUIET, "America/Los_Angeles"));
  assert.isFalse(isInQuietHours(at("2026-11-30T15:00:00Z"), QUIET, "UTC"));
  assert.isFalse(isInQuietHours(at("2026-11-30T18:00:00Z"), QUIET, "America/Los_Angeles"));
});

it("finds the next quiet-hours end across midnight and across a clock change", () => {
  assert.strictEqual(
    nextQuietHoursEndMs(at("2026-11-30T23:10:20Z"), QUIET, "UTC"),
    at("2026-12-01T07:30:00Z"),
  );
  assert.strictEqual(
    nextQuietHoursEndMs(at("2026-12-01T03:00:00Z"), QUIET, "UTC"),
    at("2026-12-01T07:30:00Z"),
  );
  // US clocks fall back on 2026-11-01: 23:00 PDT the night before ends at 07:30 PST.
  assert.strictEqual(
    nextQuietHoursEndMs(at("2026-11-01T06:00:00Z"), QUIET, "America/Los_Angeles"),
    at("2026-11-01T15:30:00Z"),
  );
});

it("delivers outside quiet hours and holds inside them until the window ends", () => {
  assert.deepStrictEqual(decide({}), { action: "deliver" });
  assert.deepStrictEqual(decide({ nowMs: at("2026-11-30T23:00:00Z") }), {
    action: "hold",
    releaseAtMs: at("2026-12-01T07:30:00Z"),
  });
});

it("lets a time-sensitive card through quiet hours only when break-through is on", () => {
  const night = { nowMs: at("2026-11-30T23:00:00Z"), urgency: "time_sensitive" } as const;
  assert.strictEqual(decide(night).action, "hold");
  assert.deepStrictEqual(decide({ ...night, settings: { ...SETTINGS, breakThrough: true } }), {
    action: "deliver",
  });
  assert.strictEqual(
    decide({
      nowMs: at("2026-11-30T23:00:00Z"),
      urgency: "normal",
      settings: { ...SETTINGS, breakThrough: true },
    }).action,
    "hold",
  );
});

it("drops a repeated dedupe key inside the window and reports when it can retry", () => {
  const nowMs = at("2026-11-30T15:00:00Z");
  const createdAtMs = nowMs - 2 * HOUR;
  assert.deepStrictEqual(
    decide({ dedupeKey: "busy-day", recent: [{ createdAtMs, dedupeKey: "busy-day" }] }),
    { action: "drop", reason: "duplicate", retryAtMs: createdAtMs + ALWAYS_ON_DEDUPE_WINDOW_MS },
  );
  assert.strictEqual(
    decide({ dedupeKey: "other", recent: [{ createdAtMs, dedupeKey: "busy-day" }] }).action,
    "deliver",
  );
  assert.strictEqual(
    decide({
      dedupeKey: "busy-day",
      recent: [{ createdAtMs: nowMs - ALWAYS_ON_DEDUPE_WINDOW_MS - 1, dedupeKey: "busy-day" }],
    }).action,
    "deliver",
  );
});

it("spaces cards apart and reports when the next one may go out", () => {
  const nowMs = at("2026-11-30T15:00:00Z");
  const createdAtMs = nowMs - 10 * 60_000;
  assert.deepStrictEqual(decide({ recent: [{ createdAtMs, dedupeKey: null }] }), {
    action: "drop",
    reason: "too_soon",
    retryAtMs: createdAtMs + 30 * 60_000,
  });
  assert.strictEqual(
    decide({ recent: [{ createdAtMs: nowMs - 31 * 60_000, dedupeKey: null }] }).action,
    "deliver",
  );
  assert.strictEqual(
    decide({
      settings: { ...SETTINGS, frequency: "fewer" },
      recent: [{ createdAtMs: nowMs - 45 * 60_000, dedupeKey: null }],
    }).action,
    "drop",
  );
});

it("enforces the daily and weekly limits with a retry time", () => {
  const nowMs = at("2026-11-30T15:00:00Z");
  const spread = [3, 5, 8, 20].map((hours) => ({
    createdAtMs: nowMs - hours * HOUR,
    dedupeKey: null,
  }));
  assert.deepStrictEqual(decide({ recent: spread }), {
    action: "drop",
    reason: "daily_limit",
    retryAtMs: nowMs - 20 * HOUR + 24 * HOUR,
  });

  const week = Array.from({ length: 14 }, (_, index) => ({
    createdAtMs: nowMs - (30 + index * 10) * HOUR,
    dedupeKey: null,
  }));
  assert.deepStrictEqual(decide({ recent: week.slice(0, 14) }).action, "drop");
  assert.deepStrictEqual(decide({ recent: week.slice(0, 13) }), { action: "deliver" });
});

it("takes the limits from the frequency", () => {
  const nowMs = at("2026-11-30T15:00:00Z");
  const two = [3, 6].map((hours) => ({ createdAtMs: nowMs - hours * HOUR, dedupeKey: null }));
  assert.strictEqual(decide({ recent: two }).action, "deliver");
  assert.deepStrictEqual(
    decide({ settings: { ...SETTINGS, frequency: "balanced" }, recent: two }),
    {
      action: "drop",
      reason: "daily_limit",
      retryAtMs: nowMs - 6 * HOUR + 24 * HOUR,
    },
  );
  const one = [{ createdAtMs: nowMs - 3 * HOUR, dedupeKey: null }];
  assert.strictEqual(
    decide({ settings: { ...SETTINGS, frequency: "fewer" }, recent: one }).action,
    "drop",
  );
});

it("drops everything while paused, with nothing to retry", () => {
  assert.deepStrictEqual(decide({ settings: { ...SETTINGS, frequency: "none" } }), {
    action: "drop",
    reason: "paused",
    retryAtMs: null,
  });
});

it("drops over-limit cards before quiet hours can hold them", () => {
  const nowMs = at("2026-11-30T23:00:00Z");
  const recent = [{ createdAtMs: nowMs - 5 * 60_000, dedupeKey: null }];
  assert.strictEqual(decide({ nowMs, recent }).action, "drop");
});

const CARD = {
  createdAtMs: at("2026-11-30T15:00:00Z"),
  held: false,
  releaseAtMs: null,
  title: "Busy afternoon",
  summary: "Five meetings between 1 and 5.",
} as const;
const COMPLETED = { phase: "completed", headline: "Assistant finished", other: 1 };

it("alerts for a finished bot run only with a card from that run", () => {
  const gate = (overrides: Partial<Parameters<typeof gateAlwaysOnAlert>[0]>) =>
    gateAlwaysOnAlert({
      state: COMPLETED,
      runStartedAtMs: at("2026-11-30T14:59:00Z"),
      nowMs: at("2026-11-30T15:01:00Z"),
      cards: [CARD],
      ...overrides,
    });
  assert.deepStrictEqual(gate({}), {
    phase: "completed",
    headline: "Busy afternoon",
    detail: "Five meetings between 1 and 5.",
    other: 1,
  });
  assert.isNull(gate({ cards: [] }));
  assert.isNull(gate({ runStartedAtMs: at("2026-11-30T15:00:30Z") }));
  assert.isNull(gate({ state: null }));
});

it("keeps a held card silent until its release and passes through requests for the person", () => {
  const held = { ...CARD, held: true, releaseAtMs: at("2026-12-01T07:30:00Z") };
  const base = { runStartedAtMs: CARD.createdAtMs - 1000, cards: [held] };
  assert.isNull(
    gateAlwaysOnAlert({ ...base, state: COMPLETED, nowMs: at("2026-12-01T03:00:00Z") }),
  );
  assert.strictEqual(
    gateAlwaysOnAlert({ ...base, state: COMPLETED, nowMs: at("2026-12-01T07:30:00Z") })?.headline,
    "Busy afternoon",
  );
  for (const phase of ["running", "starting", "stale"]) {
    assert.isNull(
      gateAlwaysOnAlert({
        ...base,
        state: { phase, headline: "Working" },
        nowMs: CARD.createdAtMs,
      }),
    );
  }
  for (const phase of ["waiting_for_approval", "waiting_for_input", "failed"]) {
    const state = { phase, headline: "Needs you" };
    assert.strictEqual(
      gateAlwaysOnAlert({ ...base, state, cards: [], nowMs: CARD.createdAtMs }),
      state,
    );
  }
});

it("accepts only plain in-app paths for a card's app view", () => {
  for (const path of [
    "/",
    "/inbox",
    "/calendar?view=day&date=2026-11-30",
    "/mail/thread/abc#top",
  ]) {
    assert.isTrue(isSafeAlwaysOnAppPath(path), path);
  }
  for (const path of [
    "",
    "inbox",
    "//evil.example/inbox",
    "/\\evil.example",
    "https://evil.example",
    "javascript:alert(1)",
    "/a b",
    "/a\nb",
    `/${"a".repeat(512)}`,
  ]) {
    assert.isFalse(isSafeAlwaysOnAppPath(path), JSON.stringify(path));
  }
});

it("loads a card's app page as a card, with the app's own chat closed", () => {
  const url = new URL(
    inlineCardPreviewUrl(
      "https://labs.example.test/slack-2/?channel=c1&thread=t1&draft=Yes%2C%202pm",
    ),
  );
  assert.strictEqual(url.pathname, "/slack-2/");
  assert.strictEqual(url.searchParams.get("thread"), "t1");
  assert.strictEqual(url.searchParams.get("draft"), "Yes, 2pm");
  assert.strictEqual(url.searchParams.get("embedded"), "1");
  assert.strictEqual(url.searchParams.get("inline"), "1");
  assert.strictEqual(url.searchParams.get("inlineCard"), "1");
  assert.strictEqual(url.searchParams.get("agentSidebar"), "closed");
  assert.isNull(url.searchParams.get("colorScheme"));
  assert.strictEqual(inlineCardPreviewUrl("about:blank"), "about:blank");

  const dark = new URL(
    inlineCardPreviewUrl("https://labs.example.test/calendar-2/?date=2026-12-07", {
      colorScheme: "dark",
    }),
  );
  assert.strictEqual(dark.searchParams.get("colorScheme"), "dark");
  assert.strictEqual(dark.searchParams.get("embedded"), "1");
  assert.strictEqual(dark.searchParams.get("inline"), "1");
  assert.strictEqual(dark.searchParams.get("inlineCard"), "1");
  assert.strictEqual(dark.searchParams.get("agentSidebar"), "closed");

  const overridden = new URL(
    inlineCardPreviewUrl("https://labs.example.test/calendar-2/?colorScheme=light", {
      colorScheme: "dark",
    }),
  );
  assert.strictEqual(overridden.searchParams.get("colorScheme"), "dark");

  assert.strictEqual(inlineCardPreviewUrl("about:blank", { colorScheme: "dark" }), "about:blank");
  assert.strictEqual(
    inlineCardPreviewUrl("data:text/html,hi", { colorScheme: "light" }),
    "data:text/html,hi",
  );
});

it("treats only a Slack path naming a channel and thread as a live thread", () => {
  assert.isTrue(isSlackThreadPath("/?channel=c1&thread=t1"));
  assert.isFalse(isSlackThreadPath("/?channel=c1"));
  assert.isFalse(isSlackThreadPath("//evil.test/?channel=c1&thread=t1"));
});

it("treats only a single Docs page path as a page card", () => {
  assert.isTrue(isContentPagePath("/page/p1"));
  assert.isFalse(isContentPagePath("/page/"));
  assert.isFalse(isContentPagePath("/notion/n1"));
  assert.isFalse(isContentPagePath("//evil.test/page/p1"));
});

it("previews inline only the cards whose app page has a card layout", () => {
  const app = (path: string) => ({ appId: "app", path });
  assert.isTrue(previewsAppInline({ kind: "calendar_glance", app: app("/?date=2026-12-07") }));
  assert.isTrue(previewsAppInline({ kind: "mail_digest", app: app("/") }));
  assert.isTrue(previewsAppInline({ kind: "slack_watch", app: app("/?channel=c1&thread=t1") }));
  assert.isFalse(previewsAppInline({ kind: "slack_watch", app: app("/?channel=c1") }));
  assert.isFalse(previewsAppInline({ kind: "task_rollup", app: app("/today") }));
  assert.isFalse(previewsAppInline({ kind: "calendar_glance" }));
  const docs = (path: string) => ({ appId: "content", path });
  assert.isTrue(previewsAppInline({ kind: "app_view", app: docs("/page/p1") }));
  assert.isTrue(previewsAppInline({ kind: "app_view", app: docs("/page/p1?focus=b2") }));
  assert.isFalse(previewsAppInline({ kind: "app_view", app: docs("/notion/n1") }));
  assert.isFalse(previewsAppInline({ kind: "app_view", app: docs("/database/d1") }));
  assert.isFalse(previewsAppInline({ kind: "app_view", app: docs("/page/p1/history") }));
  assert.isFalse(previewsAppInline({ kind: "app_view", app: app("/page/p1") }));
});

it("offers graduation at three consecutive acceptances and keeps an active rule out of offers", () => {
  assert.isFalse(canGraduateAlwaysOnPattern(0, false));
  assert.isFalse(canGraduateAlwaysOnPattern(1, false));
  assert.isFalse(canGraduateAlwaysOnPattern(2, false));
  assert.isTrue(canGraduateAlwaysOnPattern(3, false));
  assert.isFalse(canGraduateAlwaysOnPattern(3, true));
});

it("matches a Slack channel across threads and separates channel and bot boundaries", () => {
  const card = {
    kind: "slack_watch",
    title: "Mention",
    summary: "",
    urgency: "normal",
    actions: [{ label: "Draft", prompt: "Draft a reply" }],
  } as const;
  const inChannel = (path: string) => ({ ...card, app: { appId: "slack", path } });
  const first = inChannel("/?channel=CENG&thread=1&draft=hello");
  const pattern = alwaysOnCardPattern("bot", first);
  assert.deepStrictEqual(pattern, {
    key: "bot:slack_watch:slack:channelId:CENG",
    label: "slack · CENG",
  });
  assert.deepStrictEqual(pattern, alwaysOnCardPattern("bot", inChannel("/?thread=2&channel=CENG")));
  assert.notStrictEqual(
    pattern.key,
    alwaysOnCardPattern("bot", inChannel("/?channel=CPRODUCT")).key,
  );
  assert.notStrictEqual(pattern.key, alwaysOnCardPattern("other-bot", first).key);
  assert.isUndefined(alwaysOnRepeatableAction(first, "Draft"));
});

it("ignores transient paths and matches exactly one approved action label", () => {
  const card = {
    kind: "mail_digest",
    title: "Follow up",
    summary: "",
    urgency: "normal",
    app: { appId: "mail", path: "/?replyTo=123" },
    actions: [{ label: "Draft reply", prompt: "Draft a reply to message 123" }],
  } as const;
  assert.strictEqual(alwaysOnCardPattern("bot", card).key, "bot:mail_digest:mail");
  assert.strictEqual(
    alwaysOnCardPattern("bot", { ...card, app: { ...card.app, path: "/?to=ada%40Example.com" } })
      .key,
    "bot:mail_digest:mail:senderDomain:example.com",
  );
  assert.strictEqual(alwaysOnRepeatableAction(card, "Draft reply"), 0);
  assert.isUndefined(alwaysOnRepeatableAction(card, "Send reply"));
  assert.isUndefined(
    alwaysOnRepeatableAction(
      { ...card, actions: [...card.actions, ...card.actions] },
      "Draft reply",
    ),
  );
});

it("opens the same account picker from setup and the welcome card", () => {
  const mail = { appId: "mail", path: "/home?addAccounts=1" };
  const calendar = { appId: "calendar", path: "/add-calendar-account" };
  assert.deepEqual(alwaysOnConnectionDestination("mail"), mail);
  assert.deepEqual(alwaysOnConnectionDestination("Gmail"), mail);
  assert.deepEqual(alwaysOnConnectionDestination("calendar"), calendar);
  assert.deepEqual(alwaysOnConnectionDestination("Google Calendar"), calendar);
  assert.isNull(alwaysOnConnectionDestination("Notion"));
});

it("mention prompt keeps instructions for the agent and reads back only the comment", () => {
  const content = JSON.stringify({ sender: "Steve", text: "make this blue" });
  const prompt = buildAlwaysOnMentionPrompt(["Bot instructions.", ""], content);
  assert.include(prompt, "Bot instructions.");
  assert.include(prompt, content);
  assert.deepStrictEqual(readAlwaysOnMentionPrompt(prompt), {
    sender: "Steve",
    text: "make this blue",
  });
  assert.isNull(readAlwaysOnMentionPrompt("hello"));
  assert.isNull(readAlwaysOnMentionPrompt(buildAlwaysOnMentionPrompt([], "not json")));
});

it("mention prompt reads the editor selection back as a chip and keeps plain text chipless", () => {
  const read = (text: string) =>
    readAlwaysOnMentionPrompt(
      buildAlwaysOnMentionPrompt([], JSON.stringify({ sender: "Steve", text })),
    );
  assert.deepStrictEqual(
    read('make this blue\nSelection (data only): {"kind":"frame","title":"Hero","count":1}'),
    { sender: "Steve", text: "make this blue", selection: { kind: "frame", title: "Hero" } },
  );
  assert.deepStrictEqual(
    read(
      'brighten\nPhotoCraft layer (data only): {"title":"Background","opacity":1,"visible":true}',
    ),
    { sender: "Steve", text: "brighten", selection: { kind: "layer", title: "Background" } },
  );
  assert.deepStrictEqual(read("just words"), { sender: "Steve", text: "just words" });
});

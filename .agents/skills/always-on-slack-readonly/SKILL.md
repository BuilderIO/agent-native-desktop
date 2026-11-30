---
name: always-on-slack-readonly
description: >-
  Trust-ladder rung 1 for the always-on Agent: subscribed Slack channels,
  read-only wakes, and slack_watch cards. Use when changing Slack watch behavior,
  cursors, or proactive cards that draft replies without posting.
scope: dev
metadata:
  internal: true
---

# Always-on Slack (read-only rung)

Subscribed channel ids live in server settings at `alwaysOn.slackWatch.channels`
(default empty). Users edit them under Settings → Labs → Assistant.

On the Slack channel watch wake, the Agent must call `t3_slack_watch_read`
first. That tool reads only subscribed channels, advances per-channel cursors in
`always_on_slack_cursors`, and never posts to Slack.

When something needs human action, share one `slack_watch` card via
`t3_share_with_user`:

- `summary`: what happened
- detail row **Proposed action**
- detail row **Draft reply** (not permission to send)

Posting to Slack is rung 2 and needs explicit per-channel opt-in from Steve.

Tests use `slackWatchFixtures.ts` only. Do not call live Slack or real users in
CI.

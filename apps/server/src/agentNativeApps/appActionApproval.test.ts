import { describe, expect, it } from "vite-plus/test";

import { appActionAsksThePerson, appToolIsUndeclaredWrite } from "./appActionApproval.ts";

describe("appActionAsksThePerson", () => {
  it.each<[string, Record<string, unknown>, boolean]>([
    [
      "provider-api-request",
      {
        method: "POST",
        path: "/calendars/primary/events",
        query: "sendUpdates=all",
        body: '{"attendees":[{"email":"a@example.com"}]}',
      },
      true,
    ],
    ["provider-api-request", { method: "POST", path: "/calendars/primary/events" }, true],
    ["provider-api-request", { method: "PATCH", path: "/contacts/search" }, true],
    ["provider-api-request", { method: "POST", path: "/contacts/query" }, false],
    [
      "provider-api-request",
      { method: "post", url: "https://example.com/contacts/search?limit=10" },
      false,
    ],
    [
      "provider-api-request",
      { method: "POST", path: "/gmail/v1/users/me/messages/123/modify" },
      false,
    ],
    [
      "provider-api-request",
      { method: "POST", path: "/gmail/v1/users/me/messages/batchModify" },
      false,
    ],
    [
      "provider-api-request",
      { method: "POST", path: "/contacts/search", query: "sendUpdates=all" },
      true,
    ],
    [
      "provider-api-request",
      { method: "POST", path: "/contacts/query?sendNotifications=false" },
      true,
    ],
    [
      "provider-api-request",
      { method: "POST", path: "/contacts/search", body: '{"attendees":[]}' },
      true,
    ],
    [
      "provider-api-request",
      {
        method: "POST",
        path: "/gmail/v1/users/me/threads/123/modify",
        body: { nested: { sendNotifications: false } },
      },
      true,
    ],
    [
      "provider-api-request",
      { method: "POST", path: "/contacts/search", query: "next=%2Fmessages%2Fsend" },
      true,
    ],
    [
      "provider-api-request",
      { method: "POST", path: "/contacts/search", body: '{"endpoint":"/messages/send"}' },
      true,
    ],
    ["provider-api-request", { method: "POST", path: "/messages/send/search" }, true],
    ["get-provider-api-request", { method: "POST", path: "/events" }, true],
    ["send-request", { method: "GET", path: "/messages/send", body: { attendees: ["a"] } }, true],
    ["send-request", { method: "HEAD", path: "/events?sendUpdates=all" }, true],
    ["provider-api-request", { method: "PROPFIND", path: "/items" }, true],
    [
      "provider-api-request",
      { method: "POST", path: "/gmail/v1/users/me/threads/123/modify" },
      false,
    ],
    ["provider-api-request", { method: "POST", path: "/gmail/v1/users/me/messages/send" }, true],
    ["provider-api-request", { method: "DELETE", path: "/gmail/v1/users/me/messages/123" }, true],
    ["provider-api-request", { method: "POST", path: "/crm/v3/objects/contacts/search" }, false],
    ["provider-api-request", { method: "GET", path: "/messages/send" }, false],
    ["provider-api-request", { method: "HEAD", url: "https://example.com/messages/delete" }, false],
    ["provider-api-request", { method: "PATCH", endpoint: "/messages/batchDelete" }, true],
    ["provider-api-request", { method: "PUT", path: "/items/123" }, true],
    ["provider-api-request", { method: "POST" }, false],
    ...["method", "Method", "METHOD", "mEtHoD"].flatMap((method) =>
      ["path", "url", "endpoint"].flatMap((key) =>
        [key, key.toUpperCase(), key[0]!.toUpperCase() + key.slice(1)].flatMap((path) =>
          (
            [
              ["DELETE", "/events/1", true],
              ["POST", "/unknown", true],
              ["POST", "/contacts/search", false],
              ["POST", "/gmail/v1/users/me/messages/123/modify", false],
              ["POST", "/gmail/v1/users/me/threads/123/modify", false],
              ["GET", "/messages/send", false],
            ] as const
          ).map<[string, Record<string, unknown>, boolean]>(([verb, target, expected]) => [
            "provider-api-request",
            { [method]: verb, [path]: target },
            expected,
          ]),
        ),
      ),
    ),
    ...["query", "body"].flatMap((key) =>
      [key, key.toUpperCase(), key[0]!.toUpperCase() + key.slice(1)].map<
        [string, Record<string, unknown>, boolean]
      >((name) => [
        "provider-api-request",
        { Method: "POST", Path: "/contacts/search", [name]: "sendUpdates=all" },
        true,
      ]),
    ),
    ["provider-api-request", { method: "DELETE", Method: "GET", path: "/events/1" }, true],
    ["provider-api-request", { method: "GET", Method: "DELETE", path: "/events/1" }, true],
    ["provider-api-request", { method: "POST", path: "/events", Path: "/x/search" }, true],
    ["provider-api-request", { method: "POST", path: "/x/search", Path: "/events" }, true],
    ["post-comment", {}, true],
    ["add-comment", { issueId: "i1", body: "Hello" }, true],
    ["add-comment", { documentId: "d1", content: "Hello", mentions: ["a@example.com"] }, true],
    ["cancel-event", {}, true],
    ["remove-member", {}, true],
    ["publish-page", {}, true],
    [
      "manage-gmail-draft",
      { operation: { type: "create", to: ["a@example.com"], cc: ["b@example.com"] } },
      false,
    ],
    ["list-comments", {}, false],
    ["update-issue", { title: "New title" }, false],
    ["create-issue", {}, false],
    ["set-review-thread-muted", {}, false],
    ["email-contact", {}, true],
    ["update-email-settings", {}, false],
    ["draft-message", { to: ["a@example.com"] }, false],
    ["draft-email", {}, false],
    ["create-draft-message", {}, false],
    ["publish-draft", {}, true],
    ["post-draft", {}, true],
    ["email-draft", {}, true],
    ["create-draft-reply", {}, false],
    ["post-message", {}, true],
    ["notify-member", {}, true],
    ["mention-member", {}, true],
    ["revoke-access", {}, true],
    ["unshare-document", {}, true],
    ["empty-trash", {}, true],
    ["update-document", { nested: { mentions: ["a"] } }, true],
    ["update-event", { nested: { participants: ["a"] } }, true],
    ["update-document", { nested: { recipients: "a" } }, true],
    ["update-document", { nested: { recipients: { email: "a@example.com" } } }, true],
    ["update-document", { mentions: false, recipients: {}, participants: "" }, false],
    ["update-event", { nested: { sendNotifications: true } }, true],
    ["update-event", { nested: { sendNotification: "all" } }, true],
    ["update-event", { nested: { notifyAttendees: true } }, true],
    [
      "update-event",
      { sendNotifications: false, sendNotification: "", notifyAttendees: [], mentions: [] },
      false,
    ],
    ["create-draft", { to: ["a"], cc: ["b"], bcc: ["c"], emails: ["d"] }, false],
    ["manage-gmail-thread", { operation: { type: "archive", threadIds: ["t1"] } }, false],
    ["manage-gmail-thread", { operation: { type: "set-label", change: "remove" } }, false],
    [
      "manage-gmail-thread",
      { operation: { type: "snooze", until: "2026-12-01T09:00:00Z" } },
      false,
    ],
    ["manage-gmail-thread", { operation: { type: "send" } }, true],
    ["batch-update", { operations: [{ type: "set-starred" }, { type: "trash" }] }, true],
    ["invite-event-participants", {}, true],
    ["invite-organization-member", {}, true],
    ["share-resource", {}, true],
    ["send-feedback", {}, true],
    ["delete-api-key", {}, true],
    ["delete-mail-snippet", {}, true],
    ["delete-review-comment", {}, true],
    ["delete-workspace-user-group", {}, true],
    ["manage-event", { attendees: "a@example.com" }, true],
    ["manage-event", { nested: { addAttendees: ["a@example.com"] } }, true],
    ["manage-event", { operation: { sendUpdates: "all" } }, true],
    ["manage-event", { operation: { notify: true } }, true],
    ["manage-event", { type: "move", sendUpdates: "none", notify: false }, false],
    ["manage-event", { type: "delete" }, true],
    ["manage-event", { Method: "send" }, true],
    ["manage-event", { Method: "send", method: "GET" }, true],
    ["manage-event", { method: "GET", Method: "send" }, true],
    ...["type", "action", "operation", "op", "command", "method"].flatMap((key) =>
      [key, key.toUpperCase(), key[0]!.toUpperCase() + key.slice(1)].map<
        [string, Record<string, unknown>, boolean]
      >((name) => ["manage-event", { [name]: "send" }, true]),
    ),
    ["manage-gmail-thread", { operation: { type: "trash" } }, true],
    ["manage-gmail-thread", { operation: { type: "delete" } }, true],
    ["manage-gmail-thread", { operation: { type: "set-starred" } }, false],
    ["manage-gmail-draft", { operation: { type: "create" } }, false],
    ["manage-gmail-draft", { operation: { type: "update" } }, false],
    [
      "manage-event",
      { a: { b: { c: { d: { e: { f: { attendees: "a@example.com" } } } } } } },
      true,
    ],
    ["send-email", {}, true],
    ["sendDraft", { draftId: "d1" }, true],
    ["reply-to-thread", { body: "ok" }, true],
    ["create-draft", { to: ["a@example.com"], body: "send the deck" }, false],
    ["draft-reply", { threadId: "t1" }, false],
    ["delete-event", { id: "e1" }, true],
    ["update-task", { status: "done", title: "delete old branches" }, false],
    ["create-event", { title: "Sync", attendees: [] }, false],
    ["create-event", { title: "Sync", attendees: ["a@example.com"] }, true],
    ["share-document", { with: "a@example.com" }, true],
    ["ask_app", { message: "tidy my inbox" }, true],
    ["ask_app_status", { app: "mail-2", taskId: "t1" }, false],
  ])("%s %j asks: %s", (tool, args, expected) => {
    expect(appActionAsksThePerson(tool, args)).toBe(expected);
    if (expected) {
      for (const extra of [
        { method: "GET", path: "/" },
        { Method: "GET", Path: "/" },
        { method: "POST", path: "/x/search" },
        { type: "draft" },
        { draft: true },
        { operation: "archive" },
      ]) {
        expect(appActionAsksThePerson(tool, { ...extra, ...args })).toBe(true);
        expect(appActionAsksThePerson(tool, { original: args, ...extra })).toBe(true);
      }
    }
  });
  it.each([
    "get-adjacent-event-instance",
    "get-builder-credit-status",
    "get-builder-credit-usage",
    "get-builder-referral-info",
    "get-calendar-view-settings",
    "get-calendar-web-config",
    "get-chatgpt-subscription-status",
    "get-conferencing-settings",
    "get-event-series",
    "get-experience-profile",
    "get-feature-flags",
    "get-file-storage",
    "get-google-calendar-connect-offer-state",
    "get-google-calendar-connection",
    "get-inbox-density",
    "get-infrastructure-status",
    "get-lab-states",
    "get-labs",
    "get-last-used-mail-account",
    "get-launchdarkly-flags",
    "get-localization-preference",
    "get-mail-account-preferences",
    "get-mail-auto-advance",
    "get-mail-auto-bcc-settings",
    "get-mail-auto-label-settings",
    "get-mail-connection-state",
    "get-mail-inbox-progress",
    "get-mail-motion-settings",
    "get-mail-onboarding-state",
    "get-mail-quick-tips",
    "get-mail-split-config",
    "get-meeting-availability",
    "get-observability-review-app",
    "get-observability-review-summary-source",
    "get-provider-models",
    "get-resource-suggestion",
    "get-resource-suggestion-proposal-by-creation-key",
    "get-resource-version",
    "get-review-feedback",
    "get-usage-alerts",
    "get-usage-insights",
    "get-usage-metrics",
    "get-usage-run",
    "get-zoom-connection",
    "list-api-keys",
    "list-auto-archive-rules",
    "list-calendar-events",
    "list-chatgpt-subscription-accounts",
    "list-events",
    "list-feature-flags",
    "list-gmail-labels",
    "list-hold-groups",
    "list-mail-snippets",
    "list-messaging-channels",
    "list-model-providers",
    "list-observability-reviews",
    "list-organization-members",
    "list-resource-history",
    "list-resource-shares",
    "list-resource-suggestions",
    "list-resource-versions",
    "list-review-comments",
    "list-scheduling-links",
    "list-workspace-connection-scopes",
    "list-workspace-user-groups",
    "search-contacts",
    "search-events",
    "search-events-stream",
    "search-place-suggestions",
  ])("never gates read tool %s", (tool) => {
    expect(
      appActionAsksThePerson(tool, {
        attendees: "a@example.com",
        operation: { type: "delete" },
        notify: true,
      }),
    ).toBe(false);
  });
});

describe("appToolIsUndeclaredWrite", () => {
  it.each([
    ["read-only", { name: "get-thing", annotations: { readOnlyHint: true } }, false],
    [
      "read-only with destructiveHint",
      { name: "get-thing", annotations: { readOnlyHint: true, destructiveHint: true } },
      false,
    ],
    ["destructive", { name: "rename-channel", annotations: { destructiveHint: true } }, true],
    [
      "destructive with app-declared approval",
      {
        name: "rename-channel",
        annotations: { destructiveHint: true, "agent-native/declaresApproval": true },
      },
      false,
    ],
    [
      "non-destructive write",
      { name: "set-status", annotations: { readOnlyHint: false, destructiveHint: false } },
      false,
    ],
    ["unannotated routine write", { name: "create-note" }, false],
    ["unannotated read", { name: "list-notes" }, false],
    ["pane tool", { name: "navigate", annotations: { destructiveHint: true } }, false],
  ])("checks %s tools for explicit destructive approval gating", (_label, tool, expected) => {
    expect(appToolIsUndeclaredWrite([tool], tool.name)).toBe(expected);
  });

  it("ignores tools outside a known listing", () => {
    expect(appToolIsUndeclaredWrite([{ name: "get-thing" }], "not-listed")).toBe(false);
  });

  it.each(["list-notes", "read-note", "get-thing", "search-notes", "navigate", "view-screen"])(
    "allows cold read or pane tool %s when the listing is unknown",
    (tool) => {
      expect(appToolIsUndeclaredWrite(undefined, tool)).toBe(false);
    },
  );

  it.each(["rename-channel", "set-status", "create-note"])(
    "fails closed for non-read tool %s when the listing is unknown",
    (tool) => {
      expect(appToolIsUndeclaredWrite(undefined, tool)).toBe(true);
    },
  );
});

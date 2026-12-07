import type { AlwaysOnConnectionsResult, AlwaysOnServiceConnection } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgentNativeApps from "../agentNativeApps/AgentNativeApps.ts";

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const arrayField = (value: unknown, field: string): ReadonlyArray<unknown> | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const entry = (value as Record<string, unknown>)[field];
  return Array.isArray(entry) ? entry : undefined;
};

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

const accountStatus = (status: unknown): AlwaysOnServiceConnection => {
  switch (status) {
    case "connected":
    case "ready":
      return "connected";
    case "checking":
    case "pending":
      return "syncing";
    case "needs_reauth":
    case "revoked":
    case "unavailable":
    case "reconnect":
      return "reconnect";
    case "not_connected":
    case "needs_grant":
    case "selected_connection_required":
    case "disabled":
      return "not_connected";
    default:
      return "unknown";
  }
};

const readAccounts = (value: unknown, key: string): AlwaysOnServiceConnection => {
  const accounts = arrayField(value, key);
  if (accounts === undefined) return "unknown";
  const statuses = accounts.map((account) => accountStatus(field(account, "status")));
  return (
    (["connected", "syncing", "reconnect", "unknown"] as const).find((status) =>
      statuses.includes(status),
    ) ?? "not_connected"
  );
};

const ONBOARDING_PROBES = {
  mail: {
    app: "mail",
    tool: "get-mail-connection-state",
    read: (value: unknown) => readAccounts(value, "accounts"),
  },
  calendar: {
    app: "calendar",
    tool: "get-google-calendar-connection",
    read: (value: unknown) => accountStatus(field(value, "status")),
  },
  content: {
    app: "content",
    tool: "get-notion-sync-connection",
    read: (value: unknown) => accountStatus(field(value, "readiness")),
  },
  slack: {
    app: "team-chat",
    tool: "get-connection-status",
    read: (value: unknown) => readAccounts(value, "connections"),
  },
} as const;

/**
 * Read-only tools that answer "is Google linked here". Mail falls back to local labels when Gmail
 * is not linked, and those are never Gmail's system labels, so a system label proves Gmail.
 */
const PROBES = {
  mail: {
    app: "mail",
    tool: "list-labels",
    read: (value: unknown): AlwaysOnServiceConnection => {
      const labels = arrayField(value, "labels");
      if (labels === undefined) return "unknown";
      return labels.some(
        (label) =>
          typeof label === "object" &&
          label !== null &&
          (label as Record<string, unknown>).type === "system",
      )
        ? "connected"
        : "not_connected";
    },
  },
  calendar: {
    app: "calendar",
    tool: "list-google-calendars",
    read: (value: unknown): AlwaysOnServiceConnection => {
      const calendars = arrayField(value, "calendars");
      if (calendars === undefined) return "unknown";
      return calendars.length > 0 ? "connected" : "not_connected";
    },
  },
} as const;

const probe = Effect.fn("AlwaysOn.probeConnection")(
  function* (environmentId: string, service: keyof typeof ONBOARDING_PROBES, onboarding: boolean) {
    const apps = yield* AgentNativeApps.AgentNativeApps;
    const { app, tool, read } =
      !onboarding && (service === "mail" || service === "calendar")
        ? PROBES[service]
        : ONBOARDING_PROBES[service];
    const entry = apps.find(app);
    if (entry === undefined) return "unknown" as const;
    const connection = yield* apps.storedConnection(entry);
    if (Option.isNone(connection))
      return onboarding ? ("not_connected" as const) : ("unknown" as const);
    const result = yield* apps.call(
      entry,
      connection.value,
      tool,
      {},
      {
        environmentId,
        threadId: undefined,
        requestNamespace: "always-on-connections",
        providerInstanceId: undefined,
      },
    );
    if (result.isError) return "unknown" as const;
    return read(result.structured ?? parseJson(result.text));
  },
  (effect, _environmentId, service) =>
    effect.pipe(
      Effect.timeout("8 seconds"),
      Effect.catch((cause) =>
        Effect.logWarning("always-on connection probe failed", { service, cause }).pipe(
          Effect.as("unknown" as const),
        ),
      ),
    ),
);

/** Only reads app connections already authorized on this desktop. */
export const readAlwaysOnConnections = Effect.fn("AlwaysOn.readConnections")(function* (
  environmentId: string,
  onboarding = false,
) {
  if (onboarding) {
    const { mail, calendar, content, slack } = yield* Effect.all(
      {
        mail: probe(environmentId, "mail", true),
        calendar: probe(environmentId, "calendar", true),
        content: probe(environmentId, "content", true),
        slack: probe(environmentId, "slack", true),
      },
      { concurrency: 4 },
    );
    return { mail, calendar, content, slack } satisfies AlwaysOnConnectionsResult;
  }
  const [mail, calendar] = yield* Effect.all(
    [probe(environmentId, "mail", false), probe(environmentId, "calendar", false)],
    { concurrency: 2 },
  );
  return { mail, calendar } satisfies AlwaysOnConnectionsResult;
});

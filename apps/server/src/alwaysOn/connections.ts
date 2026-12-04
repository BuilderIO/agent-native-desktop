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
  function* (environmentId: string, service: keyof typeof PROBES) {
    const apps = yield* AgentNativeApps.AgentNativeApps;
    const { app, tool, read } = PROBES[service];
    const entry = apps.find(app);
    if (entry === undefined) return "unknown" as const;
    const connection = yield* apps.storedConnection(entry);
    if (Option.isNone(connection)) return "unknown" as const;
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

/** Never starts a sign-in: an app this desktop has not connected to yet reports `unknown`. */
export const readAlwaysOnConnections = Effect.fn("AlwaysOn.readConnections")(function* (
  environmentId: string,
) {
  const [mail, calendar] = yield* Effect.all(
    [probe(environmentId, "mail"), probe(environmentId, "calendar")],
    { concurrency: 2 },
  );
  return { mail, calendar } satisfies AlwaysOnConnectionsResult;
});

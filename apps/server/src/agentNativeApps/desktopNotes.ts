import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { AgentNativeApps } from "./AgentNativeApps.ts";
import type { AgentNativeAppTool } from "./AgentNativeAppClient.ts";

const request = Schema.decodeUnknownOption(
  Schema.Struct({
    appId: Schema.String.check(Schema.isPattern(/^ws-[0-9a-f]{16}:notes$/)),
    account: Schema.optionalKey(Schema.String),
    environmentId: Schema.NonEmptyString,
    action: Schema.Union([
      Schema.Struct({ name: Schema.Literal("app_list_tools") }),
      Schema.Struct({ name: Schema.Literal("list-notes"), target: Schema.String }),
      Schema.Struct({
        name: Schema.Literal("get-note"),
        target: Schema.String,
        id: Schema.NonEmptyString,
      }),
    ]),
  }),
  { onExcessProperty: "error" },
);

function ordinaryRead(tool: AgentNativeAppTool) {
  const hints = tool.annotations;
  if (
    hints?.readOnlyHint !== true ||
    hints.destructiveHint ||
    hints["agent-native/declaresApproval"]
  )
    return false;
  return ![hints, tool._meta].some(
    (flags) =>
      typeof flags === "object" &&
      flags !== null &&
      Object.entries(flags).some(
        ([key, value]) => /sensitive|destructive|requiresApproval/i.test(key) && value !== false,
      ),
  );
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const stale = { status: "stale_target" } as const;
const unavailable = { status: "unavailable" } as const;

// Only the primary Desktop process supplies the active app and account, over the inherited channel.
export const desktopNotes = Effect.fn("AgentNativeApps.desktopNotes")(function* (
  apps: AgentNativeApps["Service"],
  input: unknown,
) {
  const parsed = request(input);
  if (Option.isNone(parsed)) return unavailable;
  const { appId, account, environmentId, action } = parsed.value;
  const entry = apps.find(appId, { account });
  if (!entry || entry.app !== appId) return stale;
  const current = yield* apps.currentConnectionRevision(entry);
  if (Option.isNone(current)) return stale;
  const digest = yield* (yield* Digest.Digest).digest(
    Digest.sha256,
    new TextEncoder().encode(yield* encodeJson([environmentId, appId, current.value.revision])),
  );
  const target = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (action.name !== "app_list_tools" && action.target !== target) return stale;

  const result = yield* apps.withCurrentConnection(entry, current.value, (connection) =>
    Effect.gen(function* () {
      const { tools } = yield* apps.describe(entry, connection, { refresh: true });
      const available = ["list-notes", "get-note"].filter((name) => {
        const matches = tools.filter((t) => t.name === name);
        return matches.length === 1 && ordinaryRead(matches[0]!);
      });
      if (action.name === "app_list_tools")
        return {
          status: "ok",
          appId,
          target,
          tools: available.map((name) => ({
            name,
            readOnly: true,
            ...(name === "get-note" ? { arguments: { id: "string" } } : {}),
          })),
        };
      if (!available.includes(action.name)) return { status: "unsupported_capability" };
      const reply = yield* apps.call(
        entry,
        connection,
        action.name,
        action.name === "get-note" ? { id: action.id } : {},
        {
          environmentId,
          requestNamespace: "desktop:claude-desktop",
          threadId: undefined,
          providerInstanceId: undefined,
        },
      );
      if (reply.approval || reply.actionApproval) return { status: "needs_approval" };
      if (reply.isError) return unavailable;
      const output = { status: "ok", appId, text: reply.text, structured: reply.structured };
      // Leave room for the envelope in the inherited channel's 64 KiB frame.
      return new TextEncoder().encode(yield* encodeJson(output)).length <= 60 * 1024
        ? output
        : { status: "result_too_large" };
    }),
  );
  return Option.isSome(result) && apps.find(appId, { account })?.app === appId
    ? result.value
    : stale;
});

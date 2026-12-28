export function isModContext(record: unknown) {
  return (
    typeof record === "object" &&
    record !== null &&
    "payload" in record &&
    typeof record.payload === "object" &&
    record.payload !== null &&
    "mod" in record.payload &&
    record.payload.mod === true
  );
}

export type StoreTurnMessage = {
  readonly id: string;
  readonly role: string;
  readonly runId?: string | null | undefined;
  readonly context?: { readonly records: ReadonlyArray<unknown> } | undefined;
};

/** The one parser for a user turn that asked to install an app or mod. */
export function storeTurn(message: StoreTurnMessage) {
  if (message.role !== "user" || !message.runId) return null;
  const record = message.context?.records[0];
  if (
    typeof record !== "object" ||
    record === null ||
    !("kind" in record) ||
    record.kind !== "app-view" ||
    !isModContext(record) ||
    !("payload" in record)
  )
    return null;
  const payload = record.payload;
  if (
    !payload ||
    typeof payload !== "object" ||
    !("installAppId" in payload) ||
    typeof payload.installAppId !== "string"
  )
    return null;
  const label = "label" in record && typeof record.label === "string" ? record.label : undefined;
  const replaced = "replacedModel" in payload ? payload.replacedModel : undefined;
  const replacedModel =
    typeof replaced === "object" &&
    replaced !== null &&
    "from" in replaced &&
    typeof replaced.from === "string" &&
    "to" in replaced &&
    typeof replaced.to === "string"
      ? { from: replaced.from, to: replaced.to }
      : undefined;
  /** The turn asked for the app itself, not for a mod in it. */
  const appOnly = "installTool" in payload && payload.installTool === "agent_native_app_get";
  return { appId: payload.installAppId, label, appOnly, replacedModel };
}

export function isStoreTurn(message: StoreTurnMessage) {
  return storeTurn(message) !== null;
}

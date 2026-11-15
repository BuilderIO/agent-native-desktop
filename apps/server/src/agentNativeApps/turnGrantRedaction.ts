export function redactTurnGrant(value: unknown, grantId: string | undefined): unknown {
  if (!grantId) return value;
  if (typeof value === "string") return value.replaceAll(grantId, "[redacted]");
  if (Array.isArray(value)) return value.map((child) => redactTurnGrant(child, grantId));
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key.replaceAll(grantId, "[redacted]"),
        redactTurnGrant(child, grantId),
      ]),
    );
  return value;
}

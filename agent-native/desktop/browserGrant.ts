import type { CallerBroker, Credential } from "../runtime/core.ts";

/** Root execution has a final asynchronous caller check after work; rollback covers it too. */
export async function completeBrowserGrant(options: {
  broker: Pick<CallerBroker, "execute">;
  credential: Credential;
  approvalId: string;
  taskId: string;
  current(): boolean;
  grant(signal: AbortSignal): Promise<void>;
  rollback(): void;
}) {
  try {
    const result = await options.broker.execute(
      options.credential,
      "chrome.control",
      options.approvalId,
      async (_context, signal) => {
        if (!options.current() || signal.aborted) throw new Error("Browser control revoked");
        await options.grant(signal);
        if (!options.current() || signal.aborted) throw new Error("Browser control revoked");
        return options.taskId;
      },
    );
    if (result.status !== "ok" || !options.current()) {
      options.rollback();
      return result.status === "ok" ? { status: "revoked" as const } : result;
    }
    return result;
  } catch (error) {
    options.rollback();
    throw error;
  }
}

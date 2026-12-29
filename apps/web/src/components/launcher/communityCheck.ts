import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import { PrimaryEnvironmentHttpClient } from "~/environments/primary/httpClient";
import { runPrimaryHttp } from "~/lib/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentServerConfigsAtom } from "~/state/server";

export type ModVerdict = {
  verdict: "ok" | "warning" | "block";
  summary: string;
  concerns: string[];
};

/** Anything but a complete verdict counts as no check at all. */
export function parseVerdict(text: string): ModVerdict | undefined {
  try {
    const value = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
      verdict?: unknown;
      summary?: unknown;
      concerns?: unknown;
    };
    const { verdict, summary, concerns = [] } = value;
    if (
      (verdict !== "ok" && verdict !== "warning" && verdict !== "block") ||
      typeof summary !== "string" ||
      !Array.isArray(concerns)
    )
      return;
    return {
      verdict,
      summary: summary.slice(0, 300),
      concerns: concerns
        .filter((item): item is string => typeof item === "string")
        .slice(0, 8)
        .map((item) => item.slice(0, 300)),
    };
  } catch {
    return;
  }
}

/** The diff from an adaptation reply, or nothing when the model declined. */
export function parseFit(text: string) {
  const body = /```(?:diff)?\n([\s\S]*?)```/.exec(text)?.[1] ?? text;
  const start = body.indexOf("diff --git ");
  return start < 0 ? undefined : body.slice(start).replace(/\n*$/, "\n");
}

export type Checker = { instanceId: ProviderInstanceId; name: string };

/** Claude is the only provider that can be run with nothing in reach. */
export function modChecker(): Checker | undefined {
  const local = appAtomRegistry.get(localEnvironmentIdAtom);
  if (!local) return;
  const provider = appAtomRegistry
    .get(environmentServerConfigsAtom)
    .get(local)
    ?.providers.find(
      (entry) =>
        entry.driver === "claudeAgent" &&
        entry.enabled &&
        entry.installed &&
        entry.auth.status !== "unauthenticated",
    );
  return provider && { instanceId: provider.instanceId, name: provider.displayName || "Claude" };
}

// Consent covers one purpose for one app with one account. Sending anything else asks again.
const consentKey = (checker: Checker, app: string) =>
  "agent-native:mod-check-consent:" + checker.instanceId + ":" + app;
export const hasCheckConsent = (checker: Checker, app: string) =>
  localStorage.getItem(consentKey(checker, app)) === "1";
export const giveCheckConsent = (checker: Checker, app: string) =>
  localStorage.setItem(consentKey(checker, app), "1");

export async function askChecker(
  checker: Checker,
  purpose: "mod-check" | "mod-fit",
  text: string,
  signal: AbortSignal,
) {
  const reply = await runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap((client) =>
        client.assistants.privateReply({
          headers: {},
          payload: { editorProvider: checker.instanceId, text, purpose },
        }),
      ),
    ),
    { signal },
  );
  return reply.text;
}

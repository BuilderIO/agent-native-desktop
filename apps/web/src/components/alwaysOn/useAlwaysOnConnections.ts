import type { AlwaysOnConnectionsResult, EnvironmentId } from "@t3tools/contracts";
import { useEffect } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import type { AssistantService } from "./assistantSuggestions.logic";

// Connecting happens in an app pane beside the chat, so nothing here learns it finished: re-read
// until both are linked, while the window is visible.
const RECHECK_MS = 10_000;

/** Live Gmail and Calendar link state for the Assistant chat; null until the first read lands. */
export function useAlwaysOnConnections(
  environmentId: EnvironmentId | null,
): AlwaysOnConnectionsResult | null {
  return useAssistantConnectionQuery(environmentId).data;
}

export function useAssistantConnectionQuery(
  environmentId: EnvironmentId | null,
  onboarding = false,
) {
  const query = useEnvironmentQuery(
    environmentId === null
      ? null
      : serverEnvironment.alwaysOnConnections({
          environmentId,
          input: onboarding ? { includeOnboardingApps: true } : {},
        }),
  );
  const { data, refresh } = query;
  const settled =
    data?.mail === "connected" &&
    data.calendar === "connected" &&
    (!onboarding ||
      (data.content === "connected" && data.slack === "connected" && data.github === "connected"));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls a remote app the client cannot subscribe to
  useEffect(() => {
    if (environmentId === null || settled) return;
    const recheck = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const timer = window.setInterval(recheck, RECHECK_MS);
    window.addEventListener("focus", recheck);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", recheck);
    };
  }, [environmentId, settled, refresh]);
  return query;
}

export function connectedServices(
  connections: AlwaysOnConnectionsResult | null,
): ReadonlySet<AssistantService> {
  const services = new Set<AssistantService>();
  if (connections?.mail === "connected") services.add("mail");
  if (connections?.calendar === "connected") services.add("calendar");
  return services;
}

/** The card row a detail label speaks for, matching `alwaysOnConnectionDestination`. */
export function serviceForLabel(label: string): AssistantService | null {
  switch (label.trim().toLowerCase()) {
    case "gmail":
    case "mail":
      return "mail";
    case "calendar":
    case "google calendar":
      return "calendar";
    default:
      return null;
  }
}

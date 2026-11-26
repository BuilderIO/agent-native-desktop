import { Atom } from "effect/reactivity";
import * as Effect from "effect/Effect";
import { useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../../state/query";
import { Button } from "../../ui/button";
import { SettingsRow } from "../settingsLayout";

const companionWarningsQuery = Atom.make(
  Effect.tryPromise({
    try: async (): Promise<readonly ("files-retained" | "remote-cleanup-unconfirmed")[]> =>
      window.desktopBridge?.native.companionWarnings() ?? [],
    catch: () => "unavailable" as const,
  }),
).pipe(Atom.withLabel("agent-native:companion-warnings"));

/**
 * Per-app native settings for the Clips recorder. Self-contained so it renders with the Clips app
 * instead of in Desktop Settings (per-app settings placement, orchestrator 11/4 06:50).
 */
export function ClipsNativeSettings() {
  const gt = useGT();
  const api = window.desktopBridge?.native;
  const [error, setError] = useState<string | null>(null);
  const companionWarnings = useEnvironmentQuery(api ? companionWarningsQuery : null);

  return (
    <>
      {companionWarnings.data?.includes("files-retained") && (
        <SettingsRow
          title={gt(
            "Recording files were retained because capture cleanup could not be confirmed.",
          )}
          role="alert"
        />
      )}
      {companionWarnings.data?.includes("remote-cleanup-unconfirmed") && (
        <SettingsRow
          title={gt(
            "An interrupted recording may need cleanup in Clips. Check your private recordings.",
          )}
          role="alert"
        />
      )}
      <SettingsRow
        title={gt("Clips recorder")}
        control={
          <Button
            size="xs"
            variant="outline"
            disabled={!api}
            onClick={() => {
              void api
                ?.openClips()
                .catch(() => setError(gt("Could not open the recorder. Try again.")));
            }}
          >
            {gt("Open recorder")}
          </Button>
        }
      />
      {error && (
        <p role="alert" className="px-3 pb-3 text-xs text-destructive-foreground sm:px-4">
          {error}
        </p>
      )}
    </>
  );
}

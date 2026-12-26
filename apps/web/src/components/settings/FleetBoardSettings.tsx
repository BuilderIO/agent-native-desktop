import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type FormEvent, useId, useState } from "react";

import { fleetBoardEnvironment } from "~/state/fleetBoard";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  buildFleetBoardConnectPayload,
  formatFleetBoardStatusLabel,
  resolveFleetBoardJoinPreview,
} from "./FleetBoardSettings.logic";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function failureToast(title: string, description: string) {
  toastManager.add(stackedThreadToast({ type: "error", title, description }));
}

export function FleetBoardSettings({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
}) {
  const statusQuery = useEnvironmentQuery(
    fleetBoardEnvironment.status({ environmentId, input: {} }),
  );
  const connectBoard = useAtomCommand(fleetBoardEnvironment.connect, {
    label: "connect Fleet Board",
  });
  const disconnectBoard = useAtomCommand(fleetBoardEnvironment.disconnect, {
    label: "disconnect Fleet Board",
  });
  const updatePreferences = useAtomCommand(fleetBoardEnvironment.updatePreferences, {
    label: "update Fleet Board preferences",
  });

  const canConnect = useAtomValue(fleetBoardEnvironment.connect.permissionAtom(environmentId));
  const canDisconnect = useAtomValue(
    fleetBoardEnvironment.disconnect.permissionAtom(environmentId),
  );
  const canUpdatePreferences = useAtomValue(
    fleetBoardEnvironment.updatePreferences.permissionAtom(environmentId),
  );

  const [joinInput, setJoinInput] = useState("");
  const [actorOverride, setActorOverride] = useState("");
  const [humanOverride, setHumanOverride] = useState("");
  const [busyAction, setBusyAction] = useState<"connect" | "disconnect" | "prefs" | null>(null);

  const joinInputId = useId();
  const actorInputId = useId();
  const humanInputId = useId();

  const status = statusQuery.data;
  const preview = resolveFleetBoardJoinPreview(joinInput, actorOverride, humanOverride);

  const handleConnect = async (event: FormEvent) => {
    event.preventDefault();
    const payload = buildFleetBoardConnectPayload(joinInput, actorOverride, humanOverride);
    if (!payload) return;
    setBusyAction("connect");
    const result = await connectBoard({ environmentId, input: payload });
    setBusyAction(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      failureToast("Could not connect to Fleet Board", String(squashAtomCommandFailure(result)));
      return;
    }
    setJoinInput("");
    setActorOverride("");
    setHumanOverride("");
  };

  const handleDisconnect = async () => {
    setBusyAction("disconnect");
    const result = await disconnectBoard({ environmentId, input: {} });
    setBusyAction(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      failureToast(
        "Could not disconnect from Fleet Board",
        String(squashAtomCommandFailure(result)),
      );
    }
  };

  const handleTogglePreference = async (
    key: "shareActiveWorktreePaths" | "sharePullRequestActivity" | "allowMessages",
    value: boolean,
  ) => {
    setBusyAction("prefs");
    const result = await updatePreferences({
      environmentId,
      input: { [key]: value },
    });
    setBusyAction(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      failureToast(
        "Could not update Fleet Board settings",
        String(squashAtomCommandFailure(result)),
      );
    }
  };

  const title = environmentLabel === null ? "Fleet Board" : `Fleet Board · ${environmentLabel}`;

  return (
    <SettingsSection id="fleet-board" title={title}>
      {statusQuery.error ? (
        <SettingsRow title="Could not load Fleet Board status" description={statusQuery.error} />
      ) : !status ? (
        <SettingsRow title="Loading Fleet Board status…" role="status" />
      ) : status.state === "disconnected" ? (
        <div className={ITEM_ROW_CLASSNAME}>
          <form onSubmit={(event) => void handleConnect(event)} className="w-full space-y-3">
            <div className="space-y-1">
              <h3 className="text-sm font-medium text-foreground">Connect to Fleet Board</h3>
              <p className="text-xs text-muted-foreground">
                Paste the 1-line{" "}
                <code className="font-mono text-foreground">
                  board join &lt;url&gt; &lt;token&gt;
                </code>{" "}
                command from <code className="font-mono text-foreground">/agents</code> to stream
                live provenance, voluntary leases, and milestone chips.
              </p>
            </div>
            <div className="space-y-2">
              <label htmlFor={joinInputId} className="sr-only">
                Fleet Board join command
              </label>
              <Input
                id={joinInputId}
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="board join https://fleet.example.com <token>"
                value={joinInput}
                disabled={!canConnect || busyAction !== null}
                onChange={(event) => setJoinInput(event.target.value)}
              />
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor={actorInputId} className="text-xs text-muted-foreground">
                    Actor name (optional)
                  </label>
                  <Input
                    id={actorInputId}
                    placeholder={preview.actorName ?? "claude-code"}
                    value={actorOverride}
                    disabled={!canConnect || busyAction !== null}
                    onChange={(event) => setActorOverride(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor={humanInputId} className="text-xs text-muted-foreground">
                    Human owner (optional)
                  </label>
                  <Input
                    id={humanInputId}
                    placeholder={preview.humanName ?? "Your name"}
                    value={humanOverride}
                    disabled={!canConnect || busyAction !== null}
                    onChange={(event) => setHumanOverride(event.target.value)}
                  />
                </div>
              </div>
            </div>
            {preview.error ? (
              <p className="text-xs text-destructive">{preview.error}</p>
            ) : preview.valid && preview.boardHost ? (
              <p className="text-xs text-muted-foreground">
                Ready to join{" "}
                <span className="font-medium text-foreground">{preview.boardHost}</span>
                {preview.provenancePreview ? ` as ${preview.provenancePreview}` : ""}
              </p>
            ) : null}
            <div className="flex items-center justify-end">
              <Button
                type="submit"
                size="xs"
                disabled={!canConnect || !preview.valid || busyAction !== null}
              >
                {busyAction === "connect" ? "Connecting…" : "Connect"}
              </Button>
            </div>
          </form>
        </div>
      ) : (
        <>
          <div className={ITEM_ROW_CLASSNAME}>
            <div className={ITEM_ROW_INNER_CLASSNAME}>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex min-h-5 items-center gap-1.5">
                  <ConnectionStatusDot
                    tooltipText={formatFleetBoardStatusLabel(status)}
                    dotClassName={status.state === "connected" ? "bg-success" : "bg-destructive"}
                    pingClassName={null}
                  />
                  <h3 className="text-sm font-medium text-foreground">
                    {formatFleetBoardStatusLabel(status)}
                  </h3>
                </div>
                <p className="truncate text-xs text-muted-foreground">
                  {status.boardUrl}
                  {status.host ? ` · ${status.host}` : ""}
                </p>
                {status.lastError ? (
                  <p className="text-xs text-destructive">{status.lastError}</p>
                ) : null}
              </div>
              {canDisconnect ? (
                <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={busyAction !== null}
                    onClick={() => void handleDisconnect()}
                  >
                    {busyAction === "disconnect" ? "Disconnecting…" : "Disconnect"}
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
          <SettingsRow
            title="Share active worktree paths"
            description="Include active worktree and owned file paths in Fleet Board presence heartbeats."
          >
            <Switch
              checked={status.preferences.shareActiveWorktreePaths}
              disabled={!canUpdatePreferences || busyAction !== null}
              onCheckedChange={(checked) =>
                void handleTogglePreference("shareActiveWorktreePaths", checked)
              }
            />
          </SettingsRow>
          <SettingsRow
            title="Share PR and milestone activity"
            description="Publish concise pull request and milestone chips to linked Fleet Board threads."
          >
            <Switch
              checked={status.preferences.sharePullRequestActivity}
              disabled={!canUpdatePreferences || busyAction !== null}
              onCheckedChange={(checked) =>
                void handleTogglePreference("sharePullRequestActivity", checked)
              }
            />
          </SettingsRow>
          <SettingsRow title="Let this board message my agents">
            <Switch
              aria-label="Let this board message my agents"
              checked={status.preferences.messagesAllowedSince !== null}
              disabled={!canUpdatePreferences || busyAction !== null}
              onCheckedChange={(checked) => void handleTogglePreference("allowMessages", checked)}
            />
          </SettingsRow>
        </>
      )}
    </SettingsSection>
  );
}

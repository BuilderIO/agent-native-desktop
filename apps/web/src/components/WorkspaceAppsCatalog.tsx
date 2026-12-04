import {
  AppCatalog,
  AppsLauncher,
  LABS_WORKSPACE_ID,
  WorkspaceConnectionError,
  appPinKey,
  connectWorkspace,
  discoverWorkspace,
  getConnectedWorkspaces,
  getPinnedAppKeys,
  removeConnectedWorkspace,
  subscribeWorkspacePreferences,
  syncHostedWorkspaces,
  togglePinnedApp,
  workspaceAppEntries,
  type AppCatalogProps,
  type AppsLauncherProps,
  type ShellAppEntry,
} from "@agent-native/shell";
import { IconDots, IconPin, IconPinnedOff, IconPlus, IconUnlink } from "@tabler/icons-react";
import { useGT } from "gt-react";
import { useId, useState, useSyncExternalStore } from "react";
import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";

async function connectHostedWorkspace(input: string) {
  const workspace = await discoverWorkspace(input);
  connectWorkspace(workspace);
  try {
    await syncHostedWorkspaces();
  } catch (cause) {
    removeConnectedWorkspace(workspace.origin);
    throw cause;
  }
  return workspace;
}

export function ConnectWorkspaceDialog({ onOpen }: { onOpen: (entry: ShellAppEntry) => void }) {
  const gt = useGT();
  const inputId = useId();
  const errorId = useId();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connect = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const workspace = await connectHostedWorkspace(url);
      const dispatch = workspaceAppEntries().find(
        (entry) => entry.workspaceId === workspace.workspaceId && entry.appId === "dispatch",
      );
      if (dispatch) onOpen(dispatch);
      setOpen(false);
      setUrl("");
    } catch (cause) {
      const code = cause instanceof WorkspaceConnectionError ? cause.code : undefined;
      setError(
        code === "invalid-url"
          ? gt("Enter a valid workspace URL.")
          : code === "duplicate"
            ? gt("This workspace is already connected.")
            : code === "built-in"
              ? gt("Labs is already connected.")
              : code === "not-workspace"
                ? gt("This URL is not an Agent-Native workspace.")
                : code === "unreachable"
                  ? gt("Could not reach this workspace. Check the URL and try again.")
                  : gt("Could not connect this workspace. Try again."),
      );
    }
    setBusy(false);
  };

  return (
    <>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={gt("Connect workspace")}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        <IconPlus aria-hidden="true" />
      </Button>
      <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <DialogPopup showCloseButton={false} aria-describedby={error ? errorId : undefined}>
          <DialogTitle className="sr-only">{gt("Connect workspace")}</DialogTitle>
          <form
            className="space-y-3 p-5"
            onSubmit={(event) => {
              event.preventDefault();
              void connect();
            }}
          >
            <label htmlFor={inputId} className="block text-sm font-medium">
              {gt("Workspace URL")}
            </label>
            <Input
              id={inputId}
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder={gt("workspace.example.com")}
              type="text"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="url"
              aria-invalid={error !== null}
              aria-describedby={error ? errorId : undefined}
              disabled={busy}
            />
            {error ? (
              <p id={errorId} role="alert" className="text-sm text-destructive-foreground">
                {error}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
                {gt("Cancel")}
              </Button>
              <Button type="submit" disabled={busy || !url.trim()}>
                {busy ? gt("Connecting…") : gt("Connect")}
              </Button>
            </div>
          </form>
        </DialogPopup>
      </Dialog>
    </>
  );
}

export function WorkspaceAppsCatalog({
  renderAction,
  ...props
}: Omit<AppCatalogProps, "headerAction" | "isPinned" | "pinnedLabel" | "renderWorkspaceAction">) {
  const gt = useGT();
  const pins = useSyncExternalStore(
    subscribeWorkspacePreferences,
    getPinnedAppKeys,
    getPinnedAppKeys,
  );
  const workspaces = useSyncExternalStore(
    subscribeWorkspacePreferences,
    getConnectedWorkspaces,
    getConnectedWorkspaces,
  );
  const [removing, setRemoving] = useState<string | null>(null);
  const visibleEntries = props.entries.filter((entry) => entry.appId !== "browser");

  const remove = async (origin: string) => {
    setRemoving(origin);
    try {
      await syncHostedWorkspaces(workspaces.filter((workspace) => workspace.origin !== origin));
      removeConnectedWorkspace(origin);
    } catch {
      toastManager.add({
        type: "error",
        title: gt("Could not update workspace connections. Try again."),
      });
    }
    setRemoving(null);
  };

  return (
    <AppCatalog
      {...props}
      entries={visibleEntries}
      headerAction={<ConnectWorkspaceDialog onOpen={props.onOpen} />}
      isPinned={(entry) => pins.includes(appPinKey(entry))}
      pinnedLabel={gt("Pinned")}
      renderWorkspaceAction={(workspaceId) => {
        const workspace = workspaces.find((candidate) => candidate.workspaceId === workspaceId);
        return workspace ? (
          <Menu>
            <MenuTrigger
              render={
                <Button variant="ghost" size="icon-micro" aria-label={gt("Workspace menu")} />
              }
            >
              <IconDots aria-hidden="true" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem
                variant="destructive"
                disabled={removing === workspace.origin}
                onClick={() => void remove(workspace.origin)}
              >
                <IconUnlink aria-hidden="true" />
                {gt("Disconnect workspace")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null;
      }}
      renderAction={(entry) => {
        const pinned = pins.includes(appPinKey(entry));
        const label = pinned ? gt("Unpin app") : gt("Pin app");
        return (
          <>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={label}
              aria-pressed={pinned}
              title={label}
              onClick={() => togglePinnedApp(entry)}
            >
              {pinned ? <IconPinnedOff aria-hidden="true" /> : <IconPin aria-hidden="true" />}
            </Button>
            {entry.workspaceId === LABS_WORKSPACE_ID ? renderAction?.(entry) : null}
          </>
        );
      }}
    />
  );
}

export function WorkspaceAppsLauncher(props: AppsLauncherProps) {
  const gt = useGT();
  const pins = useSyncExternalStore(
    subscribeWorkspacePreferences,
    getPinnedAppKeys,
    getPinnedAppKeys,
  );
  return (
    <AppsLauncher
      {...props}
      entries={props.entries.filter((entry) => entry.appId !== "browser")}
      pinnedLabel={gt("Pinned")}
      isPinned={(entry) => pins.includes(appPinKey(entry))}
    />
  );
}

import { Dialog } from "@base-ui/react/dialog";
import {
  ShellIcon,
  WorkspaceConnectionError,
  connectWorkspace,
  discoverWorkspace,
  removeConnectedWorkspace,
  syncHostedWorkspaces,
  type ConnectedWorkspace,
} from "@agent-native/shell";
import { IconWorld } from "@tabler/icons-react";
import { useGT } from "gt-react";
import { useId, useState } from "react";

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

/**
 * "Connect a workspace" (ENG-14728): paste a workspace address to add its apps. Shared by the
 * sidebar's Apps menu, Settings › Connections and the home grid; the caller owns `open`.
 */
export function ConnectWorkspaceDialog({
  open,
  onOpenChange,
  onConnected,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConnected?: (workspace: ConnectedWorkspace) => void;
}) {
  const gt = useGT();
  const inputId = useId();
  const errorId = useId();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = (next: boolean) => {
    if (busy) return;
    if (!next) {
      setUrl("");
      setError(null);
    }
    onOpenChange(next);
  };

  const connect = async () => {
    if (busy || !url.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const workspace = await connectHostedWorkspace(url);
      setBusy(false);
      setUrl("");
      onOpenChange(false);
      toastManager.add({
        type: "success",
        title: gt("Connected {workspace}", { workspace: workspace.displayName }),
      });
      onConnected?.(workspace);
      return;
    } catch (cause) {
      const code = cause instanceof WorkspaceConnectionError ? cause.code : undefined;
      setError(
        code === "duplicate"
          ? gt("This workspace is already connected.")
          : code === "built-in"
            ? gt("Labs is already connected.")
            : code === "not-workspace"
              ? gt("This URL is not an Agent-Native workspace.")
              : code === "invalid-url" || code === "unreachable"
                ? gt("Could not reach this workspace. Check the URL and try again.")
                : gt("Could not connect this workspace. Try again."),
      );
    }
    setBusy(false);
  };

  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Portal>
        <Dialog.Backdrop className="dialog-backdrop" data-motion="default" />
        <Dialog.Popup
          className="dialog-popup"
          data-motion="default"
          aria-describedby={error ? errorId : undefined}
        >
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void connect();
            }}
          >
            <div className="dialog-header">
              <Dialog.Title className="dialog-title">
                <span className="inline-flex items-center gap-2">
                  <ShellIcon icon={IconWorld} className="text-muted-foreground" />
                  {gt("Connect a workspace")}
                </span>
              </Dialog.Title>
              <Dialog.Description className="dialog-description">
                {gt(
                  "Paste the address of an Agent-Native workspace to add its apps to your sidebar.",
                )}
              </Dialog.Description>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={inputId} className="text-xs text-muted-foreground">
                {gt("Workspace URL")}
              </label>
              <div className="input" data-size="md" data-variant="surface">
                <input
                  id={inputId}
                  className="input-control"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder={gt("workspace.example.com")}
                  type="text"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="url"
                  autoFocus
                  aria-invalid={error !== null}
                  aria-describedby={error ? errorId : undefined}
                  disabled={busy}
                />
              </div>
              {error ? (
                <p id={errorId} role="alert" className="text-xs text-destructive-foreground">
                  {error}
                </p>
              ) : null}
            </div>
            <div className="dialog-footer">
              <button
                type="button"
                className="button"
                data-variant="ghost"
                data-color="gray"
                data-size="md"
                disabled={busy}
                onClick={() => close(false)}
              >
                {gt("Cancel")}
              </button>
              <button
                type="submit"
                className="button"
                data-variant="solid"
                data-color="accent"
                data-size="md"
                disabled={busy || !url.trim()}
              >
                {busy ? gt("Connecting…") : gt("Connect")}
              </button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

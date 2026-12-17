import { useGT } from "gt-react";
import { EllipsisIcon, EyeIcon, PanelLeftIcon, RotateCcwIcon, SaveIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { setEditor, toggleEditorChat, useLibrary } from "./library";
import { localWebEdit, localWebEditWorkspace, type LocalWebEditState } from "./localWebClient";
import { useSourceChat } from "./useSourceChat";

// Change a local web app from a prompt. The agent edits files in its own folder, and the app only
// shows them after the person previews them. Save keeps them and undo brings the last save back.
export function LocalWebEditMenu({
  appId,
  name,
  visible,
  actionsHost,
  reload,
}: {
  readonly appId: string;
  readonly name: string;
  readonly visible: boolean;
  readonly actionsHost: HTMLDivElement | null;
  readonly reload: () => Promise<void>;
}) {
  const gt = useGT();
  const chat = useSourceChat();
  const { active, sideChat } = useLibrary();
  const attached = active === appId && sideChat;
  const [state, setState] = useState<LocalWebEditState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the app's saved change state from the desktop host when its tab is shown.
  useEffect(() => {
    if (!visible) return;
    let live = true;
    void localWebEdit(appId, "Status").then(
      (next) => live && setState(next),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [appId, visible]);

  async function run(work: () => Promise<void>, failure: string) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await work();
    } catch {
      setError(failure);
    }
    setBusy(false);
  }

  async function edit() {
    if (attached) return toggleEditorChat();
    const { workspace, prompt } = await localWebEditWorkspace(appId);
    await chat(workspace, prompt);
    setEditor(appId, true);
  }

  // Keep the same tab until the change is on the host, then reopen it so the app shows the result.
  function step(kind: "Preview" | "Keep" | "Discard" | "Rollback", failure: string) {
    return run(async () => {
      if (
        kind === "Discard" &&
        !(await requestConfirmDialog(gt("Discard changes and restore the saved app?"), {
          variant: "destructive",
        }))
      )
        return;
      if (
        kind === "Rollback" &&
        !(await requestConfirmDialog(gt("Restore the previous version of {name}?", { name }), {
          variant: "destructive",
        }))
      )
        return;
      setState(await localWebEdit(appId, kind));
      if (kind !== "Keep") await reload();
    }, failure);
  }

  const idle = !state?.changed && !state?.previewing;
  return (
    visible &&
    actionsHost &&
    createPortal(
      <>
        {error ? (
          <p role="alert" className="px-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <Menu
          onOpenChange={(open) => {
            if (open) void localWebEdit(appId, "Status").then(setState, () => {});
          }}
        >
          <MenuTrigger
            disabled={busy}
            render={<Button size="icon-sm" variant="ghost" aria-label={gt("App options")} />}
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end" width="content">
            <MenuItem onClick={() => void run(edit, gt("Could not open the app workspace."))}>
              <PanelLeftIcon />
              {attached ? gt("Hide chat") : gt("Edit with agent")}
            </MenuItem>
            <MenuItem
              disabled={!state?.changed}
              onClick={() =>
                void step(
                  "Preview",
                  gt("Couldn’t finish this step. Try again or review your changes."),
                )
              }
            >
              <EyeIcon />
              {gt("Preview")}
            </MenuItem>
            <MenuItem
              disabled={!state?.previewing || state.changed}
              onClick={() =>
                void step("Keep", gt("Could not save this version. Preview your changes again."))
              }
            >
              <SaveIcon />
              {gt("Save changes")}
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              disabled={idle}
              onClick={() =>
                void step(
                  "Discard",
                  gt("Couldn’t finish this step. Try again or review your changes."),
                )
              }
            >
              <RotateCcwIcon />
              {gt("Discard changes")}
            </MenuItem>
            <MenuItem
              disabled={!state?.canUndo || !idle}
              onClick={() =>
                void step(
                  "Rollback",
                  gt("Save or discard your changes before restoring the previous version."),
                )
              }
            >
              <RotateCcwIcon />
              {gt("Undo last save")}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </>,
      actionsHost,
    )
  );
}

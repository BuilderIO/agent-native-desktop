import { useGT } from "gt-react";
import { EllipsisIcon, PanelLeftIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { setEditor, toggleEditorChat, useLibrary } from "./library";
import { localWebEdit, localWebEditWorkspace, type LocalWebEditState } from "./localWebClient";
import { useSourceChat } from "./useSourceChat";

// Change a local web app from a prompt. The agent edits files in its own folder and the app applies
// them when the turn ends. Discard drops edits that are not applied, and undo brings the last save back.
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
    // The agent's finished edits are applied by the same source-chat steps as every edited app.
    await chat(workspace, prompt);
    setEditor(appId, true, { source: workspace });
  }

  function step(kind: "Discard" | "Rollback", failure: string) {
    return run(async () => {
      const question =
        kind === "Discard"
          ? gt("Discard changes and restore the saved app?")
          : gt("Restore the previous version of {name}?", { name });
      if (!(await requestConfirmDialog(question, { variant: "destructive" }))) return;
      setState(await localWebEdit(appId, kind));
      // A restored version changes what the app shows. Discarded edits were never shown.
      if (kind === "Rollback") await reload();
    }, failure);
  }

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
            <MenuSeparator />
            <MenuItem
              disabled={!state?.changed}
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
              disabled={!state?.canUndo || state.changed}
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

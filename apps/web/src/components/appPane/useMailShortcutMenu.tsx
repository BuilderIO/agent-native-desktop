import { ShellIcon, workspaceMailShortcut, type ShellAppEntry } from "@agent-native/shell";
import { Menu } from "@base-ui/react/menu";
import { IconBookmark, IconBookmarkMinus, IconMail } from "@tabler/icons-react";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

export function useMailShortcutMenu(entry: ShellAppEntry) {
  const gt = useGT();
  const [shortcut, setShortcut] = useState<Awaited<ReturnType<typeof workspaceMailShortcut>>>();
  const [busy, setBusy] = useState(false);

  const request = useRef(0);
  if (entry.appId !== "mail" || entry.catalogId !== "mail-2") return null;

  function onOpenChange(open: boolean) {
    const id = ++request.current;
    setShortcut(undefined);
    setBusy(false);
    if (open) {
      void workspaceMailShortcut(entry, "read")
        .catch(() => null)
        .then((value) => {
          if (id === request.current) setShortcut(value);
        });
    }
  }

  async function run(action: "save" | "open" | "remove") {
    if (busy || !shortcut) return;
    const id = ++request.current;
    setBusy(true);
    const next = await workspaceMailShortcut(entry, action, shortcut.scope).catch(() => null);
    if (id !== request.current) return;
    setShortcut(next);
    setBusy(false);
  }

  return {
    onOpenChange,
    items: (
      <>
        <Menu.Item
          className="menu-item"
          disabled={busy || !shortcut}
          closeOnClick={shortcut?.saved === true}
          onClick={() => void run(shortcut?.saved ? "open" : "save")}
        >
          <span className="menu-item-leading">
            <ShellIcon icon={shortcut?.saved ? IconMail : IconBookmark} />
          </span>
          {shortcut === undefined
            ? gt("Checking mailbox…")
            : shortcut === null
              ? gt("Unread shortcut unavailable")
              : shortcut?.saved
                ? gt("Open unread mail")
                : gt("Save unread mail shortcut")}
          <span className="ml-auto pl-2 text-xs text-muted-foreground">{gt("Preview")}</span>
        </Menu.Item>
        {shortcut?.saved ? (
          <Menu.Item
            className="menu-item"
            disabled={busy}
            closeOnClick={false}
            onClick={() => void run("remove")}
          >
            <span className="menu-item-leading">
              <ShellIcon icon={IconBookmarkMinus} />
            </span>
            {gt("Remove unread mail shortcut")}
          </Menu.Item>
        ) : null}
      </>
    ),
  };
}

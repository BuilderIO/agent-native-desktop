import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { MessageSquareIcon } from "lucide-react";
import { MenuItem } from "../ui/menu";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { useBackgroundAction, openBackgroundAction } from "./backgroundAction";

export function BackgroundChat({
  menu,
  ...target
}: Parameters<typeof useBackgroundAction>[0] & { menu?: boolean }) {
  const gt = useGT();
  const router = useRouter();
  const prior = useBackgroundAction(target);
  if (!prior) return null;
  async function open() {
    if (!(await openBackgroundAction(target, router).catch(() => false)))
      toastManager.add({ type: "error", title: gt("Couldn’t open this chat.") });
  }
  if (menu)
    return (
      <MenuItem onClick={() => void open()}>
        <MessageSquareIcon />
        {gt("Open chat")}
      </MenuItem>
    );
  return (
    <Button variant="outline" size="sm" onClick={() => void open()}>
      {target.action === "restore" ? gt("View restore chat") : gt("Open chat")}
    </Button>
  );
}

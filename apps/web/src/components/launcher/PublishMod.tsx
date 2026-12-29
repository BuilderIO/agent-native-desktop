import { useRouter } from "@tanstack/react-router";
import { trackPublishIntent } from "~/lib/publishIntent";
import { useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { formatLauncherError } from "./launcherError";
import { publicationTurn } from "./publicationChat";

export function PublishMod({
  id,
  workspace,
  digest,
  entry,
  onStart,
}: {
  id: string;
  workspace?: string;
  digest: string;
  entry: "mod_history" | "mod_draft_review";
  onStart?: () => void;
}) {
  const gt = useGT();
  const router = useRouter({ warn: false });
  const [busy, setBusy] = useState(false);
  async function prepare(button: HTMLButtonElement) {
    if (busy) return;
    trackPublishIntent("mod", entry);
    setBusy(true);
    onStart?.();
    try {
      await publicationTurn(
        id,
        workspace,
        button,
        gt`Publish mod`,
        () =>
          [
            "First use app_open_publish_mod with " +
              JSON.stringify({ app: id }) +
              " to check the local listing.",
            "Read .agent-native-mod-guide.md in the returned workspace. Start with only the saved change with history sha256 " +
              digest +
              ".",
            "If it is missing or ambiguous ask first. If validation shows a dependency, name the required edits and ask before combining them. If agreed, keep the selected change and add only the agreed entries to listing.json, then validate again. Keep unrelated changes and unsaved edits out. Use only synthetic screenshots, never personal data.",
            "Validate with app_open_publish_mod again and briefly explain the next step. Do not commit, upload, submit or publish.",
          ].join(" "),
        undefined,
        digest,
        router,
      );
    } catch (error) {
      toastManager.add({
        type: "error",
        title: formatLauncherError(error, gt`Could not load the listing.`),
      });
    }
    setBusy(false);
  }
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={(event) => void prepare(event.currentTarget)}
    >
      {busy && <Spinner />}
      {gt`Publish mod`}
    </Button>
  );
}

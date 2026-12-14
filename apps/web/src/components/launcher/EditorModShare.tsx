import { useGT } from "gt-react";
import { ShareIcon } from "lucide-react";
import { Button } from "../ui/button";

/** First line is the draft title. The mod guide and the proposal folder carry the format. */
export const modPublish = {
  prompt: (appName: string) =>
    `Publish my change · ${appName}\n\nI want to publish my last kept change to the Mod Store. Read .agent-native-mod-guide.md, then prepare the listing in .agent-native-proposal/ as it describes. Publish only the change I kept, not any unsaved edits. If anything is unclear, such as what to call it, what it does or which part of my change belongs in it, ask me before you generate. Do not commit, publish or deploy.`,
};

export function EditorModShare({ disabled, onShare }: { disabled: boolean; onShare: () => void }) {
  const gt = useGT();
  return (
    <Button size="compact" variant="outline" disabled={disabled} onClick={onShare}>
      <ShareIcon />
      {gt("Share mod")}
    </Button>
  );
}

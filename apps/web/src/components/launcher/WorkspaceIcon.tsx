import { AppMark, LABS_WORKSPACE_ID, type ShellAppEntry } from "@agent-native/shell";
import analytics from "./icons/workspace/analytics.svg";
import brain from "./icons/workspace/brain.svg";
import calendar from "./icons/workspace/calendar.svg";
import clips from "./icons/workspace/clips.svg";
import decks from "./icons/workspace/decks.svg";
import design from "./icons/workspace/design.svg";
import dictation from "./icons/workspace/dictation.svg";
import docs from "./icons/workspace/docs.svg";
import forms from "./icons/workspace/forms.svg";
import mail from "./icons/workspace/mail.svg";
import meetings from "./icons/workspace/meetings.svg";
import merge from "./icons/workspace/merge.svg";
import tasks from "./icons/workspace/tasks.svg";
import teamChat from "./icons/workspace/team-chat.svg";

const labsArtwork = new Map([
  ["analytics-2", analytics],
  ["brain-2", brain],
  ["calendar-2", calendar],
  ["clips", clips],
  ["content-2", docs],
  ["decks-2", decks],
  ["design", design],
  ["forms-2", forms],
  ["mail-2", mail],
  ["meeting-notes-2", meetings],
  ["merge-2", merge],
  ["slack-2", teamChat],
  ["tasks-2", tasks],
  ["voice-2", dictation],
]);

export function WorkspaceIcon({
  entry,
  small,
}: {
  readonly entry: ShellAppEntry;
  readonly small: boolean;
}) {
  const size = small ? 22 : 44;
  const artwork =
    entry.workspaceId === LABS_WORKSPACE_ID && entry.catalogId
      ? labsArtwork.get(entry.catalogId)
      : undefined;

  return artwork ? (
    <img alt="" src={artwork} width={size} height={size} className="shrink-0 object-contain" />
  ) : (
    <AppMark entry={entry} size={size} />
  );
}

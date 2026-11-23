import {
  AppIcon,
  openWorkspaceApp,
  reportWorkspaceAppError,
  showWorkspaceAppBesideChat,
  useWorkspaceAppEntries,
} from "@agent-native/shell";
import { AppWindowIcon } from "lucide-react";
import { resolveAppViewChipTarget } from "../../lib/appViewContext";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { ContextChipShell } from "../contextChipParts";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function AppViewChipButton(props: {
  record: unknown;
  label: string;
  copyMarkdown?: string;
  fallbackUnresolved?: boolean;
}) {
  const entries = useWorkspaceAppEntries();
  const target = resolveAppViewChipTarget(props.record, props.label, entries);
  if (!target) {
    if (!props.fallbackUnresolved) return null;
    return (
      <ContextChipShell
        icon={<AppWindowIcon />}
        label={props.label}
        aria-label={`App, ${props.label}`}
        data-markdown-copy={props.copyMarkdown}
        tooltip="The agent was shown what you had open in this app."
      />
    );
  }
  const { entry, url } = target;
  const displayLabel = props.label.trim().length > 0 ? props.label : entry.displayName;
  const open = async () => {
    try {
      // A page the app no longer accepts falls back to the app's home.
      if (!(await showWorkspaceAppBesideChat(entry, url))) await openWorkspaceApp(entry, "panel");
    } catch (cause) {
      reportWorkspaceAppError(
        cause instanceof Error && cause.message.length > 0
          ? cause.message
          : `Could not open ${entry.displayName}.`,
      );
    }
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            render={<button type="button" />}
            aria-label={`Open ${entry.displayName}`}
            data-markdown-copy={props.copyMarkdown}
            onClick={() => void open()}
          >
            <AppIcon entry={entry} />
            <ContextChipLabel>{displayLabel}</ContextChipLabel>
          </ContextChip>
        }
      />
      <TooltipPopup side="top">Open {entry.displayName}</TooltipPopup>
    </Tooltip>
  );
}

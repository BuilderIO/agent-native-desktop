import { IconMicrophone2 } from "@tabler/icons-react";
import { ShortcutKeycaps } from "./ShortcutKeycaps.tsx";

// Current Clips app BottomHint (app.tsx 6664): the Dictate hint the popover renders in its
// bottom row while voice dictation is enabled.
export function BottomHint({ label, shortcut }: { label: string; shortcut: string }) {
  return (
    <div
      className="bottom-btn bottom-btn-hint"
      role="note"
      aria-label={`Press ${shortcut} to dictate`}
    >
      <span className="bottom-icon" aria-hidden="true">
        <IconMicrophone2 size={18} stroke={1.75} />
      </span>
      <span className="bottom-label">{label}</span>
      <ShortcutKeycaps shortcut={shortcut} />
    </div>
  );
}

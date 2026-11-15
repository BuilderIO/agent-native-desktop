import { IconInfoCircle } from "@tabler/icons-react";

// Current Clips app LocalRecordingModeBanner (app.tsx 5774): an info row shown while
// localRecordingMode is not "off".
export function LocalRecordingModeBanner({ mode }: { mode: "composed" | "separate" }) {
  return (
    <div className="local-recording-banner">
      <IconInfoCircle size={16} stroke={1.8} aria-hidden />
      <span>
        {mode === "separate" ? "Local desktop + camera files" : "Local composed video"} is on. Clips
        will save to Movies/Clips and skip upload.
      </span>
    </div>
  );
}

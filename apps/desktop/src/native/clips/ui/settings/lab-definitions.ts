// Display metadata for the Clips labs, ported from the current Clips app's
// templates/clips/shared/labs.ts (CLIPS_LABS). The workspaces backend only returns the
// enabled state per key, so the source pairs that state map with these local names; the
// port must do the same or the Labs pane renders raw keys like "clips.video-editing".
export interface LabDefinition {
  key: string;
  displayName: string;
  description: string;
}

export const LAB_DEFINITIONS: readonly LabDefinition[] = [
  {
    key: "clips.video-editing",
    displayName: "Video editing",
    description: "Try the new video editor.",
  },
  {
    key: "clips.meetings",
    displayName: "Meetings and transcription",
    description: "Try automatic meeting capture and transcription.",
  },
  {
    key: "clips.wisprflow",
    displayName: "Voice dictation",
    description: "Show or hide voice dictation in Clips Desktop.",
  },
  {
    key: "clips.resilient-recording",
    displayName: "Resilient recording",
    description: "Try faster recording uploads and improved recovery after interruptions.",
  },
  {
    key: "clips.lookback-context",
    displayName: "Include earlier screen time",
    description:
      "Attach up to five minutes of screen time from before a recording as passive context.",
  },
  {
    key: "clips.screenshots",
    displayName: "Screenshots",
    description: "Take screenshots.",
  },
];

const byKey = new Map(LAB_DEFINITIONS.map((lab) => [lab.key, lab]));

export function labDefinition(key: string): LabDefinition | undefined {
  return byKey.get(key);
}

/**
 * Resolve the label and description for one lab row. The source always shows its own
 * local names (`CLIPS_LABS`) and only takes the enabled state from the server, so the
 * local definition wins; the service's values are a fallback for any lab we do not define.
 */
export function resolveLabRow(lab: { key: string; displayName?: string; description: string }): {
  displayName: string;
  description: string;
} {
  const definition = labDefinition(lab.key);
  return {
    displayName: definition?.displayName ?? lab.displayName ?? lab.key,
    description: definition?.description ?? lab.description,
  };
}

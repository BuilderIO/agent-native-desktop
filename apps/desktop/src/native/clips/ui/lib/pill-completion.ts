export type PillDoneStage = "finishing" | "uploading" | "uploaded" | "failed";

export type PillCardTone = "pending" | "ok" | "warn";

export type PillCardState = {
  title: string;
  detail: string;
  tone: PillCardTone;
};

export function completionCardState(
  stage: PillDoneStage,
  session: { hasLink: boolean; savedLocally: boolean },
): PillCardState {
  switch (stage) {
    case "uploaded":
      return {
        title: "Recording saved",
        detail: session.hasLink ? "" : "saved on this device",
        tone: "ok",
      };
    case "failed":
      return {
        title: "Upload paused",
        detail: session.savedLocally ? "saved on this device" : "",
        tone: "warn",
      };
    case "uploading":
      return { title: "Uploading", detail: "", tone: "pending" };
    case "finishing":
      return { title: "Finishing up", detail: "", tone: "pending" };
  }
}

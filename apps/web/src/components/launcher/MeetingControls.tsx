import { useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { nativeAccessibility } from "./nativeExternalClient";
import { source, type MeetingPreview } from "./sourceClient";

export function MeetingControls({ recordingOnly = false }: { recordingOnly?: boolean }) {
  const gt = useGT();
  const [meeting, setMeeting] = useState<MeetingPreview>();
  const [name, setName] = useState("");
  const [undo, setUndo] = useState<string>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Discard replies from an older app panel.
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function run(title?: string) {
    if (busy || (title !== undefined && !meeting)) return;
    setBusy(true);
    setMessage(gt`Bring the open Meetily transcript to the front within eight seconds.`);
    let result: MeetingPreview | undefined;
    try {
      const granted = await nativeAccessibility.granted();
      if (!alive.current) return;
      if (!granted) {
        setBusy(false);
        setMessage(
          gt`Meetily controls need Accessibility. You can also edit the title in Meetily.`,
        );
        return;
      }
      const response = await source({
        action: "meetilyMeeting",
        id: "meetily",
        ...(meeting && title !== undefined
          ? { meetingTitle: title, meetingToken: meeting.token }
          : {}),
      });
      result = response.meeting;
    } catch {
      result = undefined;
    }
    if (!alive.current) return;
    setBusy(false);
    if (!result || (title !== undefined && result.title !== title)) {
      setMeeting(undefined);
      setName("");
      setUndo(undefined);
      setMessage(gt`Check the open meeting and its title in Meetily, then read it again.`);
      return;
    }
    setUndo(title !== undefined && title !== undo ? meeting?.title : undefined);
    setMeeting(result);
    setName(result.title);
    setMessage(gt`Loaded paragraphs: ${{ count: result.count }}`);
  }

  async function copyRecording() {
    if (busy) return;
    setBusy(true);
    const failed = gt`Open Meetily from this window and choose a local recording up to 2 GB. Check available space and try again.`;
    let result;
    try {
      result = await source({ action: "meetilyCopyRecording", id: "meetily" });
    } catch {
      result = undefined;
    }
    if (!alive.current) return;
    setBusy(false);
    if (!result?.cancelled)
      setMessage(
        result?.applied
          ? gt`In Meetily, enable Import Audio & Retranscribe in Settings > Beta. Drag the selected copy from Finder into Meetily and choose Import. You can then delete the copy.`
          : failed,
      );
  }

  return (
    <div className="space-y-2 border-t pt-3">
      <p className="text-sm">
        {gt`Meetily can’t read recordings from Downloads or your Desktop. Open Meetily, choose “Copy recording to Meetily”, then import the copy in Meetily.`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void copyRecording()}>
          {gt`Copy recording to Meetily`}
        </Button>
        {!recordingOnly && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run()}>
            {gt`Read current meeting title`}
          </Button>
        )}
        {meeting && (
          <>
            <input
              aria-label={gt`Meeting title`}
              className="min-w-0 flex-1 rounded-md border bg-transparent px-2 py-1 text-sm"
              value={name}
              maxLength={100}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
            <Button
              size="sm"
              disabled={busy || !name.trim() || name.trim() === meeting.title}
              onClick={() => void run(name.trim())}
            >{gt`Rename`}</Button>
            {undo && (
              <Button size="sm" disabled={busy} variant="ghost" onClick={() => void run(undo)}>
                {gt`Undo rename`}
              </Button>
            )}
          </>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {gt`Choose a recording up to 2 GB. The copy stays on this Mac until you delete it in Finder, even if you uninstall Meetily.`}
      </p>
      <p role="status" className="text-xs text-muted-foreground">
        {message}
      </p>
    </div>
  );
}

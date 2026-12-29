import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useState } from "react";

import { computerUseFrameUrl, useComputerUseFrameAccess } from "../../state/computerUse";
import { nextFrameDelayMs } from "./computerUsePresentation";

// A ticket that expires inside this window is replaced so the next frame never meets a 401.
const TICKET_REFRESH_MARGIN_MS = 30_000;
const TICKET_REFRESH_MIN_DELAY_MS = 5_000;

interface ShownFrame {
  readonly threadId: ThreadId;
  readonly seq: number;
  readonly uri: string;
  readonly shownAt: number;
}

/**
 * The URL of the thread's latest frame, advancing at most once per second and only while `live`.
 * The state stream carries `frameSeq` alone; the pixels are fetched here, over HTTP, when it
 * changes. Not live (backgrounded or covered by another route) freezes the last frame in place,
 * so returning to the screen shows it without a refetch.
 */
export function useComputerUseFrame(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly frameSeq: number;
  readonly live: boolean;
}): string | null {
  const { environmentId, threadId, frameSeq, live } = input;
  const { access, refresh } = useComputerUseFrameAccess(environmentId, true);
  const [shown, setShown] = useState<ShownFrame | null>(null);
  const current = shown?.threadId === threadId ? shown : null;

  const expiresAtMillis = access?.expiresAtMillis ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- arms a timer that mints a new media ticket before the current one expires
  useEffect(() => {
    if (expiresAtMillis === null) return;
    const timer = setTimeout(
      refresh,
      Math.max(
        TICKET_REFRESH_MIN_DELAY_MS,
        expiresAtMillis - Date.now() - TICKET_REFRESH_MARGIN_MS,
      ),
    );
    return () => clearTimeout(timer);
  }, [expiresAtMillis, refresh]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules the next frame so the thumbnail refetches at most once per second
  useEffect(() => {
    if (!live || access === null || current?.seq === frameSeq) return;
    const timer = setTimeout(
      () =>
        setShown({
          threadId,
          seq: frameSeq,
          uri: computerUseFrameUrl(access, threadId, frameSeq),
          shownAt: Date.now(),
        }),
      nextFrameDelayMs(Date.now(), current?.shownAt ?? null),
    );
    return () => clearTimeout(timer);
  }, [live, access, frameSeq, threadId, current?.seq, current?.shownAt]);

  return current?.uri ?? null;
}

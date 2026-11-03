import { useLayoutEffect, useRef, useState } from "react";
import { bridge } from "./controller.ts";
import { CompletionCard } from "./overlays/CompletionCard.tsx";
import type { PillDoneStage } from "./lib/pill-completion.ts";

export type CompletionState = {
  doneStage?: PillDoneStage;
  durationMs?: number;
  viewUrl?: string | null;
  savedLocally?: boolean;
};
export function CompletionRoot({ state }: { state: CompletionState }) {
  const key = `${state.doneStage}:${state.viewUrl ?? ""}`;
  const [stored, setStored] = useState({
    key,
    copied: false,
    busy: false,
    error: null as string | null,
  });
  const { copied, busy, error } =
    stored.key === key ? stored : { copied: false, busy: false, error: null };
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const card = root.current?.querySelector(".record-pill-scope > div:last-child");
    if (!card) return;
    const resize = () => {
      const rect = card.getBoundingClientRect();
      void bridge()
        .request("overlayLayout", { width: rect.width, height: rect.height })
        .catch(() => {});
    };
    const observer = new ResizeObserver(resize);
    observer.observe(card);
    resize();
    return () => observer.disconnect();
  }, []);
  const action = async (action: "dismiss" | "copy" | "open") => {
    if (busy) return;
    setStored({ key, copied: false, busy: true, error: null });
    try {
      await bridge().request("completion", { action });
      setStored((previous) =>
        previous.key === key ? { ...previous, copied: action === "copy" } : previous,
      );
    } catch {
      setStored((previous) =>
        previous.key === key
          ? { ...previous, copied: false, error: "That didn’t work. Please try again." }
          : previous,
      );
    } finally {
      setStored((previous) => (previous.key === key ? { ...previous, busy: false } : previous));
    }
  };
  return (
    <div ref={root}>
      <CompletionCard
        stage={state.doneStage ?? "finishing"}
        durationMs={state.durationMs ?? 0}
        savedLocally={state.savedLocally ?? false}
        viewUrl={state.viewUrl ?? null}
        copied={copied}
        busy={busy}
        error={error}
        onAction={(name) => void action(name)}
      />
    </div>
  );
}

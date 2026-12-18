import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { Button } from "../ui/button";
import { source } from "./sourceClient";

export function useStoreDirectory(action: "communityList" | "modDirectory", enabled = true) {
  const gt = useGT();
  const [data, setData] = useState<Awaited<ReturnType<typeof source>>>();
  const [attempt, setAttempt] = useState(0);
  const [failedAttempt, setFailedAttempt] = useState<number>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the approved directory on mount and explicit retries, ignoring a departed page.
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void source({ action }).then(
      (reply) => {
        if (live) setData(reply);
      },
      () => {
        if (live) setFailedAttempt(attempt);
      },
    );
    return () => {
      live = false;
    };
  }, [action, attempt, enabled]);

  // Keep the focused button and its space while offline, even at the end of a long catalog.
  const pending = failedAttempt !== attempt;
  const failure =
    !data && failedAttempt !== undefined ? (
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        <span role="status">
          {action === "communityList"
            ? gt("Could not load Community apps.")
            : gt("Could not load Community mods.")}
        </span>
        <Button
          variant="outline"
          size="sm"
          aria-busy={pending}
          aria-disabled={pending}
          onClick={() => {
            if (!pending) setAttempt(attempt + 1);
          }}
        >
          {gt("Retry")}
        </Button>
      </div>
    ) : null;
  return { data, failure };
}

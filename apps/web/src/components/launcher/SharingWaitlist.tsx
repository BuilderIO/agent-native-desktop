import { CheckIcon, Share2Icon } from "lucide-react";
import { T } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { trackDesktopEvent } from "../../lib/analytics";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";

function updatePendingSignup(email: string, offline: boolean) {
  try {
    const key = "t3:mod-sharing-waitlist:pending";
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(stored) || !stored.every((entry) => typeof entry === "string")) return false;
    const pending = new Set<string>(stored);
    if (offline) pending.add(email);
    else if (!pending.delete(email)) return true;
    if (pending.size) localStorage.setItem(key, JSON.stringify([...pending]));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function SharingWaitlist({
  kind,
  signedInEmail,
  open,
  onOpenChange,
}: {
  kind: "mod" | "app";
  signedInEmail: string;
  // Controlled mode opens from a menu item and renders no trigger button.
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const waitlistRequest = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel the pending signup if the account changes or the Store closes.
  useEffect(() => () => waitlistRequest.current?.abort(), []);
  const [waitlistEmail, setWaitlistEmail] = useState(signedInEmail);
  const [waitlistState, setWaitlistState] = useState<
    "idle" | "submitting" | "joined" | "offline" | "error"
  >("idle");
  return (
    <Dialog
      {...(open !== undefined && { open })}
      onOpenChange={(next) => {
        onOpenChange?.(next);
        if (next) {
          setWaitlistEmail(signedInEmail);
          setWaitlistState("idle");
        } else {
          waitlistRequest.current?.abort();
        }
      }}
    >
      {open === undefined ? (
        <DialogTrigger render={<Button variant="outline" />}>
          <Share2Icon />
          {kind === "app" ? <T>Share</T> : <T>Share your mod</T>}
        </DialogTrigger>
      ) : null}
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {kind === "app" ? <T>App sharing is coming soon</T> : <T>Mod sharing coming soon</T>}
          </DialogTitle>
          <DialogDescription>
            {kind === "app" ? (
              <T>Join the waitlist to share your apps with your team or the Store.</T>
            ) : (
              <T>Get an email when you can share your mods with your team.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        {waitlistState === "joined" ? (
          <>
            <p
              role="status"
              className="mx-6 rounded-lg border bg-muted/40 px-3 py-2 text-sm font-medium"
            >
              <CheckIcon aria-hidden="true" className="mr-2 inline size-4 text-primary" />
              <T>You're on the list</T>
            </p>
            <DialogFooter>
              <DialogClose render={<Button />}>
                <T>Done</T>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <form
            className="space-y-3"
            onSubmit={async (event) => {
              event.preventDefault();
              if (waitlistState === "submitting") return;
              const email = waitlistEmail.trim();
              const request = new AbortController();
              waitlistRequest.current = request;
              setWaitlistState("submitting");
              try {
                const response = await fetch("/api/mod-sharing-waitlist", {
                  method: "POST",
                  signal: request.signal,
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ email }),
                });
                if (request.signal.aborted) return;
                if (!response.ok) {
                  trackDesktopEvent("desktop.mod.waitlist_submitted", { outcome: "error" });
                  setWaitlistState("error");
                  return;
                }
                updatePendingSignup(email, false);
                trackDesktopEvent("desktop.mod.waitlist_submitted", { outcome: "joined" });
                setWaitlistState("joined");
              } catch {
                if (request.signal.aborted) return;
                const savedOffline = updatePendingSignup(email, true);
                trackDesktopEvent("desktop.mod.waitlist_submitted", {
                  outcome: savedOffline ? "offline" : "error",
                });
                setWaitlistState(savedOffline ? "offline" : "error");
              }
            }}
          >
            <div className="space-y-2 px-6">
              <label htmlFor="mod-sharing-waitlist-email" className="text-sm font-medium">
                <T>Email address</T>
              </label>
              <Input
                id="mod-sharing-waitlist-email"
                type="email"
                autoComplete="email"
                required
                maxLength={254}
                disabled={waitlistState === "submitting"}
                value={waitlistEmail}
                onChange={(event) => {
                  setWaitlistEmail(event.target.value);
                  setWaitlistState("idle");
                }}
              />
              {waitlistState === "offline" ? (
                <p role="status" className="rounded-lg border bg-muted/40 px-3 py-2 text-sm">
                  <T>
                    Saved on this device. We couldn't reach the server, so your signup hasn't been
                    sent yet.
                  </T>
                </p>
              ) : waitlistState === "error" ? (
                <p role="alert" className="text-sm text-destructive">
                  <T>Couldn't save your signup. Please try again.</T>
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <DialogClose render={<Button variant="ghost" type="button" />}>
                <T>Cancel</T>
              </DialogClose>
              <Button type="submit" disabled={waitlistState === "submitting"}>
                {waitlistState === "submitting" ? (
                  <T>Joining…</T>
                ) : waitlistState === "offline" ? (
                  <T>Retry</T>
                ) : (
                  <T>Join waitlist</T>
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogPopup>
    </Dialog>
  );
}

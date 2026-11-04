import { useCallback, useEffect, useRef, useState } from "react";
import { SignInPage } from "./sign-in.tsx";
import { Button } from "../components/ui/button.tsx";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
} from "../components/ui/empty.tsx";
import { usePopoverAutoSize } from "../lib/popover-size.ts";
import {
  invoke,
  SettingsRequestError,
  settingsErrorMessage,
  settingsBridge,
  type SettingsBridge,
  type SignInSnapshot,
} from "./bridge-protocol.ts";
export interface SignInRootProps {
  bridge?: SettingsBridge;
  onSignedIn: () => void;
  onChangeServer: () => void;
}
type Pending = {
  id: number;
  kind: "browser" | "magic-link";
  email?: string;
  confirmOnly?: boolean;
  expiresAt: number;
  expired?: boolean;
};
export function SignInRoot({
  bridge = settingsBridge(),
  onSignedIn,
  onChangeServer,
}: SignInRootProps) {
  const [snapshot, setSnapshot] = useState<SignInSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const intent = useRef(0);
  const current = useCallback((id: number) => alive.current && intent.current === id, []);
  const resize = useCallback(
    (height: number) => bridge.request("settingsResize", { height }),
    [bridge],
  );
  usePopoverAutoSize(surface, { disabled: false, width: 320 }, resize);
  const load = useCallback(async () => {
    try {
      const value = await invoke<SignInSnapshot>(bridge, { operation: "signin.snapshot" });
      if (alive.current) {
        setSnapshot(value);
        setError(null);
      }
    } catch (error) {
      if (alive.current)
        setError(settingsErrorMessage(error, "Couldn’t load sign-in. Please try again."));
    }
  }, [bridge]);
  useEffect(() => {
    alive.current = true;
    void Promise.resolve().then(load);
    return () => {
      alive.current = false;
      intent.current++;
    };
  }, [load]);
  useEffect(() => {
    if (!pending || pending.expired) return;
    let stopped = false;
    let checking = false;
    const deadline = window.setTimeout(
      () => {
        if (stopped || !current(pending.id)) return;
        stopped = true;
        const id = ++intent.current;
        const message =
          pending.kind === "magic-link"
            ? "That sign-in link expired. Request a new one."
            : "Google sign-in timed out. Try again.";
        void invoke(bridge, { operation: "auth.magic.cancel" }).then(
          () => {
            if (!current(id)) return;
            setPending(null);
            setError(message);
          },
          (error) => {
            if (!current(id)) return;
            setError(settingsErrorMessage(error, message));
            setPending({ ...pending, id, confirmOnly: true, expired: true });
          },
        );
      },
      Math.max(0, pending.expiresAt - window.performance.now()),
    );
    const tick = async () => {
      if (stopped || checking || document.hidden || !current(pending.id)) return;
      checking = true;
      try {
        if (pending.kind === "magic-link" && !pending.confirmOnly) {
          const result = await invoke<"pending" | "signed-in">(bridge, {
            operation: "auth.magic.exchange",
          });
          if (!current(pending.id) || stopped) return;
          if (result === "signed-in") {
            stopped = true;
            onSignedIn();
            return;
          }
        } else {
          const identity = await invoke<string>(bridge, { operation: "auth.identity" });
          if (!current(pending.id) || stopped) return;
          if (
            pending.email &&
            (JSON.parse(identity) as unknown[])[0] !== pending.email.toLowerCase()
          )
            throw new SettingsRequestError("session_changed");
          stopped = true;
          onSignedIn();
          return;
        }
      } catch (error) {
        if (!current(pending.id) || stopped) return;
        if (error instanceof SettingsRequestError && error.code === "outcome_uncertain") {
          stopped = true;
          setError(error.message);
          if (!pending.confirmOnly) setPending({ ...pending, confirmOnly: true });
          return;
        }
        if (
          error instanceof SettingsRequestError &&
          ["refused", "approval_required", "session_changed"].includes(error.code)
        ) {
          stopped = true;
          setPending(null);
          setError(error.message);
          return;
        }
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(() => void tick(), 1500);
    const visible = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", visible);
    void tick();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.clearTimeout(deadline);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [bridge, pending, onSignedIn, current]);
  const cancel = async () => {
    const id = ++intent.current;
    try {
      await invoke(bridge, { operation: "auth.magic.cancel" });
      if (current(id)) {
        setPending(null);
        setError(null);
      }
    } catch (error) {
      if (!current(id)) return;
      setError(settingsErrorMessage(error, "Couldn’t cancel sign-in. Please try again."));
      if (pending && error instanceof SettingsRequestError && error.code === "outcome_uncertain")
        setPending({ ...pending, id, confirmOnly: true });
    }
  };
  const begin = () => {
    const id = ++intent.current;
    setError(null);
    return id;
  };
  return (
    <div ref={surface}>
      {!snapshot ? (
        <div className="app">
          {error ? (
            <div className="error-banner" role="alert">
              {error}{" "}
              <button type="button" onClick={() => void load()}>
                Retry
              </button>
            </div>
          ) : (
            <p role="status">Loading…</p>
          )}
        </div>
      ) : pending?.kind === "browser" ? (
        <div className="app">
          {error ? (
            <div className="error-banner" role="alert">
              {error}
            </div>
          ) : null}
          <div data-tw-surface>
            <Empty className="w-full border-none">
              <EmptyHeader>
                <EmptyTitle>Sign in from your browser</EmptyTitle>
                <EmptyDescription>
                  We opened a tab for {snapshot.serverHost}. Approve access there and Clips picks it
                  up from here.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 rounded-md px-3 text-sm"
                  onClick={() => void cancel()}
                >
                  Cancel
                </Button>
              </EmptyContent>
            </Empty>
          </div>
        </div>
      ) : (
        <SignInPage
          serverHost={snapshot.serverHost}
          serverReachable={snapshot.serverReachable}
          onChangeServer={onChangeServer}
          error={error}
          magicLinkSentEmail={pending?.kind === "magic-link" ? (pending.email ?? null) : null}
          onMagicLinkBack={() => void cancel()}
          onPasswordSignIn={async (email, password) => {
            const id = begin();
            const result = await invoke<"signed-in" | "two-factor">(bridge, {
              operation: "auth.password",
              email,
              password,
            });
            if (!current(id)) throw new SettingsRequestError("session_changed");
            return result;
          }}
          onVerifyCode={async (email, password, code) => {
            const id = begin();
            await invoke(bridge, { operation: "auth.verify", email, password, code });
            if (!current(id)) throw new SettingsRequestError("session_changed");
          }}
          onSignedIn={async () => onSignedIn()}
          onMagicLink={async (email) => {
            const id = begin();
            await invoke(bridge, { operation: "auth.magic.start", email });
            if (current(id))
              setPending({
                kind: "magic-link",
                email,
                id,
                expiresAt: window.performance.now() + 5 * 60 * 1000,
              });
          }}
          onUseBrowser={() => {
            const id = begin();
            void invoke(bridge, { operation: "auth.browser" }).then(
              () => {
                if (current(id))
                  setPending({
                    kind: "browser",
                    id,
                    expiresAt: window.performance.now() + 5 * 60 * 1000,
                  });
              },
              (error) => {
                if (current(id))
                  setError(settingsErrorMessage(error, "Couldn’t open sign-in. Please try again."));
              },
            );
          }}
        />
      )}
    </div>
  );
}

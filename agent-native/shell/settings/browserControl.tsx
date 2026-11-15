import { useEffect, useMemo, useSyncExternalStore } from "react";

/** Implemented by the trusted desktop host; no identity is supplied by this view. */
export type BrowserControlHostState =
  | { readonly status: "unavailable" }
  | {
      readonly status: "available";
      readonly enabled: boolean;
      readonly extensionStatus: "connected" | "read-only" | "unavailable";
    };

export interface BrowserControlHost {
  getState(): Promise<BrowserControlHostState>;
  setEnabled(enabled: boolean): Promise<BrowserControlHostState>;
  /** Notify after host-side availability or control state changes. */
  subscribe?(listener: () => void): () => void;
}

type Snapshot =
  | { readonly status: "unavailable"; readonly pending: boolean; readonly error: string | null }
  | {
      readonly status: "available";
      readonly enabled: boolean;
      readonly extensionStatus: "connected" | "read-only" | "unavailable";
      readonly pending: boolean;
      readonly error: string | null;
    };

const unavailable: Snapshot = { status: "unavailable", pending: false, error: null };

export function createBrowserControlModel(host?: BrowserControlHost) {
  let snapshot: Snapshot = unavailable;
  const listeners = new Set<() => void>();
  let generation = 0;
  let refreshAfterUpdate = false;
  const publish = (next: Snapshot) => {
    snapshot = next;
    listeners.forEach((listener) => listener());
  };
  const fromHost = (state: BrowserControlHostState): Snapshot =>
    state.status === "available"
      ? {
          status: "available",
          enabled: state.enabled,
          extensionStatus: state.extensionStatus,
          pending: false,
          error: null,
        }
      : unavailable;
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async refresh() {
      if (!host) return;
      if (snapshot.pending) {
        refreshAfterUpdate = true;
        return;
      }
      const current = ++generation;
      try {
        const state = await host.getState();
        if (generation === current) publish(fromHost(state));
      } catch {
        if (generation === current)
          publish({ ...unavailable, error: "Could not load Chrome control. Try again." });
      }
    },
    async setEnabled(enabled: boolean) {
      if (!host || snapshot.status !== "available" || snapshot.pending) return;
      const previous = snapshot;
      ++generation;
      publish({ ...previous, pending: true, error: null });
      try {
        publish(fromHost(await host.setEnabled(enabled)));
      } catch {
        publish({
          ...previous,
          pending: false,
          error: "Could not update Chrome control. Try again.",
        });
      } finally {
        if (refreshAfterUpdate) {
          refreshAfterUpdate = false;
          await this.refresh();
        }
      }
    },
  };
}

/** Render only in settings. Constructing or rendering this component never enables control. */
export function BrowserControlSettings({
  host,
  scope = "profile",
}: {
  readonly host?: BrowserControlHost | undefined;
  readonly scope?: "profile" | "approved-tab";
}) {
  const model = useMemo(() => createBrowserControlModel(host), [host]);
  const state = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
  useEffect(() => {
    void model.refresh();
    return host?.subscribe?.(() => {
      void model.refresh();
    });
  }, [host, model]);
  const available = state.status === "available";
  const scoped = scope === "approved-tab";
  const titleId = scoped ? "chrome-tab-control-title" : "chrome-control-title";
  const descriptionId = scoped ? "chrome-tab-control-description" : "chrome-control-description";
  return (
    <div data-slot="settings-row" className="@container/settings-row rounded-xl px-3 py-3 sm:px-4">
      <div className="flex flex-col gap-3 @min-[32rem]/settings-row:grid @min-[32rem]/settings-row:grid-cols-[minmax(0,1fr)_minmax(10rem,auto)]">
        <div className="min-w-0 space-y-1">
          <h3 className="text-sm font-medium text-foreground" id={titleId}>
            {scoped ? "Approved Chrome tab" : "Chrome control"}
          </h3>
          <p className="max-w-2xl text-xs leading-normal text-muted-foreground" id={descriptionId}>
            {scoped
              ? "Allow control of the active tab in this workspace after you approve its exact address. Turning this off revokes active grants. Local recording remains available."
              : "Enabling allows the agent to see all windows and tabs in your normal Chrome profile. When off, Chrome tools are unavailable and the extension is read-only for agent control. Your local recording still works independently."}
          </p>
          <p className="text-xs text-muted-foreground" role="status">
            {state.pending
              ? "Updating…"
              : available
                ? state.enabled
                  ? "On"
                  : "Off"
                : "Unavailable in this app"}
          </p>
          <p className="text-xs text-muted-foreground" role="status">
            Extension:{" "}
            {available
              ? state.extensionStatus === "read-only"
                ? "read-only for agent control"
                : state.extensionStatus
              : "unavailable"}
          </p>
          {state.error && (
            <p role="alert" className="text-xs text-destructive">
              {state.error}
            </p>
          )}
          {!available && host && (
            <button
              type="button"
              className="text-xs underline"
              onClick={() => void model.refresh()}
            >
              Retry
            </button>
          )}
        </div>
        <div className="flex items-center @min-[32rem]/settings-row:justify-end">
          <input
            type="checkbox"
            role="switch"
            aria-labelledby={titleId}
            aria-describedby={descriptionId}
            checked={available && state.enabled}
            disabled={!available || state.pending}
            onChange={(event) => void model.setEnabled(event.currentTarget.checked)}
          />
        </div>
      </div>
    </div>
  );
}
